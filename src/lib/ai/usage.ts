/** What the AI service reported for one call. Missing values stay null; nothing is estimated. */
export type AiUsage = {
  task: string;
  requestedModel: string;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  durationMs: number;
};

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

export function readUsage(task: string, requestedModel: string, response: unknown, durationMs: number): AiUsage {
  const r = (response && typeof response === "object" ? response : {}) as Record<string, unknown>;
  const u = (r["usage"] && typeof r["usage"] === "object" ? r["usage"] : {}) as Record<string, unknown>;
  return {
    task,
    requestedModel,
    model: typeof r["model"] === "string" && r["model"] ? r["model"] : null,
    inputTokens: count(u["prompt_tokens"] ?? u["input_tokens"]),
    outputTokens: count(u["completion_tokens"] ?? u["output_tokens"]),
    totalTokens: count(u["total_tokens"]),
    durationMs,
  };
}

/** Providers may answer with their native or dated id, e.g. "gpt-5.4-mini-2026-03-17". */
export function sameModel(requested: string, used: string): boolean {
  const bare = (m: string) => m.toLowerCase().split("/").pop() ?? "";
  const a = bare(requested);
  const b = bare(used);
  return a === b || b.startsWith(`${a}-`);
}

export function logUsage(usage: AiUsage) {
  console.info("ai-usage", JSON.stringify(usage));
  if (usage.model && !sameModel(usage.requestedModel, usage.model)) {
    console.warn("ai-model-mismatch", JSON.stringify({ task: usage.task, requestedModel: usage.requestedModel, model: usage.model }));
  }
}

export function logAiError(task: string, model: string, reason: string, status?: number) {
  console.error("ai-error", JSON.stringify({ task, model, reason, status: status ?? null }));
}
