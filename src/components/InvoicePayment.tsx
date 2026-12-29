import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { INVOICE_STATUS_LABEL, type Clarification, type InvoiceStatus, type OverviewInvoice } from "@/lib/invoice-overview";
import { PAYMENT_SAVE_FAILED, setInvoicePaid } from "@/lib/invoice-payment";

type PayableInvoice = Pick<OverviewInvoice, "id" | "job_id" | "kind" | "number" | "status" | "released_at" | "paid_at">;

/** Payment toggle shared by the job view and the invoice overview. */
export function useInvoicePayment(inv: PayableInvoice) {
  const qc = useQueryClient();
  const running = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(target: PayableInvoice, paid: boolean, undoable: boolean, at?: Date) {
    if (running.current) return;
    running.current = true;
    setSaving(true);
    setError(null);
    try {
      const previous = target.paid_at ? new Date(target.paid_at) : undefined;
      const saved = await setInvoicePaid(qc, target, paid, at);
      const message = `${saved.number} ${paid ? "als bezahlt markiert" : "wieder offen"}`;
      toast.success(message, undoable ? {
        // Undoing a reopening restores the original payment date.
        action: { label: "Rückgängig", onClick: () => void save(saved, !paid, false, paid ? undefined : previous) },
      } : undefined);
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : PAYMENT_SAVE_FAILED;
      setError(message);
      toast.error(message);
    } finally {
      running.current = false;
      setSaving(false);
    }
  }

  return { saving, error, toggle: () => save(inv, inv.status !== "bezahlt", true) };
}

const TONE: Record<InvoiceStatus, string> = {
  offen: "bg-accent text-accent-foreground",
  ueberfaellig: "bg-destructive/10 text-destructive",
  bezahlt: "bg-success/15 text-success",
  entwurf: "bg-muted text-muted-foreground",
  storniert: "bg-muted text-muted-foreground",
};

export function InvoiceStatusBadge({ status }: { status: InvoiceStatus }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[11px] font-medium ${TONE[status]}`}>
      {INVOICE_STATUS_LABEL[status]}
    </span>
  );
}

export function ClarificationNote({ clarification }: { clarification: Clarification }) {
  return (
    <p className="mt-1 flex items-start gap-1.5 text-xs text-foreground">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warning" />
      <span><span className="font-semibold">Klärfall:</span> {clarification.text}</span>
    </p>
  );
}

export function PaymentError({ error }: { error: string | null }) {
  return error ? <p role="alert" className="mt-1 text-xs text-destructive">{error}</p> : null;
}
