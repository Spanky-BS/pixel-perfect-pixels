import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fingerprint, type HintSnapshot } from "@/lib/job-hints";

const run = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => run }));
vi.mock("@/lib/review.functions", () => ({ reviewJob: {} }));

import { JobHints } from "./JobHints";

const regie: HintSnapshot = { stage: "regie", hasCustomer: true, labour: [{ description: "Siphon ersetzt", hours: 1, rate: 130 }], material: [] };
const key = "ht-pruefhilfe:job-1:regie";

beforeEach(() => {
  window.localStorage.clear();
  run.mockReset();
  run.mockResolvedValue({ hints: [{ id: "ai:0:x", kind: "frage", text: "Wurde der Siphon als Material erfasst?", source: "angaben" }], comparedJobs: [], error: null });
});
afterEach(cleanup);

describe("Prüfhilfe-Karte", () => {
  it("prüft beim ersten Öffnen einmal mit der KI", async () => {
    const view = render(<JobHints jobId="job-1" stage="regie" snapshot={null} />);
    view.rerender(<JobHints jobId="job-1" stage="regie" snapshot={regie} />);
    expect(await screen.findByText("Wurde der Siphon als Material erfasst?")).toBeTruthy();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ data: { jobId: "job-1", stage: "regie" } });
  });

  it("nutzt beim erneuten Öffnen das gespeicherte Ergebnis und lässt Ausgeblendetes ausgeblendet", async () => {
    window.localStorage.setItem(key, JSON.stringify({
      fp: fingerprint(regie), at: "2026-12-26T12:00:00Z", compared: [], dismissed: ["ai:0:a"],
      hints: [{ id: "ai:0:a", kind: "frage", text: "Ausgeblendete Frage", source: "angaben" }, { id: "ai:1:b", kind: "hinweis", text: "Gespeicherter Hinweis", source: "branche" }],
    }));
    const view = render(<JobHints jobId="job-1" stage="regie" snapshot={null} />);
    view.rerender(<JobHints jobId="job-1" stage="regie" snapshot={regie} />);
    expect(await screen.findByText("Gespeicherter Hinweis")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "Neu prüfen" })).toBeTruthy());
    expect(screen.queryByText("Ausgeblendete Frage")).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("prüft nach einer neuen Begehungs-Auswertung erneut", async () => {
    window.localStorage.setItem(key, JSON.stringify({ fp: "alt", at: "", compared: [], dismissed: [], hints: [] }));
    const view = render(<JobHints jobId="job-1" stage="regie" snapshot={regie} />);
    expect(run).not.toHaveBeenCalled();
    view.rerender(<JobHints jobId="job-1" stage="regie" snapshot={regie} runSignal={1} />);
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it("prüft bei unverändertem Stand nicht automatisch erneut, aber auf Knopfdruck", async () => {
    window.localStorage.setItem(key, JSON.stringify({ fp: fingerprint(regie), at: "", compared: [], dismissed: [], hints: [] }));
    const view = render(<JobHints jobId="job-1" stage="regie" snapshot={regie} />);
    view.rerender(<JobHints jobId="job-1" stage="regie" snapshot={regie} runSignal={1} />);
    const button = await screen.findByRole("button", { name: "Neu prüfen" });
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(run.mock.calls[0]?.[0]).toMatchObject({ data: { force: true } });
  });

  it("startet beim erneuten Öffnen während einer laufenden Prüfung keine zweite", async () => {
    let done: (v: unknown) => void = () => {};
    run.mockImplementation(() => new Promise((r) => { done = r; }));
    const first = render(<JobHints jobId="job-1" stage="regie" snapshot={regie} />);
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    first.unmount();
    render(<JobHints jobId="job-1" stage="regie" snapshot={regie} />);
    await screen.findByRole("button", { name: "KI prüft…" });
    done({ hints: [], comparedJobs: [], error: null });
    expect(await screen.findByText(/Nichts aufgefallen/)).toBeTruthy();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
