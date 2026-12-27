import { modelForTask, type AiTask } from "@/lib/ai/models";
import { logAiError, logUsage, readUsage, type AiUsage } from "@/lib/ai/usage";

export type ChatPart = Record<string, unknown>;

export type AiTool = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type CompleteChatInput = {
  task?: AiTask;
  system: string;
  userContent: string | ChatPart[];
  tools?: AiTool[];
  toolName?: string;
  timeoutMs?: number;
};

export type CompleteChatResult = {
  toolArguments: string | null;
  text: string | null;
  usage: AiUsage;
};

export type AiErrorKind = "config" | "credits" | "rate" | "timeout" | "unavailable" | "invalid";

export class AiError extends Error {
  constructor(readonly kind: AiErrorKind, message: string) {
    super(message);
    this.name = "AiError";
  }
}

export const AI_MESSAGES: Record<AiErrorKind, string> = {
  config: "KI-Dienst nicht konfiguriert",
  credits: "KI-Guthaben aufgebraucht.",
  rate: "Zu viele Anfragen – bitte kurz warten.",
  timeout: "Die KI hat zu lange gebraucht. Bitte erneut versuchen oder manuell weiterarbeiten.",
  unavailable: "Die KI ist im Moment nicht verfügbar. Bitte später erneut versuchen oder manuell weiterarbeiten.",
  invalid: "Die KI-Antwort war unbrauchbar. Bestehende Angaben bleiben unverändert.",
};

const DEFAULT_TIMEOUT_MS = 60_000;

type ProviderConfig = {
  url: string;
  key: string;
  model: string;
};

function resolveProvider(task: AiTask): ProviderConfig {
  const provider = (process.env["AI_PROVIDER"] ?? "lovable").trim().toLowerCase();
  const configured = process.env["AI_MODEL"]?.trim();

  if (provider === "lovable" || provider === "") {
    const key = process.env["LOVABLE_API_KEY"] || process.env["AI_API_KEY"];
    if (!key) throw new AiError("config", AI_MESSAGES.config);
    const { model, replaced } = modelForTask(task, configured);
    if (replaced) console.warn("ai-model-retired", JSON.stringify({ task, configured: replaced, model }));
    const base = (process.env["LOVABLE_AI_GATEWAY_URL"]?.trim() || "https://ai.gateway.lovable.dev").replace(/\/+$/, "");
    return { url: `${base}/v1/chat/completions`, key, model };
  }

  const key = process.env["AI_API_KEY"] || process.env["LOVABLE_API_KEY"];
  if (!key) throw new AiError("config", AI_MESSAGES.config);
  const url = process.env["AI_BASE_URL"] || "https://api.openai.com/v1/chat/completions";
  return { url, key, model: configured || "gpt-4o-mini" };
}

function statusKind(status: number): AiErrorKind {
  if (status === 402) return "credits";
  if (status === 429) return "rate";
  if (status === 408 || status === 504) return "timeout";
  if (status === 401) return "config";
  return "unavailable";
}

type ChatResponse = {
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: string | null; tool_calls?: Array<{ function?: { name?: string; arguments?: string } }> | null };
  }>;
};

export async function completeChat(input: CompleteChatInput): Promise<CompleteChatResult> {
  const task = input.task ?? "analyse";
  const cfg = resolveProvider(task);
  const fail = (kind: AiErrorKind, reason: string, status?: number): never => {
    logAiError(task, cfg.model, reason, status);
    throw new AiError(kind, AI_MESSAGES[kind]);
  };
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: [
      { role: "system", content: input.system },
      { role: "user", content: input.userContent },
    ],
  };
  if (input.tools?.length && input.toolName) {
    body["tools"] = input.tools;
    body["tool_choice"] = { type: "function", function: { name: input.toolName } };
  }

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let json: ChatResponse;
  try {
    const res = await fetch(cfg.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) fail(statusKind(res.status), "http", res.status);
    try {
      json = (await res.json()) as ChatResponse;
    } catch (e) {
      if (controller.signal.aborted) throw e;
      return fail("invalid", "unreadable");
    }
  } catch (e) {
    if (e instanceof AiError) throw e;
    if (controller.signal.aborted) return fail("timeout", "timeout");
    return fail("unavailable", "network");
  } finally {
    clearTimeout(timer);
  }

  const usage = readUsage(task, cfg.model, json, Date.now() - started);
  logUsage(usage);
  const choice = json?.choices?.[0];
  if (!choice?.message) return fail("invalid", "no_choice");
  if (choice.finish_reason === "length" || choice.finish_reason === "content_filter" || choice.finish_reason === "error") {
    return fail("invalid", `finish_${choice.finish_reason}`);
  }
  const msg = choice.message;
  const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const call = calls.find((c) => !c.function?.name || c.function.name === input.toolName);
  const args = typeof call?.function?.arguments === "string" ? call.function.arguments : null;
  const text = typeof msg.content === "string" ? msg.content : null;
  return { toolArguments: args, text, usage };
}
