import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { type WorkflowAction } from "@/lib/workflow-guidance";

export function WorkflowGuide({ step, action, previous, onSelect }: {
  step: string;
  action: WorkflowAction;
  previous?: string;
  onSelect: (step: string) => void;
}) {
  const lastStep = useRef(step);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (lastStep.current !== step) {
      lastStep.current = step;
      setNotice("");
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [step]);

  function proceed() {
    if (action.next) { onSelect(action.next); return; }
    const target = document.querySelector<HTMLElement>(`[data-workflow-target="${action.target}"]`);
    if (!target) {
      setNotice("Bitte zuerst die Angaben in diesem Schritt ergänzen.");
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    target.scrollIntoView({ block: "center", behavior: "instant" });
    target.focus({ preventScroll: true });
    // Focus and a lasting outline identify the existing action; never click it automatically.
    document.querySelectorAll("[data-workflow-highlight]").forEach((el) => el.removeAttribute("data-workflow-highlight"));
    target.setAttribute("data-workflow-highlight", "true");
    setNotice("Hier prüfen und bewusst bestätigen.");
  }

  return (
    <>
      <div className="h-28" aria-hidden="true" />
      <nav aria-label="Nächster Schritt" className="fixed inset-x-3 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-20 mx-auto max-w-2xl rounded-xl border border-border bg-card p-2 shadow-sm lg:bottom-4 lg:left-64 lg:right-10">
        <p className="mb-1.5 px-1 text-[11px] leading-snug text-muted-foreground" aria-live="polite">{notice || action.hint}</p>
        <div className="flex gap-2">
          {previous && <button type="button" aria-label="Vorheriger Schritt" onClick={() => onSelect(previous)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border bg-card"><ArrowLeft className="h-5 w-5" /></button>}
          <button type="button" onClick={proceed} className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-lg bg-workflow px-3 py-2 text-sm font-semibold text-workflow-foreground active:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-workflow">
            <span>{action.label}</span><ArrowRight className="h-5 w-5 shrink-0" />
          </button>
        </div>
      </nav>
    </>
  );
}