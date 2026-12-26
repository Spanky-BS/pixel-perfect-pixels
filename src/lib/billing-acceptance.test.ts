import { describe, expect, it } from "vitest";
import { invoiceLinesFromActuals, invoiceTotals, sumLines } from "./customer-invoice";
import { classifyHourlyRate } from "./money";
import { computeQuote } from "./project-quote";
import { serviceBill, serviceInvoiceLines } from "./service-billing";
import type { Labour } from "./app";

describe("Abnahme Betragsrechnung und Kulanz", () => {
  it("A: 2 Stunden zu CHF 0 bleiben CHF 0 trotz Standardansatz 120", () => {
    const quote = computeQuote([{ hours: 2, hourly_rate: 0, source: "manual" } as Labour], [], 8.1, 0);
    expect(quote.labourTotal).toBe(0);
    expect(quote.subtotal).toBe(0);

    const invoice = invoiceLinesFromActuals({
      labour: [{ id: "k", description: "Kulanz", hourly_rate: 0, hours: 2, source: "manual" }],
      times: [],
      materials: [],
      defaultRate: 120,
      markup: 0,
    });
    expect(invoice.lines).toEqual([
      { kind: "arbeit", rubric: expect.any(String), description: "Kulanz", qty: 2, unit: "h", price: 0, amount: 0 },
    ]);
    expect(invoice.hours).toBe(2);
    expect(invoiceTotals(sumLines(invoice.lines), 8.1).net).toBe(0);

    const report = serviceBill([{ description: "Kulanz", hours: 2, hourly_rate: 0 }], [], [], 8.1);
    expect(report.workHours).toBe(2);
    expect(report.workCHF).toBe(0);
    expect(serviceInvoiceLines([{ description: "Kulanz", hours: 2, hourly_rate: 0 }], [], [])[0]?.amount).toBe(0);
  });

  it("B: 2 Stunden zum erfassten Ansatz ergeben den Nettobetrag", () => {
    for (const [rate, net] of [[120, 240], [130, 260], [145.5, 291]] as const) {
      const quote = computeQuote([{ hours: 2, hourly_rate: rate, source: "manual" } as Labour], [], 8.1, 0);
      expect(quote.labourTotal).toBe(net);
      const invoice = invoiceLinesFromActuals({
        labour: [{ id: "a", description: "Montage", hourly_rate: rate, hours: 2, source: "manual" }],
        times: [],
        materials: [],
        defaultRate: 130,
        markup: 0,
      });
      expect(sumLines(invoice.lines)).toBe(net);
      expect(serviceBill([{ description: "Montage", hours: 2, hourly_rate: rate }], [], []).workCHF).toBe(net);
    }
  });

  it("C: leere, fehlende und ungültige Ansätze werden erkannt", () => {
    const missing = invoiceLinesFromActuals({
      labour: [{ id: "m", description: "Ohne Ansatz", hourly_rate: null, hours: 2, source: "manual" }],
      times: [],
      materials: [],
      defaultRate: 120,
      markup: 0,
    });
    expect(missing.lines).toEqual([]);
    expect(missing.unresolvedRates).toBe(1);
    expect(missing.hours).toBe(2);

    const invalid = computeQuote([{ hours: 2, hourly_rate: -10, source: "manual" } as Labour], [], 8.1, 0);
    expect(invalid.labourTotal).toBe(0);
    expect(invalid.unresolvedRates).toBe(1);
    expect(invalid.incomplete).toBe(true);

    const empty = invoiceLinesFromActuals({
      labour: [{ id: "e", description: "Leer", hourly_rate: "", hours: 2, source: "manual" }],
      times: [],
      materials: [],
      defaultRate: 130,
      markup: 0,
    });
    expect(empty.unresolvedRates).toBe(1);
    expect(empty.lines).toEqual([]);
    expect(classifyHourlyRate("").status).toBe("missing");
    expect(classifyHourlyRate(-1).status).toBe("invalid");
  });

  it("Kulanz bleibt 0, auch wenn der Einstellungsansatz 130 oder individuell geändert ist", () => {
    for (const defaultRate of [130, 145]) {
      const invoice = invoiceLinesFromActuals({
        labour: [{ id: "k", description: "Kulanz", hourly_rate: 0, hours: 2, source: "manual" }],
        times: [],
        materials: [],
        defaultRate,
        markup: 0,
      });
      expect(invoice.lines[0]?.price).toBe(0);
      expect(invoice.lines[0]?.amount).toBe(0);
      expect(invoice.hours).toBe(2);
    }
  });

  it("D: drei Positionen à 0.25 h zu CHF 100.13 ergeben die festgelegten Totale", () => {
    const labour = [1, 2, 3].map((n) => ({
      id: `p${n}`,
      description: `Position ${n}`,
      hourly_rate: 100.13,
      hours: 0.25,
      source: "manual",
    }));
    const invoice = invoiceLinesFromActuals({
      labour,
      times: [],
      materials: [],
      defaultRate: 120,
      markup: 0,
    });
    expect(invoice.lines.map((l) => l.amount)).toEqual([25.03, 25.03, 25.03]);
    const totals = invoiceTotals(sumLines(invoice.lines), 8.1);
    expect(totals.net).toBe(75.09);
    expect(totals.vat).toBe(6.08);
    expect(totals.gross).toBe(81.17);
    expect(totals.roundingDiff).toBe(-0.02);
    expect(totals.total).toBe(81.15);

    const quote = computeQuote(labour as unknown as Labour[], [], 8.1, 0);
    expect(quote.subtotal).toBe(75.09);
    expect(quote.vat).toBe(6.08);
    expect(quote.gross).toBe(81.17);
    expect(quote.roundingDiff).toBe(-0.02);
    expect(quote.total).toBe(81.15);

    const lines = serviceInvoiceLines(
      labour.map((l) => ({ description: l.description, hours: l.hours, hourly_rate: l.hourly_rate })),
      [],
      [],
    );
    const service = invoiceTotals(sumLines(lines), 8.1);
    expect(service.net).toBe(75.09);
    expect(service.total).toBe(81.15);
    expect(serviceBill(labour.map((l) => ({ description: l.description, hours: l.hours, hourly_rate: l.hourly_rate })), [], [], 8.1).total).toBe(81.15);
  });

  it("E: Rabatt nur auf Offerte, Zusatz ohne Rabatt, halbe Rappen, Null und negative Korrektur", () => {
    const invoice = invoiceLinesFromActuals({
      labour: [
        { id: "a", description: "Montage", hourly_rate: 100, hours: 1, source: "manual" },
        { id: "x", description: "Zusatz", hourly_rate: 50, hours: 0, source: "execution" },
        { id: "z", description: "Kulanz", hourly_rate: 0, hours: 1, source: "manual" },
      ],
      times: [{ labour_item_id: "x", hours: 1 }],
      materials: [],
      defaultRate: 120,
      markup: 0,
      discountPercent: 10,
    });
    expect(invoice.offerGross).toBe(100);
    expect(invoice.discount).toBe(10);
    expect(invoice.extraNet).toBe(50);
    expect(sumLines(invoice.lines)).toBe(140);

    expect(invoiceTotals(-20, 8.1).net).toBe(-20);
    expect(invoiceTotals(0, 8.1).total).toBe(0);
    expect(invoiceTotals(10.005, 0).net).toBe(10.01);
  });

  it("lässt bewusst gespeicherte Zusatzarbeit zu CHF 0 als Kulanz und ersetzt sie nicht", () => {
    const invoice = invoiceLinesFromActuals({
      labour: [{ id: "x", description: "Alte Zusatzarbeit", hourly_rate: 0, hours: 0, source: "execution" }],
      times: [{ labour_item_id: "x", hours: 2 }],
      materials: [],
      defaultRate: 130,
      markup: 0,
    });
    expect(invoice.lines).toEqual([
      { kind: "arbeit", rubric: expect.any(String), description: "Alte Zusatzarbeit", qty: 2, unit: "h", price: 0, amount: 0, extra: true },
    ]);
    expect(invoice.unresolvedRates).toBe(0);
    expect(invoice.extraNet).toBe(0);
  });

  it("verrechnet negative Stunden und Mengen in Offerte, Rapport und Rechnung nicht still", () => {
    const quote = computeQuote(
      [{ hours: -2, hourly_rate: 130, source: "manual" } as Labour],
      [{ quantity: -1, products: { sales_price: 40, purchase_price: null, markup: null } } as never],
      8.1,
      0,
    );
    expect(quote.labourTotal).toBe(0);
    expect(quote.materialTotal).toBe(0);
    expect(quote.invalidQuantities).toBe(2);
    expect(quote.incomplete).toBe(true);

    const invoice = invoiceLinesFromActuals({
      labour: [{ id: "n", description: "Korrektur", hourly_rate: 130, hours: -2, source: "manual" }],
      times: [],
      materials: [{ description: "Rohr", unit: "m", quantity: -3, products: { sales_price: 10, purchase_price: null, markup: null } as never }],
      defaultRate: 130,
      markup: 0,
    });
    expect(invoice.lines).toEqual([]);
    expect(invoice.invalidQuantities).toBe(2);

    const report = serviceBill([{ description: "Service", hours: -1, hourly_rate: 130 }], [{ quantity: -2, sales_price: 20 }], [{ kind: "Entsorgung", quantity: -1, price: 10 }], 8.1);
    expect(report.workCHF).toBe(0);
    expect(report.materialCHF).toBe(0);
    expect(report.extrasCHF).toBe(0);
    expect(report.invalidQuantities).toBe(3);
    expect(serviceInvoiceLines([{ description: "Service", hours: -1, hourly_rate: 130 }], [{ quantity: -2, sales_price: 20 }], [{ kind: "Entsorgung", quantity: -1, price: 10 }])).toEqual([]);
  });

  it("verrechnet negative Preise in Offerte, Rapport und Rechnung nicht still", () => {
    const quote = computeQuote(
      [{ hours: 1, hourly_rate: 130, source: "manual" } as Labour],
      [{ quantity: 1, products: { sales_price: -40, purchase_price: null, markup: null } } as never],
      8.1,
      0,
    );
    expect(quote.materialTotal).toBe(0);
    expect(quote.invalidQuantities).toBe(1);

    const invoice = invoiceLinesFromActuals({
      labour: [],
      times: [],
      materials: [{ description: "Rohr", unit: "m", quantity: 1, products: { sales_price: -10, purchase_price: null, markup: null } as never }],
      defaultRate: 130,
      markup: 0,
    });
    expect(invoice.lines).toEqual([]);
    expect(invoice.invalidQuantities).toBe(1);

    const report = serviceBill([], [{ quantity: 1, sales_price: -20 }], [{ kind: "Entsorgung", quantity: 1, price: -10 }], 8.1);
    expect(report.materialCHF).toBe(0);
    expect(report.extrasCHF).toBe(0);
    expect(report.invalidQuantities).toBe(2);
    expect(serviceInvoiceLines([], [{ quantity: 1, sales_price: -20 }], [{ kind: "Entsorgung", quantity: 1, price: -10 }])).toEqual([]);
  });
});
