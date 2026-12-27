import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/CustomerForm";
import { confirmVoiceDrafts, draftsFromParse, parseVoiceTime, type VoiceTimeDraft } from "@/lib/voice-time";

export function VoiceTimeReview({
  transcript,
  technician,
  showDate = true,
  onCancel,
  onConfirm,
}: {
  transcript: string;
  technician: string;
  showDate?: boolean;
  onCancel: () => void;
  onConfirm: (rows: Array<{ hours: number; activity: string }>, meta: { date: string; technician: string; operationId: string }) => Promise<void>;
}) {
  const parsed = useMemo(() => parseVoiceTime(transcript), [transcript]);
  const [drafts, setDrafts] = useState<VoiceTimeDraft[]>(() => draftsFromParse(parsed));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [tech, setTech] = useState(technician);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const operationId = useRef<string | null>(null);

  function update(index: number, patch: Partial<VoiceTimeDraft>) {
    setDrafts((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function save() {
    if (running.current) return;
    const checked = confirmVoiceDrafts(drafts);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    running.current = true;
    setSaving(true);
    setError(null);
    try {
      await onConfirm(checked.rows, { date, technician: tech.trim() || technician, operationId: (operationId.current ??= crypto.randomUUID()) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Speichern fehlgeschlagen");
    } finally {
      running.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Erkannte Angaben prüfen und bei Bedarf korrigieren. Gespeichert wird erst nach dieser Bestätigung.</p>
      <p className="text-sm text-muted-foreground">Die erkannte Arbeitszeit wird unverändert übernommen, ohne Rundung auf Viertelstunden.</p>
      {parsed.message && <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm">{parsed.message}</p>}
      <Field label="Transkript">
        <Textarea className="min-h-20 text-base" value={transcript} readOnly />
      </Field>
      {drafts.map((draft, index) => (
        <div key={`${draft.source}-${index}`} className={`space-y-2 rounded-lg border p-3 ${draft.keep ? "bg-background" : "bg-muted/50 opacity-60"}`}>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="h-5 w-5" checked={draft.keep} onChange={(e) => update(index, { keep: e.target.checked })} />
              Eintrag {index + 1}
            </label>
            {draft.source && <span className="ml-auto text-xs text-muted-foreground">{draft.source}</span>}
          </div>
          {draft.message && draft.message !== parsed.message && <p className="text-sm text-muted-foreground">{draft.message}</p>}
          <Field label="Tätigkeit">
            <Input className="h-12 text-base" value={draft.activity} onChange={(e) => update(index, { activity: e.target.value })} />
          </Field>
          <Field label="Stunden">
            <Input
              className="h-12 text-base"
              inputMode="decimal"
              value={draft.hoursText}
              placeholder="Stunden ergänzen"
              onChange={(e) => update(index, { hoursText: e.target.value })}
            />
          </Field>
        </div>
      ))}
      <div className={showDate ? "grid grid-cols-2 gap-3" : ""}>
        {showDate && (
          <Field label="Datum">
            <Input className="h-12 text-base" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        )}
        <Field label="Techniker">
          <Input className="h-12 text-base" value={tech} onChange={(e) => setTech(e.target.value)} />
        </Field>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="grid grid-cols-2 gap-3">
        <Button variant="outline" className="h-12" onClick={onCancel}>Abbrechen</Button>
        <Button className="h-12 font-semibold" disabled={saving} onClick={() => void save()}>Arbeitszeit speichern</Button>
      </div>
    </div>
  );
}
