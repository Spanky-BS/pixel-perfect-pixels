import type { ChatModels, ResponsesModels } from "@lovable.dev/ai-gateway";

export type AiTask =
  | "analyse"
  | "bildbeschrieb"
  | "rechnung"
  | "regie"
  | "ausfuehrung"
  | "offertanpassung"
  | "rubriktext";

type ChatModel = Extract<ChatModels, "google/gemini-3.8-flash" | "google/gemini-3.1-flash-lite">;

/** Fixed model per task. Nothing switches models at runtime. */
export const TASK_MODELS: Record<AiTask, ChatModel> = {
  analyse: "google/gemini-3.8-flash",
  rechnung: "google/gemini-3.8-flash",
  offertanpassung: "google/gemini-3.8-flash",
  bildbeschrieb: "google/gemini-3.1-flash-lite",
  regie: "google/gemini-3.1-flash-lite",
  ausfuehrung: "google/gemini-3.1-flash-lite",
  rubriktext: "google/gemini-3.1-flash-lite",
};

export const REVIEW_MODEL: Extract<ResponsesModels, "openai/gpt-5.4-mini"> = "openai/gpt-5.4-mini";

/** The former default. The gateway retired it, so a leftover setting falls back to the task models. */
const LEGACY_DEFAULT = "google/gemini-2.5-flash";

const RETIRED: Record<string, string> = {
  "google/gemini-2.5-flash-lite": "google/gemini-3.1-flash-lite",
  "google/gemini-2.5-pro": "google/gemini-3.8-flash",
  "google/gemini-3-pro-preview": "google/gemini-3.1-pro-preview",
  "google/gemini-3.1-flash-lite-preview": "google/gemini-3.1-flash-lite",
  "google/gemini-3.6-flash": "google/gemini-3.8-flash",
  "openai/gpt-5": "openai/gpt-6-sol",
  "openai/gpt-5-mini": "openai/gpt-6-luna",
  "openai/gpt-5-nano": "openai/gpt-6-luna",
};

export function modelForTask(task: AiTask, configured?: string | null): { model: string; replaced: string | null } {
  const wanted = (configured ?? "").trim();
  if (!wanted) return { model: TASK_MODELS[task], replaced: null };
  if (wanted === LEGACY_DEFAULT) return { model: TASK_MODELS[task], replaced: wanted };
  const successor = RETIRED[wanted];
  if (successor) return { model: successor, replaced: wanted };
  return { model: wanted, replaced: null };
}
