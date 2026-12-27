import type { SupabaseClient } from "@supabase/supabase-js";

/** Max edge length sent to the AI — small images keep token/credit use low. */
const MAX_PX = 768;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const PARALLEL = 4;

let transformUnavailableUntil = 0;

export type LoadedImage =
  | { path: string; ok: true; part: Record<string, unknown>; bytes: number }
  | { path: string; ok: false; reason: string; transient: boolean };

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("download timeout")), DOWNLOAD_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

async function fetchFile(sb: SupabaseClient, path: string, scaled: boolean): Promise<Blob | null> {
  try {
    const bucket = sb.storage.from("job-media");
    const res = await withTimeout(
      scaled
        ? bucket.download(path, { transform: { width: MAX_PX, height: MAX_PX, resize: "contain", quality: 60 } })
        : bucket.download(path),
    );
    return res.error || !res.data ? null : res.data;
  } catch {
    return null;
  }
}

export type LoadedFile = { ok: true; bytes: Uint8Array; type: string } | { ok: false; reason: string; transient: boolean };

export async function downloadFile(sb: SupabaseClient, path: string): Promise<LoadedFile> {
  const file = await fetchFile(sb, path, false);
  if (!file) return { ok: false, reason: "Datei konnte nicht geladen werden", transient: true };
  if (file.size > MAX_DOCUMENT_BYTES) return { ok: false, reason: "Datei zu gross", transient: false };
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!bytes.length) return { ok: false, reason: "Datei ist leer", transient: false };
    return { ok: true, bytes, type: file.type };
  } catch {
    return { ok: false, reason: "Datei konnte nicht gelesen werden", transient: true };
  }
}

function sniffMime(bytes: Uint8Array, declared: string, path: string): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 3) === "GIF") return "image/gif";
  if (ascii(4, 8) === "ftyp" && /^(heic|heix|hevc|mif1|msf1|heif)$/.test(ascii(8, 12))) return "image/heic";
  const type = declared.toLowerCase().split(";")[0] ?? "";
  if (/^image\/(jpeg|png|webp|gif|heic|heif)$/.test(type)) return type;
  if (type && type !== "application/octet-stream") return null;
  const ext = path.toLowerCase().split(".").pop() ?? "";
  const byExt: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heif" };
  return byExt[ext] ?? null;
}

async function loadImage(sb: SupabaseClient, path: string): Promise<LoadedImage> {
  const tryScaled = Date.now() >= transformUnavailableUntil;
  let file = tryScaled ? await fetchFile(sb, path, true) : null;
  if (!file) {
    file = await fetchFile(sb, path, false);
    if (file && tryScaled) transformUnavailableUntil = Date.now() + 10 * 60_000;
  }
  if (!file) return { path, ok: false, reason: "Bild konnte nicht geladen werden", transient: true };
  if (file.size > MAX_IMAGE_BYTES) return { path, ok: false, reason: "Bild zu gross", transient: false };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { path, ok: false, reason: "Bild konnte nicht gelesen werden", transient: true };
  }
  if (!bytes.length) return { path, ok: false, reason: "Bild ist leer", transient: false };
  const mime = sniffMime(bytes, file.type ?? "", path);
  if (!mime) return { path, ok: false, reason: "Bildformat wird nicht unterstützt", transient: false };
  return {
    path,
    ok: true,
    bytes: bytes.length,
    part: { type: "image_url", image_url: { url: `data:${mime};base64,${toBase64(bytes)}`, detail: "low" } },
  };
}

/**
 * Loads images from storage as inline data parts, so the AI never has to fetch
 * external URLs. Tries a downscaled version first and falls back to the original.
 * Every path gets a result, so a failed image is never dropped silently.
 */
export async function loadImages(sb: SupabaseClient, paths: string[]): Promise<LoadedImage[]> {
  const out: LoadedImage[] = new Array(paths.length);
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const i = next++;
      out[i] = await loadImage(sb, paths[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, paths.length) }, worker));
  return out;
}
