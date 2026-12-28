/**
 * Safe product matching (pure). Article numbers and product features decide before name similarity.
 * Ambiguous or conflicting candidates are never assigned automatically.
 */

const UNIT_ALIASES: Record<string, string> = {
  stk: "Stk", st: "Stk", stck: "Stk", stück: "Stk", stueck: "Stk", stuck: "Stk", sk: "Stk", pcs: "Stk", pc: "Stk", pce: "Stk", ea: "Stk", einzelstück: "Stk",
  m: "m", mtr: "m", meter: "m", lm: "m", lfm: "m", lfdm: "m", laufmeter: "m", "lfm.": "m",
  "m²": "m²", m2: "m²", qm: "m²", quadratmeter: "m²",
  "m³": "m³", m3: "m³",
  kg: "kg", kilo: "kg", kilogramm: "kg", g: "g",
  l: "l", lt: "l", ltr: "l", liter: "l", ml: "ml",
  set: "Set", satz: "Set",
  pkg: "Pkg", pak: "Pkg", pk: "Pkg", pack: "Pkg", packung: "Pkg", paket: "Pkg", vpe: "Pkg", ve: "Pkg", verpackung: "Pkg",
  karton: "Karton", ka: "Karton", kt: "Karton", kart: "Karton",
  rolle: "Rolle", ro: "Rolle", rol: "Rolle", rl: "Rolle",
  paar: "Paar", paa: "Paar", pr: "Paar",
  beutel: "Beutel", beu: "Beutel",
  flasche: "Flasche", fl: "Flasche",
  dose: "Dose", do: "Dose",
  tube: "Tube", tu: "Tube",
  kartusche: "Kartusche",
  sack: "Sack", sa: "Sack",
  pauschal: "Pauschal", pausch: "Pauschal", psch: "Pauschal", pauschale: "Pauschal", global: "Pauschal",
  h: "h", std: "h", stunde: "h", stunden: "h",
};

/** Canonical unit name. Unknown units stay as written. */
export function canonicalUnit(unit: string | null | undefined): string | null {
  const raw = (unit ?? "").trim().replace(/\s+/g, " ");
  if (!raw) return null;
  const key = raw.toLowerCase().replace(/\.$/, "");
  return Object.hasOwn(UNIT_ALIASES, key) ? UNIT_ALIASES[key]! : raw;
}

/** True only when both units are known and mean the same. Nothing is converted. */
export function sameUnit(a: string | null | undefined, b: string | null | undefined) {
  const x = canonicalUnit(a);
  const y = canonicalUnit(b);
  return !!x && !!y && x.toLowerCase() === y.toLowerCase();
}

export function articleKey(v: string | null | undefined) {
  return (v ?? "").replace(/[\s.\-/]/g, "").toLowerCase();
}

const fold = (s: string) =>
  s.toLowerCase().replace(/ß/g, "ss").replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/[éèê]/g, "e").replace(/[àâ]/g, "a");

const num = (s: string) => Number(s.replace(",", "."));
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

const VARIANT_GROUPS: Record<string, Record<string, string>> = {
  farbe: {
    weiss: "weiss", white: "weiss", schwarz: "schwarz", black: "schwarz", chrom: "chrom", chrome: "chrom", verchromt: "chrom",
    gold: "gold", anthrazit: "anthrazit", grau: "grau", silber: "silber", nickel: "nickel", vernickelt: "nickel",
    bronze: "bronze", messing: "messing", kupfer: "kupfer", rot: "rot", blau: "blau", gruen: "gruen", beige: "beige",
    transparent: "transparent", graphit: "graphit", grafit: "graphit", edelstahl: "edelstahl", inox: "edelstahl", chromstahl: "edelstahl",
  },
  oberflaeche: { matt: "matt", glanz: "glanz", glaenzend: "glanz", hochglanz: "glanz", gebuerstet: "gebuerstet", poliert: "poliert", satiniert: "satiniert" },
  seite: { links: "links", rechts: "rechts" },
  lage: { horizontal: "horizontal", waagrecht: "horizontal", vertikal: "vertikal", senkrecht: "vertikal" },
  form: { rund: "rund", eckig: "eckig", oval: "oval", quadratisch: "quadratisch" },
  gewinde: { ag: "aussen", aussengewinde: "aussen", ig: "innen", innengewinde: "innen" },
  werkstoff: { pe: "pe", pp: "pp", pvc: "pvc", pex: "pex", "c-stahl": "c-stahl", cstahl: "c-stahl", keramik: "keramik", acryl: "acryl" },
  groesse: { compact: "compact", kompakt: "compact", mini: "mini", xl: "xl" },
};

const PACK_WORDS = /\b(pack|packung|paket|vpe|ve|karton|gebinde)\b/;

export type ProductFeatures = {
  /** Numeric features by kind, e.g. dn, length, inch, angle. */
  sizes: Record<string, Set<string>>;
  /** Ordered dimensions such as 60 x 48, in mm when a unit was given. */
  shapes: Array<{ values: number[]; unit: boolean }>;
  variants: Record<string, Set<string>>;
  models: Set<string>;
  pack: string | null;
  withParts: Set<string>;
  withoutParts: Set<string>;
  words: string[];
};

const STOP = new Set([
  "und", "oder", "mit", "ohne", "fuer", "aus", "von", "vom", "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "einer",
  "inkl", "inklusive", "incl", "ca", "circa", "zirka", "neu", "neue", "neuer", "neues", "neuen", "pro", "per", "je", "zu", "zum", "zur",
  "im", "in", "am", "an", "auf", "bei", "beim", "als", "stk", "stueck", "mm", "cm", "dn", "zoll", "typ", "art", "nr", "artikel", "modell",
  "breite", "breit", "hoehe", "hoch", "tiefe", "tief", "laenge", "lang", "durchmesser", "ersatz", "ersetzen", "ersetzt", "liefern", "lieferung",
  "montieren", "montage", "austauschen", "tauschen", "wechsel", "wechseln", "komplett", "passend", "passende", "passender",
]);

const ROOM = /(?:^|[\s-])(?:bad|badezimmer|gaeste-?wc|gaeste-?bad|gaestebad|duschbad|dusche|wc|toilette|kueche|keller|waschkeller|waschkueche|wohnung|zimmer|raum|og|eg|dg|ug|obergeschoss|erdgeschoss|dachgeschoss|untergeschoss|stock|etage)(?:$|[\s\d-])/;

/** Removes room tags and running numbers that the analysis appends to tell positions apart. */
export function stripPositionTags(text: string) {
  let s = text.trim();
  for (let i = 0; i < 2; i++) {
    const tail = s.match(/\s*\(([^()]*)\)\s*$/);
    if (!tail) break;
    const inner = fold(tail[1]!.trim());
    if (/^\d{1,2}$/.test(inner) || (ROOM.test(inner) && !/\d+\s*(mm|cm|m)\b|dn\s*\d/.test(inner))) s = s.slice(0, tail.index).trim();
    else break;
  }
  const head = s.match(/^([^:]{2,40}):\s*(\S.*)$/);
  if (head && ROOM.test(fold(head[1]!)) && !/^(wc|dusche|toilette)$/.test(fold(head[1]!.trim()))) s = head[2]!.trim();
  return s;
}

function add(map: Record<string, Set<string>>, kind: string, value: string) {
  (map[kind] ??= new Set()).add(value);
}

export function productFeatures(text: string): ProductFeatures {
  const sizes: Record<string, Set<string>> = {};
  const shapes: ProductFeatures["shapes"] = [];
  const variants: Record<string, Set<string>> = {};
  const models = new Set<string>();
  const modelWords: string[] = [];
  let pack: string | null = null;
  let s = ` ${fold(stripPositionTags(text)).replace(/[″”“„]/g, '"').replace(/''/g, '"').replace(/[×✕]/g, "x").replace(/[ø∅⌀]/g, " d")} `;

  const take = (re: RegExp, fn: (m: string[]) => void) => {
    s = s.replace(re, (...args) => {
      fn(args as unknown as string[]);
      return " ";
    });
  };

  // Leading quantity such as "2 x Siphon".
  s = s.replace(/^\s*\d+(?:[.,]\d+)?\s*(?:x|stk\.?|stueck)\s+(?=[a-z])/, " ");

  take(/\b(?:pack|packung|paket|vpe|ve|karton|beutel|box|gebinde|inhalt)\s*(?:a|mit|von|zu|:|=)?\s*(\d+)\s*(?:stk|st|stueck)?\b\.?/g, (m) => { pack = `stk:${m[1]}`; });
  take(/\b(\d+)\s*(?:stk|stueck|st)\.?\s*(?:\/|pro|per|je|im|in der)?\s*(?:pack|packung|paket|vpe|ve|karton|beutel|box)\b/g, (m) => { pack = `stk:${m[1]}`; });
  take(/\b(\d+)\s*(?:stk|stueck|st)?\.?\s*(?:\/|pro|per|je)\s*(?:pkg|pack|packung|paket|vpe|ve|karton|beutel|box)\b/g, (m) => { pack = `stk:${m[1]}`; });
  take(/\b(?:pkg|verpackung|verpackungseinheit)\s*(?:a|mit|von|zu|:|=)?\s*(\d+)\s*(?:stk|st|stueck)?\b\.?/g, (m) => { pack = `stk:${m[1]}`; });
  take(/\b(\d+)er[\s-]*(?:pack|packung|set|paket)\b/g, (m) => { pack = `stk:${m[1]}`; });
  take(/\b(\d+)er\b/g, (m) => add(sizes, "number", m[1]!));
  take(/\b(?:rolle|bund|ring)\s*(?:a|mit|von|zu|:|=)?\s*(\d+(?:[.,]\d+)?)\s*(?:m|meter)\b/g, (m) => add(sizes, "roll", fmt(num(m[1]!))));

  s = s.replace(/\d+(?:[.,]\d+)?\s*(?:µm|μm|°\s*c\b|celsius\b|%|db\b)/g, " ");

  take(/\bdn\s*(\d{1,4})\b/g, (m) => add(sizes, "dn", m[1]!));
  take(/\bpn\s*(\d{1,3})\b/g, (m) => add(sizes, "pn", m[1]!));
  take(/\b(\d{1,3}(?:[.,]\d+)?)\s*(?:°|grad\b)/g, (m) => add(sizes, "angle", fmt(num(m[1]!))));

  // Inch threads: 1 1/4", G1/2, R 3/4, 1/2 Zoll, 1".
  take(/(?:\b(?:g|r|rp|rc)\s*)?(?<![\d/.,])(?:(\d)\s+)?(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])\s*(?:"|zoll\b|inch\b)?/g, (m) => {
    const whole = m[1] ? Number(m[1]) : 0;
    const a = Number(m[2]), b = Number(m[3]);
    if ([2, 4, 8].includes(b) && a > 0 && a < 16) add(sizes, "inch", fmt(whole + a / b));
    else {
      add(sizes, "number", m[2]!);
      add(sizes, "number", m[3]!);
      if (m[1]) add(sizes, "number", m[1]);
    }
  });
  take(/(?:\b(?:g|r|rp|rc)\s*)?(?<![\d.,])(\d)\s*(?:"|zoll\b|inch\b)/g, (m) => add(sizes, "inch", m[1]!));

  take(/\bm\s?(\d{1,2})(?:\s*x\s*(\d{1,3})(?:\s*mm)?)?\b/g, (m) => {
    add(sizes, "metric", m[1]!);
    if (m[2]) add(sizes, "length", m[2]);
  });

  // d40mm, d1=90mm
  take(/\bd\d?\s*=\s*(\d{1,4}(?:[.,]\d+)?)\s*(?:mm)?\b/g, (m) => add(sizes, "length", fmt(num(m[1]!))));
  take(/\bd\s?(\d{1,4}(?:[.,]\d+)?)\s*(?:mm)?\b/g, (m) => add(sizes, "length", fmt(num(m[1]!))));

  // Dimensions like 60 x 48 cm or 16x2mm.
  take(/(?<![\w.,])(\d+(?:[.,]\d+)?(?:\s*x\s*\d+(?:[.,]\d+)?)+)\s*(mm|cm|m)?(?![a-z])/g, (m) => {
    const unit = m[2];
    const factor = unit === "cm" ? 10 : unit === "m" ? 1000 : 1;
    const values = m[1]!.split("x").map((part) => Number(fmt(num(part.trim()) * factor)));
    for (const v of values) add(sizes, unit ? "length" : "number", fmt(v));
    shapes.push({ values, unit: !!unit });
  });
  take(/(?<![\w.,])(\d+(?:[.,]\d+)?)\s*(mm|cm|m|meter)\b/g, (m) => {
    const factor = m[2] === "cm" ? 10 : m[2] === "mm" ? 1 : 1000;
    add(sizes, "length", fmt(num(m[1]!) * factor));
  });
  take(/(?<![\w.,])(\d+(?:[.,]\d+)?)\s*(ml|cl|dl|l|liter)\b/g, (m) => {
    const f = ({ ml: 1, cl: 10, dl: 100, l: 1000, liter: 1000 } as Record<string, number>)[m[2]!]!;
    add(sizes, "volume", fmt(num(m[1]!) * f));
  });
  take(/(?<![\w.,])(\d+(?:[.,]\d+)?)\s*(kg|g)\b/g, (m) => add(sizes, "weight", fmt(num(m[1]!) * (m[2] === "kg" ? 1000 : 1))));
  take(/(?<![\w.,])(\d+(?:[.,]\d+)?)\s*(kw|w|watt|v|bar)\b/g, (m) => {
    const kind = m[2] === "watt" || m[2] === "kw" ? "w" : m[2]!;
    add(sizes, kind, fmt(num(m[1]!) * (m[2] === "kw" ? 1000 : 1)));
  });

  // Article numbers inside the text are not dimensions.
  s = s.replace(/\b\d+(?:[.\-/]\d+){2,}\b/g, " ").replace(/\b\d{5,}\b/g, " ");

  take(/\b([a-z]{1,10})(\d{1,4}[a-z]?)\b/g, (m) => {
    models.add(`${m[1]}${m[2]}`);
    if (m[1]!.length > 3) modelWords.push(m[1]!);
  });
  take(/\b(sigma|omega|delta|alpha|beta|typ|serie)\s+(\d{1,4})\b/g, (m) => {
    models.add(`${m[1]}${m[2]}`);
    modelWords.push(m[1]!);
  });

  take(/(?<![\w.,])(\d+(?:[.,]\d+)?)(?![\w])/g, (m) => add(sizes, "number", fmt(num(m[1]!))));

  const withParts = new Set<string>();
  const withoutParts = new Set<string>();
  for (const m of s.matchAll(/\b(mit|ohne)\s+([a-z]{3,})/g)) (m[1] === "mit" ? withParts : withoutParts).add(m[2]!);

  const tokens = [...modelWords, ...s.split(/[^a-z0-9-]+/)].flatMap((t) => (t === "c-stahl" ? [t] : t.split("-"))).filter(Boolean);
  const words: string[] = [];
  for (const t of tokens) {
    let variant = false;
    for (const [group, map] of Object.entries(VARIANT_GROUPS)) {
      const base = t.replace(/(e|er|es|en|em)$/, "");
      const v = Object.hasOwn(map, t) ? map[t] : Object.hasOwn(map, base) ? map[base] : undefined;
      if (v) {
        add(variants, group, v);
        variant = true;
        break;
      }
    }
    if (variant) continue;
    if (PACK_WORDS.test(t)) {
      if (!pack) pack = "pack";
      continue;
    }
    if (STOP.has(t) || t.length < 2) continue;
    words.push(t);
  }
  return { sizes, shapes, variants, models, pack, withParts, withoutParts, words: [...new Set(words)] };
}

const intersects = (a: Set<string>, b: Set<string>) => [...a].some((v) => b.has(v));
const subset = (a: Set<string>, b: Set<string>) => [...a].every((v) => b.has(v));

function inOrder(short: number[], long: number[]) {
  let i = 0;
  for (const v of long) if (i < short.length && short[i] === v) i += 1;
  return i === short.length;
}

/** The same measurements in another order name another variant. */
function shapesConflict(a: ProductFeatures["shapes"], b: ProductFeatures["shapes"]) {
  if (!a.length || !b.length) return false;
  const related = (x: ProductFeatures["shapes"][number], y: ProductFeatures["shapes"][number]) => {
    const scales = x.unit === y.unit ? [1] : [1, 10, 0.1];
    let seen = false;
    for (const k of scales) {
      const ys = y.values.map((v) => Number(fmt(v * k)));
      const [short, long] = x.values.length <= ys.length ? [x.values, ys] : [ys, x.values];
      const rest = [...long];
      if (!short.every((v) => { const i = rest.indexOf(v); if (i < 0) return false; rest.splice(i, 1); return true; })) continue;
      if (inOrder(short, long)) return "same";
      seen = true;
    }
    return seen ? "swapped" : null;
  };
  return a.some((x) => {
    const r = b.map((y) => related(x, y));
    return r.includes("swapped") && !r.includes("same");
  });
}

export type FeatureComparison = { conflict: string | null; missing: string | null; shared: number };

/**
 * conflict: both sides state different values of the same feature.
 * missing: only one side states a distinguishing feature.
 */
export function compareFeatures(a: ProductFeatures, b: ProductFeatures): FeatureComparison {
  let missing: string | null = null;
  let shared = 0;
  const conflict = (what: string): FeatureComparison => ({ conflict: what, missing: null, shared });

  const kinds = new Set([...Object.keys(a.sizes), ...Object.keys(b.sizes)]);
  const numeric = (f: ProductFeatures) => {
    const out = new Set<string>();
    for (const k of ["length", "dn", "number"]) for (const v of f.sizes[k] ?? []) out.add(v);
    for (const v of f.sizes["length"] ?? []) if (Number(v) >= 100 && Number(v) % 10 === 0) out.add(fmt(Number(v) / 10));
    return out;
  };
  if (shapesConflict(a.shapes, b.shapes)) return conflict("Dimension");
  for (const kind of kinds) {
    const x = a.sizes[kind];
    const y = b.sizes[kind];
    if (x && y) {
      if (!subset(x, y) && !subset(y, x)) return conflict("Dimension");
      shared += 1;
      continue;
    }
    const only = (x ?? y)!;
    const other = x ? b : a;
    if (kind === "number" || kind === "length" || kind === "dn") {
      const pool = numeric(other);
      if (pool.size) {
        const own = kind === "length" ? numeric({ ...a, sizes: { length: only } }) : only;
        if (intersects(own, pool)) { shared += 1; continue; }
        if (kind === "number" || other.sizes["number"]) return conflict("Dimension");
      }
    }
    if (kind !== "roll") missing ??= "Dimension";
  }

  for (const group of new Set([...Object.keys(a.variants), ...Object.keys(b.variants)])) {
    const x = a.variants[group];
    const y = b.variants[group];
    if (x && y) {
      if (!intersects(x, y)) return conflict("Ausführung");
      shared += 1;
    } else missing ??= "Ausführung";
  }

  if (a.models.size && b.models.size) {
    if (!intersects(a.models, b.models)) return conflict("Modell");
    shared += 1;
  } else if (a.models.size || b.models.size) missing ??= "Modell";

  if (intersects(a.withParts, b.withoutParts) || intersects(b.withParts, a.withoutParts)) return conflict("Ausführung");

  if (a.pack !== b.pack) {
    if (a.pack && b.pack) {
      const generic = (p: string) => !p.includes(":");
      if (!(generic(a.pack) && b.pack.startsWith("stk:")) && !(generic(b.pack) && a.pack.startsWith("stk:"))) return conflict("Verpackung");
      shared += 1;
    } else if ((a.pack ?? b.pack)!.includes(":")) return conflict("Verpackung");
    else missing ??= "Verpackung";
  } else if (a.pack) shared += 1;

  return { conflict: null, missing, shared };
}

const PARTS = new Set(["sitz", "deckel", "armatur", "mischer", "dichtung", "halter", "halterung", "ventil", "siphon", "sifon", "ablauf", "abdeckung", "platte", "rosette", "kartusche", "schlauch", "anschluss", "adapter", "uebergang", "muffe", "nippel", "kappe", "stopfen", "filter", "einsatz", "griff", "hebel", "scharnier", "befestigung", "konsole", "unterschrank", "element", "rahmen", "blende", "taster", "betaetigungsplatte", "sieb", "strahlregler", "brause", "kopf", "stange", "rohr", "bogen", "winkel", "reduktion", "schelle", "bride", "schraube", "mutter", "ring", "manschette", "isolierung", "daemmung", "verlaengerung", "kupplung", "flansch", "pumpe", "thermostat", "fuehler", "motor", "trafo", "netzteil", "batterie", "akku"]);

const stem = (w: string) => (w.length > 5 ? w.replace(/(en|er|es|e|n|s)$/, "") : w);

function wordMatch(a: string, b: string) {
  if (a === b) return true;
  const x = stem(a), y = stem(b);
  return x === y || (Math.min(x.length, y.length) >= 5 && (x.startsWith(y) || y.startsWith(x)) && Math.abs(x.length - y.length) <= 2);
}

/** Share of the request's words found in the candidate. */
export function wordCoverage(request: string[], candidate: string[]) {
  if (!request.length || !candidate.length) return 0;
  return request.filter((w) => candidate.some((c) => wordMatch(w, c))).length / request.length;
}

export type MatchCandidate = {
  id: string;
  name: string;
  description?: string | null | undefined;
  unit?: string | null | undefined;
  manufacturer?: string | null | undefined;
  manufacturer_article_no?: string | null | undefined;
  supplier_article_no?: string | null | undefined;
  supplier_name?: string | null | undefined;
  created_at?: string | null | undefined;
  updated_at?: string | null | undefined;
};

/** The leading variant part of a catalogue description, without the long marketing text. */
export function variantText(description: string | null | undefined) {
  const d = (description ?? "").replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#39;/g, "'").trim();
  const lead = d.split(/(?:^|\n|\s{2,})\s*(?:Eigenschaften|Beschreibung|Verwendungszweck|Lieferumgang|Ausführung|Technische Daten|Lieferumfang|Vorteile|Merkmale|Anwendung|Hinweise?)(?:\s*:|\s+-|\s*\n|\s{2,})/i)[0]!.trim();
  return lead.length > 240 ? lead.slice(0, 240).replace(/\s+\S*$/, "") : lead;
}

export function candidateText(c: Pick<MatchCandidate, "name" | "description">) {
  const name = stripPositionTags(c.name);
  const d = stripPositionTags(variantText(c.description));
  if (!d || d === name) return name;
  return d.toLowerCase().startsWith(name.toLowerCase()) ? d : `${name} ${d}`;
}

/** Repeated snapshots of the same article count as one product. */
const company = (v: string | null | undefined) => fold(v ?? "").replace(/[^a-z0-9]+/g, " ").trim();

/** Manufacturer article numbers are only unique within one manufacturer. */
export function manufacturerArticle(c: Pick<MatchCandidate, "manufacturer" | "manufacturer_article_no">) {
  const mfr = articleKey(c.manufacturer_article_no);
  return mfr ? `m:${company(c.manufacturer)}:${mfr}` : null;
}

export function productIdentity(c: MatchCandidate) {
  const sup = articleKey(c.supplier_article_no);
  const seller = company(c.supplier_name);
  const named = `${fold(candidateText(c)).replace(/\s+/g, " ").trim()}:${company(c.manufacturer)}`;
  if (sup) return seller ? `s:${seller}:${sup}` : `s::${sup}:${named}`;
  const mfr = manufacturerArticle(c);
  if (mfr) return company(c.manufacturer) ? mfr : `${mfr}:${named}`;
  return `n:${named}:${canonicalUnit(c.unit) ?? ""}`;
}

const stamp = (c: MatchCandidate) => c.updated_at || c.created_at || "";

export function distinctProducts<T extends MatchCandidate>(rows: T[]): T[] {
  const map = new Map<string, T>();
  for (const r of rows) {
    const key = `${productIdentity(r)}|${canonicalUnit(r.unit) ?? ""}`;
    const prev = map.get(key);
    if (!prev || stamp(r) > stamp(prev)) map.set(key, r);
  }
  return [...map.values()];
}

function articleTokens(text: string) {
  const out = new Set<string>();
  for (const raw of text.split(/[\s,;()]+/)) {
    const key = articleKey(raw.replace(/^(art\.?-?nr\.?:?|nr\.?:?)/i, ""));
    if (key.length >= 5 && /\d{3,}/.test(key)) out.add(key);
  }
  return out;
}

/**
 * Every feature the request names must be on the product, and the product's own name must not
 * add a distinguishing feature the request leaves open.
 */
function featuresCovered(wanted: ProductFeatures, name: ProductFeatures, full: ProductFeatures, unit?: string | null) {
  const only = (f: ProductFeatures): ProductFeatures => ({ ...f, pack: null });
  const requestSide = (f: ProductFeatures, other: ProductFeatures): ProductFeatures => ({
    ...other,
    sizes: Object.fromEntries(Object.entries(other.sizes).filter(([k]) => k in f.sizes || (["length", "dn", "number"].includes(k) && ["length", "dn", "number"].some((n) => n in f.sizes)))),
    variants: Object.fromEntries(Object.entries(other.variants).filter(([k]) => k in f.variants)),
    models: f.models.size ? other.models : new Set(),
    pack: null,
  });
  if (compareFeatures(only(wanted), requestSide(wanted, full)).missing) return false;
  // A transition 20 x 16 is not the plain 20 mm part.
  for (const [kind, values] of Object.entries(wanted.sizes)) {
    const have = full.sizes[kind];
    if (have && !subset(values, have)) return false;
    const own = name.sizes[kind];
    if (own && kind !== "roll" && !subset(own, values)) return false;
  }
  for (const [group, values] of Object.entries(wanted.variants)) {
    const own = name.variants[group];
    if (own && !subset(own, values)) return false;
  }
  if (compareFeatures(only(name), requestSide(name, wanted)).missing) return false;
  const primary = ["length", "dn", "inch", "metric"];
  if (!primary.some((k) => wanted.sizes[k]) && !wanted.sizes["number"] && primary.some((k) => full.sizes[k])) return false;
  if (wanted.pack !== full.pack) {
    const u = canonicalUnit(unit);
    if (u !== "Pkg" && u !== "Karton") return false;
  }
  return true;
}

/**
 * Finds the one product that clearly matches a described material, or null.
 * A stated unit must equal the product's unit.
 */
export function findProductMatch<T extends MatchCandidate>(
  request: { description: string; unit?: string | null | undefined },
  candidates: T[],
  opts: { positions?: boolean } = {},
): T | null {
  const pool = opts.positions ? candidates : distinctProducts(candidates);
  const wanted = productFeatures(request.description);
  const unitOk = (c: T) => {
    if (request.unit?.trim()) return sameUnit(request.unit, c.unit);
    // Without a stated unit a package is only assumed when the description names one.
    const u = canonicalUnit(c.unit);
    return !!wanted.pack || !["Pkg", "Karton", "Rolle", "Beutel"].includes(u ?? "");
  };

  const tokens = articleTokens(request.description);
  const byArticle = pool.filter((c) => [c.manufacturer_article_no, c.supplier_article_no].some((n) => {
    const key = articleKey(n);
    return key.length >= 5 && tokens.has(key);
  }));
  if (byArticle.length) {
    const usable = byArticle.filter(unitOk);
    const identities = new Set(usable.map((c) => (company(c.manufacturer) && manufacturerArticle(c)) || productIdentity(c)));
    if (usable.length && identities.size === 1 && (!opts.positions || usable.length === 1)) {
      const pick = [...usable].sort((x, y) => stamp(y).localeCompare(stamp(x)))[0]!;
      const cmp = compareFeatures(wanted, productFeatures(candidateText(pick)));
      return cmp.conflict ? null : pick;
    }
    return null;
  }

  if (!wanted.words.length) return null;
  const scored: Array<{ c: T; score: number; exact: boolean }> = [];
  for (const c of pool) {
    if (!unitOk(c)) continue;
    const nameF = productFeatures(c.name);
    const fullF = productFeatures(candidateText(c));
    const brand = c.manufacturer ? productFeatures(c.manufacturer).words : [];
    const candidateWords = [...new Set([...nameF.words, ...brand])];
    const coverage = wordCoverage(wanted.words, candidateWords);
    if (coverage < 1) continue;
    const reverse = wordCoverage(nameF.words, wanted.words);
    if (reverse < 0.5) continue;
    // A different part of the same appliance is another product (WC vs. WC-Sitz).
    const extraWords = nameF.words.filter((w) => !wanted.words.some((x) => wordMatch(x, w)) && !brand.includes(w));
    if (extraWords.some((w) => PARTS.has(w) || PARTS.has(stem(w)))) continue;
    const cmp = compareFeatures(wanted, fullF);
    if (cmp.conflict) continue;
    if (!featuresCovered(wanted, nameF, fullF, c.unit)) continue;
    const exact = fold(stripPositionTags(request.description)).replace(/\s+/g, " ") === fold(stripPositionTags(c.name)).replace(/\s+/g, " ");
    scored.push({ c, score: coverage + reverse + cmp.shared * 0.25, exact });
  }
  if (!scored.length) return null;
  if (opts.positions && scored.length > 1) {
    const literal = (v: string) => fold(v).replace(/\s+/g, " ").trim();
    const same = scored.filter((x) => literal(x.c.name) === literal(request.description));
    if (same.length === 1) return same[0]!.c;
  }
  const exact = scored.filter((x) => x.exact);
  const list = (exact.length ? exact : scored).sort((x, y) => y.score - x.score);
  const best = list[0]!;
  const rivals = list.slice(1);
  if (rivals.length) {
    // The same manufacturer article from several suppliers is one product.
    const mfr = company(best.c.manufacturer) ? manufacturerArticle(best.c) : null;
    if (opts.positions || !mfr || rivals.some((r) => manufacturerArticle(r.c) !== mfr)) return null;
    return [best, ...rivals].map((r) => r.c).sort((x, y) => stamp(y).localeCompare(stamp(x)))[0]!;
  }
  return best.c;
}

/**
 * Whether an edited description names another product or variant than before.
 * Rewording and added details that the known product already has do not count.
 */
export function variantChanged(before: string, after: string, known?: string | null) {
  const norm = (v: string) => fold(v).replace(/\s+/g, " ").trim();
  if (norm(before) === norm(after) || !before.trim()) return false;
  const a = productFeatures(before);
  const b = productFeatures(after);
  const ref = known?.trim() ? productFeatures(known) : null;
  const cmp = compareFeatures(a, b);
  if (cmp.conflict) return true;
  if (ref && compareFeatures(ref, b).conflict && !compareFeatures(ref, a).conflict) return true;
  const covered = (kind: string, v: string) => !!ref?.sizes[kind]?.has(v);
  for (const kind of new Set([...Object.keys(a.sizes), ...Object.keys(b.sizes)])) {
    const x = a.sizes[kind] ?? new Set<string>();
    const y = b.sizes[kind] ?? new Set<string>();
    if ([...x].some((v) => !y.has(v))) return true;
    if ([...y].some((v) => !x.has(v) && !covered(kind, v))) return true;
  }
  for (const group of new Set([...Object.keys(a.variants), ...Object.keys(b.variants)])) {
    const x = a.variants[group] ?? new Set<string>();
    const y = b.variants[group] ?? new Set<string>();
    if ([...x].some((v) => !y.has(v))) return true;
    if ([...y].some((v) => !x.has(v) && !ref?.variants[group]?.has(v))) return true;
  }
  if ([...a.models].some((v) => !b.models.has(v))) return true;
  if ([...b.models].some((v) => !a.models.has(v) && !ref?.models.has(v))) return true;
  if (a.pack !== b.pack && !(b.pack && b.pack === ref?.pack)) return true;
  if (a.words.length && b.words.length && wordCoverage(a.words, b.words) === 0 && !(ref && wordCoverage(b.words, ref.words) > 0)) return true;
  return false;
}

/** Why a price set for one unit and description no longer fits, or null. */
export function priceBasisChange(basis: { unit: string; description: string }, next: { unit: string; description: string }, known?: string | null) {
  const u = (v: string) => v.trim() || "Stk";
  if (!sameUnit(u(basis.unit), u(next.unit))) return "Einheit";
  if (variantChanged(basis.description, next.description, known)) return "Variante";
  return null;
}
