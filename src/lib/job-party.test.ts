import { describe, expect, it } from "vitest";
import {
  customerAddressText,
  customerMasterBlockReason,
  customerMatches,
  invoiceRecipientAddress,
  nextSiteOnCustomerChange,
  partyChangeBlockReason,
  siteForSave,
  siteFromCustomer,
  siteIsAutomatic,
  visibleCustomers,
} from "./job-party";

const customerA = { id: "a", company_name: "Verwaltung A", first_name: "", last_name: "", street: "Hauptstrasse 1", zip: "4051", city: "Basel", phone: "061", email: "a@example.ch" };
const customerB = { id: "b", company_name: "Verwaltung B", first_name: "Ada", last_name: "Meier", street: "Marktplatz 2", zip: "8001", city: "Zürich", phone: "044", email: null };

describe("Kunde und Einsatzort", () => {
  it("übernimmt beim Wechsel von Kunde A zu Kunde B die neue Kundenadresse, wenn der Einsatzort automatisch war", () => {
    const site = siteFromCustomer(customerA);
    expect(nextSiteOnCustomerChange({ site, previousCustomer: customerA, nextCustomer: customerB })).toEqual({
      site: siteFromCustomer(customerB),
      needsConfirm: false,
    });
  });

  it("behält einen manuell abweichenden Einsatzort und verlangt eine Bestätigung vor dem Ersetzen", () => {
    const manual = { street: "Werkhof 9", zip: "4132", city: "Muttenz" };
    expect(siteIsAutomatic(manual, customerA)).toBe(false);
    expect(nextSiteOnCustomerChange({ site: manual, previousCustomer: customerA, nextCustomer: customerB })).toEqual({
      site: manual,
      needsConfirm: true,
    });
    expect(nextSiteOnCustomerChange({ site: manual, previousCustomer: customerA, nextCustomer: customerB, replaceManual: true }).site).toEqual(siteFromCustomer(customerB));
  });

  it("füllt den Einsatzort aus der Kundenansicht, auch wenn die Auswahl schon gesetzt ist", () => {
    expect(siteForSave({ street: "", zip: "", city: "" }, customerA)).toEqual(siteFromCustomer(customerA));
  });

  it("speichert die Adresse eines neu erfassten Kunden als Einsatzort, wenn kein abweichender Ort erfasst ist", () => {
    const created = { street: "Neubau 4", zip: "4000", city: "Basel" };
    expect(siteForSave({ street: "", zip: "", city: "" }, created)).toEqual(created);
    expect(siteForSave({ street: "Andere 7", zip: "4000", city: "Basel" }, created)).toEqual({ street: "Andere 7", zip: "4000", city: "Basel" });
  });

  it("lässt einen Auftrag ohne Kunden zu und füllt den Einsatzort nicht", () => {
    expect(siteForSave({ street: "", zip: "", city: "" }, null)).toEqual({ street: "", zip: "", city: "" });
    expect(nextSiteOnCustomerChange({ site: { street: "", zip: "", city: "" }, previousCustomer: null, nextCustomer: customerA }).site).toEqual(siteFromCustomer(customerA));
  });

  it("hält zwei Einsatzorte derselben Immobilienverwaltung getrennt", () => {
    const first = siteForSave({ street: "Liegenschaft 1", zip: "4051", city: "Basel" }, customerA);
    const second = siteForSave({ street: "Liegenschaft 2", zip: "4052", city: "Basel" }, customerA);
    expect(first.street).toBe("Liegenschaft 1");
    expect(second.street).toBe("Liegenschaft 2");
    expect(customerA.street).toBe("Hauptstrasse 1");
  });

  it("findet Kunden über Name, Ort und Adresse", () => {
    expect(customerMatches(customerB, "zürich")).toBe(true);
    expect(customerMatches(customerB, "marktplatz")).toBe(true);
    expect(customerMatches(customerA, "meier")).toBe(false);
    expect(customerMatches(customerB, "meier")).toBe(true);
    expect(visibleCustomers([customerA, customerB], "meier", "a").map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("sperrt Kunde und Einsatzort bei ausgestellter Rechnung, versendeter Offerte und bestätigtem Rapport", () => {
    expect(partyChangeBlockReason({ jobType: "project", status: "Offerte", invoices: [{ status: "offen" }] })).toMatch(/Rechnung/);
    expect(partyChangeBlockReason({ jobType: "project", status: "Offerte", quotations: [{ status: "Versendet" }] })).toMatch(/Offerte/);
    expect(partyChangeBlockReason({ jobType: "project", status: "Ausführung" })).toMatch(/Offerte/);
    expect(partyChangeBlockReason({ jobType: "service", status: "Offen", reportNumber: "RR-2026-10-01" })).toMatch(/Rapport/);
    expect(partyChangeBlockReason({ jobType: "project", status: "Offerte", invoices: [{ status: "storniert" }] })).toBeNull();
    expect(partyChangeBlockReason({ jobType: "service", status: "Offen" })).toBeNull();
  });

  it("bildet die Rechnungsadresse aus dem zugeordneten Kunden", () => {
    expect(customerAddressText(customerB)).toBe("Verwaltung B\nAda Meier\nMarktplatz 2\n8001 Zürich");
    expect(invoiceRecipientAddress("Verwaltung B\nMarktplatz 2", customerA)).toBe("Verwaltung B\nMarktplatz 2");
    expect(invoiceRecipientAddress(null, customerB)).toBe(customerAddressText(customerB));
  });

  it("sperrt Kundenstammdaten, sobald ein zugehöriger Auftrag einen Beleg hat", () => {
    expect(customerMasterBlockReason([{ jobType: "service", status: "Offen" }])).toBeNull();
    expect(customerMasterBlockReason([{ jobType: "project", status: "Offerte", quotations: [{ status: "Versendet" }] }])).toMatch(/Beleg/);
  });
});
