import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceTimeReview } from "./VoiceTimeReview";

afterEach(() => cleanup());

describe("VoiceTimeReview", () => {
  it("zeigt fehlende Stunden und speichert erst nach manueller Ergänzung", async () => {
    const onConfirm = vi.fn(async (_rows: Array<{ hours: number; activity: string }>) => {});
    render(<VoiceTimeReview transcript="Bad demontiert" technician="Timo" onCancel={() => {}} onConfirm={onConfirm} />);

    expect(screen.getAllByText(/Keine Zeitangabe erkannt/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Arbeitszeit speichern" }));
    expect(await screen.findByText(/Stunden fehlen oder sind ungültig/)).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText("Stunden ergänzen"), { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Arbeitszeit speichern" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0]?.[0]).toEqual([{ hours: 1.5, activity: "Bad demontiert" }]);
  });

  it("zeigt mehrere Segmente zur Kontrolle und speichert sie unverändert", async () => {
    const onConfirm = vi.fn(async (_rows: Array<{ hours: number; activity: string }>) => {});
    render(
      <VoiceTimeReview
        transcript="Demontage drei Stunden, Warmwasserleitung zweieinhalb Stunden"
        technician="Timo"
        showDate={false}
        onCancel={() => {}}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByDisplayValue("Demontage")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Warmwasserleitung")).toBeInTheDocument();
    expect(screen.getByDisplayValue("3")).toBeInTheDocument();
    expect(screen.getByDisplayValue("2.5")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Arbeitszeit speichern" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0]?.[0]).toEqual([
      { hours: 3, activity: "Demontage" },
      { hours: 2.5, activity: "Warmwasserleitung" },
    ]);
  });
});
