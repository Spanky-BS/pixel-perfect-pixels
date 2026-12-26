import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { CircleHelp, Info, RefreshCw, ShieldCheck, X } from "lucide-react";
import { reviewJob } from "@/lib/review.functions";
import { SOURCE_LABEL, fingerprint, quickChecks, type Hint, type HintSnapshot, type HintStage } from "@/lib/job-hints";

type Stored = { fp: string; at: string; hints: Hint[]; compared: string[]; dismissed: string[] };
const MAX_VISIBLE = 3;
const storeKey = (jobId: string, stage: string) => `ht-pruefhilfe:${jobId}:${stage}`;

function readStored(key: string): Stored | null {
  if (typeof window === "undefined") return null;
  try {
    const v = JSON.parse(window.localStorage.getItem(key) ?? "null") as Partial<Stored> | null;
    if (!v || typeof v.fp !== "string" || !Array.isArray(v.hints)) return null;
    return { fp: v.fp, at: String(v.at ?? ""), hints: v.hints, compared: Array.isArray(v.compared) ? v.compared : [], dismissed: Array.isArray(v.dismissed) ? v.dismissed : [] };
  } catch {
    return null;
  }
}
function writeStored(key: string, value: Stored) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: the check simply runs again next time */ }
}

/**
 * Prüfhilfe: one calm card with free quick checks (live) and a few AI questions.
 * Looking at it never changes the job; the AI check runs once per opened step and on request.
 */
export function JobHints({ jobId, stage, snapshot, runSignal = 0 }: { jobId: string; stage: HintStage; snapshot: HintSnapshot | null; runSignal?: number }) {
  const run = useServerFn(reviewJob);
  const key = storeKey(jobId, stage);
  const [stored, setStored] = useState<Stored | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const started = useRef<string | null>(null);

  useEffect(() => { setStored(readStored(key)); setReady(true); started.current = null; }, [key]);

  const checks = useMemo(() => (snapshot ? quickChecks(snapshot) : []), [snapshot]);
  const fp = snapshot ? fingerprint(snapshot) : "";
  const hasContent = !!snapshot && snapshot.labour.length + snapshot.material.length > 0;

  async function check() {
    if (!snapshot || busy) return;
    setBusy(true);
    setError(null);
    const at = fingerprint(snapshot);
    try {
      const r = await run({ data: { jobId, stage: snapshot.stage, known: quickChecks(snapshot).map((h) => h.text) } });
      if (r.error) { setError(r.error); return; }
      const next: Stored = { fp: at, at: new Date().toISOString(), hints: r.hints, compared: r.comparedJobs, dismissed: (readStored(key)?.dismissed ?? []).filter((id) => id.startsWith("check:")) };
      writeStored(key, next);
      setStored(next);
    } catch {
      setError("Die KI-Prüfung ist im Moment nicht erreichbar.");
    } finally {
      setBusy(false);
    }
  }

  // Once per opened step when nothing was checked yet, and again right after a new AI evaluation of the Begehung.
  useEffect(() => {
    if (!ready || !hasContent) return;
    const token = `${key}:${runSignal}`;
    if (started.current === token) return;
    if (runSignal === 0 && readStored(key)) { started.current = token; return; }
    started.current = token;
    void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hasContent, key, runSignal]);

  if (!snapshot || !hasContent) return null;

  const dismissed = new Set(stored?.dismissed ?? []);
  const all = [...checks, ...(stored?.hints ?? [])].filter((h) => !dismissed.has(h.id));
  const visible = showAll ? all : all.slice(0, MAX_VISIBLE);
  const changed = !!stored && stored.fp !== fp;
  const dismiss = (id: string) => {
    const base: Stored = stored ?? { fp: "", at: "", hints: [], compared: [], dismissed: [] };
    const next = { ...base, dismissed: [...base.dismissed, id] };
    writeStored(key, next);
    setStored(next);
  };

  return (
    <section aria-label="Prüfhilfe" className="overflow-hidden rounded-xl border border-border bg-card" style={{ boxShadow: "var(--shadow-card)" }}>
      <div className="flex items-center gap-2 px-4 py-2">
        <ShieldCheck className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.75} />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">Prüfhilfe{all.length ? ` · ${all.length}` : ""}</h2>
        <button type="button" onClick={() => void check()} disabled={busy} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-primary disabled:opacity-60">
          <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
          {busy ? "KI prüft…" : stored ? "Neu prüfen" : "Mit KI prüfen"}
        </button>
      </div>

      {visible.length > 0 && (
        <ul className="divide-y divide-border border-t border-border">
          {visible.map((h) => (
            <li key={h.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2.5 py-2 pl-4 pr-1">
              {h.kind === "frage"
                ? <CircleHelp className="mt-0.5 h-4 w-4 text-primary" strokeWidth={1.75} aria-label="Rückfrage" />
                : <Info className="mt-0.5 h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-label="Hinweis" />}
              <div className="min-w-0">
                <p className="text-sm leading-snug">{h.text}</p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{h.source === "erfahrung" && h.jobTitle ? `${SOURCE_LABEL.erfahrung} «${h.jobTitle}»` : SOURCE_LABEL[h.source]}</p>
              </div>
              <button type="button" aria-label="Hinweis ausblenden" onClick={() => dismiss(h.id)} className="flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground active:bg-muted"><X className="h-4 w-4" /></button>
            </li>
          ))}
        </ul>
      )}
      {all.length > MAX_VISIBLE && (
        <button type="button" onClick={() => setShowAll(!showAll)} className="h-10 w-full border-t border-border text-sm font-medium text-primary active:bg-muted">
          {showAll ? "Weniger anzeigen" : `${all.length - MAX_VISIBLE} weitere anzeigen`}
        </button>
      )}

      <p className="border-t border-border px-4 py-2 text-xs leading-relaxed text-muted-foreground" role="status">
        {error
          ? error
          : busy
            ? "Die KI liest mit und vergleicht mit Richtwerten und deinen abgeschlossenen Aufträgen."
            : !stored
              ? "Schnellchecks laufen automatisch. Die KI-Prüfung startet auf Knopfdruck."
              : `${all.length === 0 ? "Nichts aufgefallen. " : ""}${changed ? "Seit der letzten KI-Prüfung geändert – «Neu prüfen» für den aktuellen Stand. " : ""}Grundlage: Branchenrichtwerte${stored.compared.length ? ` und ${stored.compared.length === 1 ? "1 ähnlicher eigener Auftrag" : `${stored.compared.length} ähnliche eigene Aufträge`}` : " – noch kein vergleichbarer eigener Auftrag abgeschlossen"}.`}
      </p>
    </section>
  );
}
