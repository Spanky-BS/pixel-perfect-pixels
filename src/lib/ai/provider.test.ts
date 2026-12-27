import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completeChat } from "@/lib/ai/provider";
import { modelForTask, REVIEW_MODEL, TASK_MODELS } from "@/lib/ai/models";
import { resetDedupe, singleFlight } from "@/lib/ai/dedupe";
import { sameModel } from "@/lib/ai/usage";
import { parseAiAnswer, revisionSchema, serviceSchema } from "@/lib/ai/validate";

beforeEach(() => {
  vi.stubEnv("LOVABLE_API_KEY", "test-key");
  vi.stubEnv("AI_PROVIDER", "lovable");
  vi.stubEnv("AI_MODEL", "");
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetDedupe();
});

const input = { task: "regie" as const, system: "s", userContent: "u" };

describe("KI-Modelle und Aufrufe", () => {
  it("nutzt verfügbare Modelle je Aufgabe und ersetzt das stillgelegte Standardmodell nachvollziehbar", () => {
    expect(Object.values(TASK_MODELS)).not.toContain("google/gemini-2.5-flash");
    expect(REVIEW_MODEL).toBe("openai/gpt-5.4-mini");
    expect(modelForTask("analyse", "google/gemini-2.5-flash")).toEqual({ model: "google/gemini-3.8-flash", replaced: "google/gemini-2.5-flash" });
    expect(modelForTask("regie", "")).toEqual({ model: "google/gemini-3.1-flash-lite", replaced: null });
    expect(modelForTask("regie", "google/gemini-3.8-flash").model).toBe("google/gemini-3.8-flash");
  });

  it("protokolliert Verbrauch und tatsächlich verwendetes Modell", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      model: "gemini-3.1-flash-lite", usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      choices: [{ finish_reason: "stop", message: { content: "ok" } }],
    }))));
    const r = await completeChat(input);
    expect(r.usage).toMatchObject({ task: "regie", requestedModel: "google/gemini-3.1-flash-lite", model: "gemini-3.1-flash-lite", inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    expect(console.warn).not.toHaveBeenCalled();
    expect(sameModel("google/gemini-2.5-flash", "gemini-3.8-flash")).toBe(false);
  });

  it("meldet einen unerwarteten Modellwechsel", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ model: "other-model", choices: [{ message: { content: "ok" } }] }))));
    const r = await completeChat(input);
    expect(r.usage.totalTokens).toBeNull();
    expect(console.warn).toHaveBeenCalledWith("ai-model-mismatch", expect.any(String));
  });

  it("bricht nach Zeitüberschreitung ab", async () => {
    vi.stubGlobal("fetch", vi.fn((_u: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    })));
    await expect(completeChat({ ...input, timeoutMs: 10 })).rejects.toMatchObject({ kind: "timeout" });
  });

  it("fängt Netzwerkausfall, fehlenden Schlüssel und abgeschnittene Antworten ab", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await expect(completeChat(input)).rejects.toMatchObject({ kind: "unavailable" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "x" } }] }))));
    await expect(completeChat(input)).rejects.toMatchObject({ kind: "invalid" });
    vi.stubEnv("LOVABLE_API_KEY", "");
    vi.stubEnv("AI_API_KEY", "");
    await expect(completeChat(input)).rejects.toMatchObject({ kind: "config" });
  });

  it("führt parallele gleiche Aufrufe nur einmal aus", async () => {
    const run = vi.fn(async () => 1);
    expect(await Promise.all([singleFlight("k", run), singleFlight("k", run)])).toEqual([1, 1]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("prüft Antworten der übrigen KI-Aufgaben", () => {
    expect(parseAiAnswer(serviceSchema, JSON.stringify({ arbeit: [{ beschreibung: "Siphon", stunden: null }], material: [] })).arbeit[0]?.stunden).toBeUndefined();
    expect(() => parseAiAnswer(serviceSchema, JSON.stringify({ arbeit: [{ stunden: 2 }] }))).toThrow();
    expect(() => parseAiAnswer(revisionSchema, JSON.stringify({ arbeit: [] }))).toThrow();
  });
});
