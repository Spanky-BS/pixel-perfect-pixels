import { useRef, useState } from "react";
import { newOperationId } from "@/lib/batch-save";

/** One save at a time, with an operation id that survives retries until the save is confirmed. */
export function useSaveOperation() {
  const running = useRef(false);
  const id = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  return {
    saving,
    isRunning: () => running.current,
    operationId: () => (id.current ??= newOperationId()),
    reset: () => { id.current = null; },
    async run(task: (operationId: string) => Promise<void>) {
      if (running.current) return;
      running.current = true;
      setSaving(true);
      try {
        await task((id.current ??= newOperationId()));
      } finally {
        running.current = false;
        setSaving(false);
      }
    },
  };
}
