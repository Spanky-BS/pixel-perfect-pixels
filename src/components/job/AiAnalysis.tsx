import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Check, X, Plus, RotateCcw, CircleHelp, MessageSquareReply } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { analyzeJob } from "@/lib/ai.functions";

type P = Record<string, unknown>;

/** Prefix of the text note that stores an answer to an open question (picked up by the next AI run). */
export const answerPrefix = (question: string) => `Antwort zu «${question}»: `;

/**
 * Runs the AI on the Begehung and stores proposals.
 * Existing positions, answered questions and rubric texts stay unchanged.
 */
/** Short notice about sources the AI could not use. */
function sourceNotice(sources: string[] | undefined) {
  if (!sources?.length) return null;
  const shown = sources.slice(0, 2).join(", ");
  return `Nicht ausgewertet: ${shown}${sources.length > 2 ? ` und ${sources.length - 2} weitere` : ""}`;
}

export function useAnalyzeAndApply(jobId: string) {
  const qc = useQueryClient();
  const runAnalysis = useServerFn(analyzeJob);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  /** "ready" = proposals stored, "unchanged" = same Begehung as last time, "empty" = no captures, null = failed */
  async function run(opts?: { quiet?: boolean; force?: boolean; onForce?: () => void }): Promise<"ready" | "unchanged" | "empty" | null> {
    if (running.current) return null;
    running.current = true;
    setBusy(true);
    try {
      const r = await runAnalysis({ data: { jobId, ...(opts?.force ? { force: true } : {}) } });
      const notice = sourceNotice(r.skippedSources ?? r.skippedDocuments);
      if (r.nothingNew) {
        toast.message(notice ?? "Keine Aufnahmen der Begehung. Bestehende Angaben bleiben unverändert.");
        return "empty";
      }
      if (r.unchanged) {
        const onForce = opts?.onForce ?? (() => void run({ force: true }));
        toast.message("Begehung unverändert – bisherige Auswertung übernommen.", {
          ...(notice ? { description: notice } : {}),
          duration: 8000,
          action: { label: "Trotzdem neu", onClick: onForce },
        });
        qc.invalidateQueries({ queryKey: ["ai", jobId] });
        return "unchanged";
      }
      const { data: rows, error } = await supabase.from("ai_suggestions").select("*").eq("job_id", jobId).eq("state", "pending");
      if (error) throw new Error(error.message);
      const { data: kept, error: openError } = await supabase.from("open_questions").select("text").eq("job_id", jobId);
      if (openError) throw new Error(openError.message);
      const keptTexts = new Set((kept ?? []).map((o) => o.text.toLowerCase()));
      const opens = (rows ?? []).filter((x) => x.kind === "open").map((x) => ({ job_id: jobId, text: String(((x.payload ?? {}) as P)["text"] ?? ""), source: "ai" }))
        .filter((o) => o.text && !keptTexts.has(o.text.toLowerCase()));
      if (opens.length) {
        const { error: insertError } = await supabase.from("open_questions").insert(opens);
        if (insertError) throw new Error(insertError.message);
      }
      if (notice) toast.warning(notice, { duration: 8000 });
      ["open", "ai", "notes", "photos", "documents"].forEach((k) => qc.invalidateQueries({ queryKey: [k, jobId] }));
      if (!opts?.quiet) toast.success("Vorschläge bereit – bitte prüfen und übernehmen");
      return "ready";
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Auswertung fehlgeschlagen");
      return null;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  /** true = proposals ready, false = nothing new, null = failed */
  async function analyze(): Promise<boolean | null> {
    const result = await run();
    return result === null ? null : result === "ready";
  }
  return { analyze, run, busy };
}

export function OpenQuestions({ jobId }: { jobId: string }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const q = useQuery({
    queryKey: ["open", jobId],
    queryFn: async () => {
      const [{ data, error }, { data: notes }] = await Promise.all([
        supabase.from("open_questions").select("*").eq("job_id", jobId).order("created_at"),
        supabase.from("voice_notes").select("transcript").eq("job_id", jobId).eq("kind", "text").like("transcript", "Antwort zu «%"),
      ]);
      if (error) throw error;
      return (data ?? []).map((o) => {
        const pre = answerPrefix(o.text);
        const note = [...(notes ?? [])].reverse().find((x) => x.transcript?.startsWith(pre));
        return { ...o, answer: note?.transcript?.slice(pre.length) ?? null };
      });
    },
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["open", jobId] });
  async function setStatus(id: string, status: string) {
    await supabase.from("open_questions").update({ status }).eq("id", id);
    refresh();
  }
  async function answer(o: { id: string; text: string }, a: string) {
    if (!a.trim()) return;
    const { error } = await supabase.from("voice_notes").insert({ job_id: jobId, kind: "text", transcript: answerPrefix(o.text) + a.trim() });
    if (error) return toast.error(error.message);
    await setStatus(o.id, "geklärt");
    qc.invalidateQueries({ queryKey: ["notes", jobId] });
    toast.success("Antwort gespeichert – fliesst bei der nächsten KI-Auswertung ein");
  }
  async function add() {
    if (!text.trim()) return;
    await supabase.from("open_questions").insert({ job_id: jobId, text: text.trim() });
    setText("");
    refresh();
  }
  const list = q.data ?? [];
  const open = list.filter((o) => o.status === "offen");
  const done = list.filter((o) => o.status !== "offen");
  if (!list.length) return null;
  return (
    <section className="overflow-hidden rounded-xl border border-warning/50 bg-card" style={{ boxShadow: "var(--shadow-card)" }}>
      <div className="flex items-center gap-2 border-b border-warning/30 bg-warning/[0.10] px-4 py-3">
        <CircleHelp className="h-5 w-5 shrink-0 text-warning" strokeWidth={2} />
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold">{open.length ? `${open.length} offene ${open.length === 1 ? "Frage" : "Fragen"}` : "Alle Fragen erledigt"}</h2>
          <p className="text-xs text-muted-foreground">Antworten verbessern die nächste KI-Auswertung.</p>
        </div>
      </div>
      <div className="divide-y divide-border">
        {open.map((o) => <OpenRow key={o.id} q={o} onAnswer={(a) => answer(o, a)} onStatus={(st) => setStatus(o.id, st)} />)}
      </div>
      {done.length > 0 && (
        <details className="border-t border-border px-4 py-2.5">
          <summary className="cursor-pointer text-sm font-medium text-muted-foreground">{done.length} erledigt</summary>
          <div className="mt-2 space-y-1">
            {done.map((o) => (
              <div key={o.id} className="flex items-start justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <div className={o.status === "nicht relevant" ? "text-muted-foreground line-through" : ""}>{o.text}</div>
                  {o.answer && <div className="font-medium text-primary">→ {o.answer}</div>}
                </div>
                <button aria-label="Wieder öffnen" onClick={() => setStatus(o.id, "offen")} className="flex h-8 w-8 shrink-0 items-center justify-center text-muted-foreground"><RotateCcw className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
        </details>
      )}
      <div className="flex gap-2 border-t border-border p-3">
        <Input className="h-10 bg-muted/50 text-[15px] shadow-none" value={text} onChange={(e) => setText(e.target.value)} placeholder="Eigene Frage notieren" onKeyDown={(e) => e.key === "Enter" && add()} />
        <button onClick={add} disabled={!text.trim()} aria-label="Hinzufügen" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border text-primary disabled:opacity-40"><Plus className="h-5 w-5" /></button>
      </div>
    </section>
  );
}

function OpenRow({ q, onAnswer, onStatus }: { q: { text: string }; onAnswer: (a: string) => void; onStatus: (s: string) => void }) {
  const [a, setA] = useState("");
  const [answering, setAnswering] = useState(false);
  return (
    <div className="px-4 py-3">
      <p className="text-[15px] leading-snug">{q.text}</p>
      {answering ? (
        <div className="mt-2 flex gap-2">
          <Input autoFocus className="h-10 text-[15px]" value={a} onChange={(e) => setA(e.target.value)} placeholder="Antwort, z.B. Rohr 16 mm"
            onBlur={() => { if (!a.trim()) { setA(""); setAnswering(false); } }}
            onKeyDown={(e) => { if (e.key === "Enter" && a.trim()) onAnswer(a); if (e.key === "Escape") setAnswering(false); }} />
          <button disabled={!a.trim()} onClick={() => onAnswer(a)} className="h-10 shrink-0 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground disabled:opacity-40">Speichern</button>
        </div>
      ) : (
        <div className="mt-2 flex gap-1.5">
          <button onClick={() => setAnswering(true)} className="flex h-9 items-center gap-1.5 rounded-full bg-primary/[0.08] px-3 text-sm font-medium text-primary"><MessageSquareReply className="h-4 w-4" />Antworten</button>
          <button onClick={() => onStatus("geklärt")} className="flex h-9 items-center gap-1 rounded-full border border-border px-3 text-sm font-medium"><Check className="h-4 w-4" />Erledigt</button>
          <button onClick={() => onStatus("nicht relevant")} aria-label="Verwerfen" className="flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted-foreground"><X className="h-4 w-4" /></button>
        </div>
      )}
    </div>
  );
}
