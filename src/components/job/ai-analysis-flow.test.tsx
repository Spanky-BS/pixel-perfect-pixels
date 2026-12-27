import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const run = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ message: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => run }));
vi.mock("@tanstack/react-query", () => ({ useQuery: vi.fn(), useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/ai.functions", () => ({ analyzeJob: {} }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => {
    const chain = { select: () => chain, eq: () => chain, insert: () => chain, then: (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r) };
    return chain;
  } },
}));

import { useAnalyzeAndApply } from "./AiAnalysis";
import { VoiceRecorder } from "./VoiceRecorder";

beforeEach(() => {
  run.mockReset();
  Object.values(toast).forEach((f) => f.mockReset());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("KI-Analyse in der Oberfläche", () => {
  it("bietet bei unveränderter Begehung eine bewusste Neuanalyse an", async () => {
    run.mockResolvedValueOnce({ count: 0, skippedDocuments: [], skippedSources: [], nothingNew: false, unchanged: true });
    run.mockResolvedValueOnce({ count: 1, skippedDocuments: [], skippedSources: ["Foto 2 (Bild konnte nicht geladen werden)"], nothingNew: false, unchanged: false });
    const { result } = renderHook(() => useAnalyzeAndApply("job"));
    await act(async () => { expect(await result.current.run()).toBe("unchanged"); });
    const action = toast.message.mock.calls[0]![1].action as { label: string; onClick: () => void };
    expect(action.label).toBe("Trotzdem neu");
    await act(async () => { action.onClick(); });
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(run.mock.calls[1]![0]).toEqual({ data: { jobId: "job", force: true } });
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining("Foto 2"), expect.anything()));
  });

  it("startet keine parallele zweite Analyse", async () => {
    let done: (v: unknown) => void = () => {};
    run.mockImplementation(() => new Promise((r) => { done = r; }));
    const { result } = renderHook(() => useAnalyzeAndApply("job"));
    let first: Promise<unknown> = Promise.resolve();
    act(() => { first = result.current.run(); });
    await act(async () => { expect(await result.current.run()).toBeNull(); });
    await act(async () => { done({ count: 1, skippedDocuments: [], skippedSources: [], nothingNew: false, unchanged: false }); await first; });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("Sprachaufnahme", () => {
  function media() {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }) } });
    class Rec {
      static isTypeSupported = () => true;
      mimeType = "audio/mp4";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {}
      stop() { this.ondataavailable?.({ data: new Blob(["a"]) }); this.onstop?.(); }
    }
    vi.stubGlobal("MediaRecorder", Rec);
  }

  it("weist auf eine Aufnahme ohne Transkript hin", async () => {
    media();
    render(<VoiceRecorder onSave={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Aufnahme starten" }));
    fireEvent.click(await screen.findByRole("button", { name: "Aufnahme stoppen" }));
    expect(await screen.findByText(/Kein Transkript erkannt/)).toBeTruthy();
  });

  it("behält beim Stoppen noch nicht abgeschlossene Wörter", async () => {
    media();
    let sr: { onresult: ((e: unknown) => void) | null } | null = null;
    class SR {
      onresult: ((e: unknown) => void) | null = null;
      constructor() { sr = this; }
      start() {}
      stop() {}
    }
    vi.stubGlobal("SpeechRecognition", SR);
    const onSave = vi.fn(async () => {});
    render(<VoiceRecorder onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Aufnahme starten" }));
    const stop = await screen.findByRole("button", { name: "Aufnahme stoppen" });
    act(() => sr!.onresult!({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: "WC ersetzen" } }] }));
    fireEvent.click(stop);
    act(() => sr!.onresult!({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "WC ersetzen" } }] }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.any(Blob), "WC ersetzen", 0));
  });
});
