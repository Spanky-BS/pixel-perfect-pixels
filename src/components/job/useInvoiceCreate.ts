import { useRef } from "react";
import { toast } from "sonner";
import { useSaveOperation } from "@/components/job/useSaveOperation";
import { ALREADY_SAVED, SaveError } from "@/lib/batch-save";
import { createCustomerInvoice, earlierInvoiceAttempt, invoiceCreateMessage, type NewInvoice } from "@/lib/invoice-create";

/** One invoice creation at a time; a retry after an unclear save reuses the same operation id. */
export function useInvoiceCreate(jobId: string, refresh: () => unknown) {
  const operation = useSaveOperation();
  const unresolved = useRef(false);

  async function create(success: string, prepare: () => Promise<NewInvoice | null>, done?: () => void) {
    await operation.run(async (first) => {
      let id = first;
      try {
        if (unresolved.current) {
          const earlier = await earlierInvoiceAttempt(id);
          if (earlier !== "open") {
            operation.reset();
            unresolved.current = false;
            if (earlier === "stored") {
              toast.success(ALREADY_SAVED);
              done?.();
              await refresh();
              return;
            }
            id = operation.operationId();
          }
        }
        const payload = await prepare();
        if (!payload) return;
        unresolved.current = true;
        const replayed = await createCustomerInvoice(jobId, id, payload);
        operation.reset();
        unresolved.current = false;
        toast.success(replayed ? ALREADY_SAVED : success);
        done?.();
        await refresh();
      } catch (e) {
        if (e instanceof SaveError && e.rejected) {
          operation.reset();
          unresolved.current = false;
        }
        toast.error(invoiceCreateMessage(e));
        void refresh();
      }
    });
  }

  return { saving: operation.saving, create };
}
