/**
 * Saves related rows in one database transaction (migration 0023).
 * Reusing the same operation id on a retry never stores the rows twice.
 */
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

export const SAVE_FAILED = "Speichern fehlgeschlagen. Bitte erneut versuchen.";
export const ALREADY_SAVED = "Bereits gespeichert – es wurde nichts doppelt angelegt.";

export class SaveError extends Error {
  constructor(readonly detail: string, readonly code = "") {
    super(SAVE_FAILED);
    this.name = "SaveError";
  }
  /** The database rejected the transaction, so nothing of it was stored. */
  get rejected() {
    return /^(P0|2[23]|42)/.test(this.code);
  }
}

export const newOperationId = () => crypto.randomUUID();
export const toJson = (value: unknown) => value as Json;

export function saveError(error: unknown): SaveError {
  if (error instanceof SaveError) return error;
  const detail = error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
  const code = error && typeof error === "object" && "code" in error ? String(error.code ?? "") : "";
  console.error("Speichern fehlgeschlagen:", detail);
  return new SaveError(detail, code);
}

/** Runs one transactional save. Resolves true when this operation had already been stored. */
export async function runSave(call: () => PromiseLike<{ data: boolean | null; error: { message: string } | null }>): Promise<boolean> {
  let result: { data: boolean | null; error: { message: string } | null };
  try {
    result = await call();
  } catch (e) {
    throw saveError(e);
  }
  if (result.error) throw saveError(result.error);
  return result.data === true;
}

/** Whether an operation was stored. Null when the answer could not be read. */
export async function operationSaved(operationId: string): Promise<boolean | null> {
  try {
    const { data, error } = await supabase.from("save_operations").select("operation_id").eq("operation_id", operationId).maybeSingle();
    return error ? null : !!data;
  } catch {
    return null;
  }
}

export type ServiceCaptureSave = {
  labour?: Array<{ description: string; hours: number; hourly_rate: number; technician: string; start_at?: string }>;
  material?: Array<{ description: string; quantity: number; unit: string; sales_price: number }>;
  extras?: Array<{ kind: string; description: string; price: number }>;
  vehicle?: number | null;
  notes?: string | null;
};

export const saveServiceCapture = (jobId: string, operationId: string, payload: ServiceCaptureSave) =>
  runSave(() => supabase.rpc("save_service_capture", { p_job_id: jobId, p_operation_id: operationId, p_payload: toJson(payload) }));

export type ExecutionSave = {
  entries: Array<{
    labour_item_id: string | null;
    extra?: { description: string; hourly_rate: number; notes: string | null; sort_order: number } | null;
    hours: number;
    notes: string | null;
    technician: string;
    worked_on: string | null;
  }>;
  materials?: Array<{ material_id: string | null; description: string; quantity: number; unit: string; sort_order: number }>;
};

export const saveExecutionEntries = (jobId: string, operationId: string, payload: ExecutionSave) =>
  runSave(() => supabase.rpc("save_execution_entries", { p_job_id: jobId, p_operation_id: operationId, p_payload: toJson(payload) }));

export type PositionsSave = {
  labour_inserts: Array<{ description: string; hours: number; hourly_rate: number; notes: string | null; rubric: string; sort_order: number }>;
  material_inserts: Array<{
    description: string; quantity: number; unit: string; notes: string | null; rubric: string; category_id: string | null;
    preferred_brand: string | null; dimensions: string | null; finish: string | null; sort_order: number;
  }>;
  labour_updates: Array<{ id: string; hours: number }>;
  material_updates: Array<{ id: string; quantity: number; unit: string }>;
};

export const saveCostEstimate = (jobId: string, operationId: string, payload: Partial<PositionsSave> & {
  expected?: unknown;
  labour_deletes?: string[];
  material_deletes?: string[];
  estimate: { tolerance: number; notes: string; sections: Array<{ section: string; amount: number }> };
}) => runSave(() => supabase.rpc("save_cost_estimate", { p_job_id: jobId, p_operation_id: operationId, p_payload: toJson(payload) }));

export type ProposalDecision = { decision: "uebernommen" | "verworfen"; keys: string[]; row_ids: string[] };

export const saveProposalDecisions = (jobId: string, operationId: string, payload: Partial<PositionsSave> & {
  stage: "offerte" | "grobkosten";
  open_keys?: string[];
  revisions?: Array<{ kind: string; payload: unknown }>;
  decisions: ProposalDecision[];
}) => runSave(() => supabase.rpc("save_proposal_decisions", { p_job_id: jobId, p_operation_id: operationId, p_payload: toJson(payload) }));

export const saveSupplierInvoiceReview = (invoiceId: string, operationId: string, payload: unknown) =>
  runSave(() => supabase.rpc("save_supplier_invoice_review", { p_invoice_id: invoiceId, p_operation_id: operationId, p_payload: toJson(payload) }));

export const applySupplierInvoiceMatch = (itemId: string, payload: unknown) =>
  runSave(() => supabase.rpc("apply_supplier_invoice_match", { p_item_id: itemId, p_payload: toJson(payload) }));
