import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const stream = vi.hoisted(() => vi.fn());
vi.mock("@lovable.dev/ai-gateway", async (orig) => ({ ...(await orig<typeof import("@lovable.dev/ai-gateway")>()), streamResponse: stream }));

import { PaymentRequiredError } from "@lovable.dev/ai-gateway";
import { resetDedupe } from "@/lib/ai/dedupe";
import { runReview } from "@/lib/review.server";

const db = () => fakeSupabase({
  jobs: [{ id: "j", title: "Bad", job_type: "project" }],
  voice_notes: [{ job_id: "j", kind: "text", transcript: "WC ersetzen", created_at: "1" }],
  job_photos: [],
  labour_items: [{ job_id: "j", description: "Montage WC", hours: 2, hourly_rate: 130, source: "estimate" }],
  material_requirements: [],
  open_questions: [],
});

function events(payload: unknown) {
  return (async function* () {
    yield { type: "response.output_text.delta", delta: JSON.stringify(payload) };
    yield { type: "response.completed", response: { model: "gpt-5.4-mini", usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 } } };
  })();
}
const ok = { hinweise: [{ art: "frage", text: "Ist eine Druckprobe eingeplant?", quelle: "angaben", ref: null }] };

beforeEach(() => {
  resetDedupe();
  stream.mockReset();
  stream.mockImplementation(async () => events(ok));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("KI-Prüfhilfe", () => {
  it("nutzt ein günstigeres Modell und schreibt nichts", async () => {
    const sb = db();
    const before = structuredClone(sb.tables);
    const r = await runReview(sb.client, "j", "grobkosten", [], { userId: "u" });
    expect(r.hints).toHaveLength(1);
    expect(stream.mock.calls[0]![0].model).toBe("openai/gpt-5.4-mini");
    expect(stream.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
    expect(sb.tables["labour_items"]).toEqual(before["labour_items"]);
  });

  it("vermeidet parallele und wiederholte Prüfungen, erlaubt aber bewusstes Neuprüfen", async () => {
    const sb = db();
    await Promise.all([runReview(sb.client, "j", "grobkosten", [], { userId: "u" }), runReview(sb.client, "j", "grobkosten", [], { userId: "u" })]);
    await runReview(sb.client, "j", "grobkosten", [], { userId: "u" });
    expect(stream).toHaveBeenCalledTimes(1);
    await runReview(sb.client, "j", "grobkosten", [], { userId: "u", force: true });
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it("meldet ungültige Antworten und fehlendes Guthaben", async () => {
    stream.mockImplementation(async () => events({ foo: [] }));
    expect((await runReview(db().client, "j", "grobkosten", [], { userId: "u" })).error).toContain("nicht gelesen");
    stream.mockImplementation(async () => { throw new PaymentRequiredError("pay"); });
    expect((await runReview(db().client, "j", "grobkosten", [], { userId: "u" })).error).toBe("KI-Guthaben aufgebraucht.");
  });
});
