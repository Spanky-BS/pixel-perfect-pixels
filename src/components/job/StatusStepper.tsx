import { useEffect, useRef } from "react";
import { Check } from "lucide-react";
import { normalizeStatus, stepLabel, stepsFor } from "@/lib/app";

function projectStep(type: string, status: string) {
  return type !== "service" && status === "Abgeschlossen" ? "Rechnung" : status;
}

/**
 * Workflow stepper. Clicking a step only changes the view (`onSelect`).
 * Persisted job status is never changed here — only explicit business actions do that.
 */
export function StatusStepper({
  type,
  status,
  selected,
  onSelect,
}: {
  type: string;
  status: string;
  selected?: string;
  onSelect: (s: string) => void;
}) {
  const steps = stepsFor(type);
  const persisted = projectStep(type, normalizeStatus(type, status));
  const view = projectStep(type, selected ? normalizeStatus(type, selected) : persisted);
  const persistedIdx = Math.max(0, steps.indexOf(persisted));
  const viewIdx = Math.max(0, steps.indexOf(view));
  return (
    <StepBar
      label="Projektphasen"
      steps={steps.map((st, i) => ({ key: st, label: stepLabel(type, st), done: i < persistedIdx, current: i === persistedIdx }))}
      selected={steps[viewIdx] ?? ""}
      onSelect={onSelect}
    />
  );
}

export type StepItem = { key: string; label: string; done: boolean; current?: boolean };

/** Shared visual step bar: active view = navy pill, done = check, upcoming = muted number. */
export function StepBar({ label, steps, selected, onSelect, fill }: { label: string; steps: StepItem[]; selected: string; onSelect: (k: string) => void; fill?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const viewIdx = Math.max(0, steps.findIndex((s) => s.key === selected));
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>(`[data-step="${viewIdx}"]`);
    el?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [viewIdx]);
  return (
    <nav aria-label={label} className="surface p-1">
      <div ref={ref} className={`flex gap-1 overflow-x-auto [scrollbar-width:none] ${fill ? "*:flex-1" : ""}`}>
        {steps.map((s, i) => {
          const viewing = i === viewIdx;
          return (
            <button
              key={s.key}
              type="button"
              data-step={i}
              aria-current={viewing ? "step" : undefined}
              onClick={() => onSelect(s.key)}
              className={`flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg ${fill ? "whitespace-nowrap px-2" : "px-3"} text-sm font-semibold transition-colors ${
                viewing ? "bg-primary text-primary-foreground shadow-sm" : s.done ? "text-foreground active:bg-muted" : "text-muted-foreground active:bg-muted"
              }`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular ${
                  viewing
                    ? s.done ? "bg-primary-foreground text-primary" : "border-2 border-primary-foreground text-primary-foreground"
                    : s.done ? "bg-muted text-muted-foreground" : "border border-border text-muted-foreground"
                }`}
              >
                {s.done ? <Check className="h-3 w-3" strokeWidth={3} /> : i + 1}
              </span>
              {s.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
