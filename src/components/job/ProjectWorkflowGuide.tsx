import { projectGuidance } from "@/lib/workflow-guidance";
import { PROJECT_STEPS } from "@/lib/app";
import { useCustomerInvoices } from "@/components/job/Rechnung";
import { WorkflowGuide } from "@/components/job/WorkflowGuide";
import { useQuery } from "@tanstack/react-query";
import { quotationsQuery } from "@/lib/queries";
import { hasOfferConfirmation } from "@/lib/project-quote";

export function ProjectWorkflowGuide({ jobId, step, persisted, onSelect }: { jobId: string; step: string; persisted: string; onSelect: (step: string) => void }) {
  const invoices = useCustomerInvoices(jobId);
  const invoiceCreated = (invoices.data ?? []).some((invoice) => invoice.kind === "schluss" && invoice.status !== "storniert");
  const quotations = useQuery(quotationsQuery(jobId));
  const statusLocked = PROJECT_STEPS.indexOf(persisted as typeof PROJECT_STEPS[number]) >= PROJECT_STEPS.indexOf("Ausführung");
  const confirmed = statusLocked && (hasOfferConfirmation(quotations.data) || invoiceCreated || !quotations.data || !invoices.data);
  const index = PROJECT_STEPS.indexOf(step as typeof PROJECT_STEPS[number]);
  const previous = PROJECT_STEPS[index - 1];
  return <WorkflowGuide step={step} action={projectGuidance(step, confirmed, invoiceCreated)} {...(previous ? { previous } : {})} onSelect={onSelect} />;
}