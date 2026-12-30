export type WorkflowAction = { label: string; hint: string; next?: string; target?: string };

/** Navigation never implies a customer decision or a saved invoice. */
export function projectGuidance(step: string, offerConfirmed: boolean, invoiceCreated: boolean): WorkflowAction {
  switch (step) {
    case "Begehung": return { label: "Weiter zu Grobkosten", hint: "Aufnahmen auswerten und Kosten prüfen.", next: "Grobkosten" };
    case "Grobkosten": return { label: "Weiter zur Offerte", hint: "Grobkosten sind optional. Es wird nichts automatisch bestätigt.", next: "Offerte" };
    case "Offerte": return offerConfirmed
      ? { label: "Weiter zur Ausführung", hint: "Die Offerte ist bestätigt und bildet die Grundlage der Abrechnung.", next: "Ausführung" }
      : { label: "Offerte prüfen & bestätigen", hint: "PDF prüfen / senden. Nur nach Kundenzusage bestätigen.", target: "offer-decision" };
    case "Ausführung": return { label: "Weiter zur Abrechnung", hint: "Interne Arbeitszeiten und vereinbarte Zusätze erfasst?", next: "Rechnung" };
    case "Rechnung": return invoiceCreated
      ? { label: "Versendet – Projekt abschliessen", hint: "Schlussrechnung prüfen und den Versand bestätigen. Erst dann wird das Projekt abgeschlossen.", target: "project-complete" }
      : { label: "Zur Schlussrechnung", hint: "Offerte, vereinbarte Zusätze und Konditionen prüfen, dann Rechnung erstellen.", target: "project-invoice" };
    default: return { label: "Zur Abrechnung", hint: "Schlussrechnung prüfen und den Versand bestätigen.", target: "project-complete" };
  }
}

export function serviceGuidance(section: string, invoiceCreated: boolean): WorkflowAction {
  switch (section) {
    case "auftrag": return { label: "Weiter zu Vor Ort", hint: "Kunde, Adresse und Auftrag geprüft?", next: "erfassung" };
    case "erfassung": return { label: "Weiter zur Abrechnung", hint: "Arbeit und Material erfasst? Rapport und optionale Unterschrift geprüft?", next: "abrechnung" };
    case "abrechnung": return invoiceCreated
      ? { label: "Versendet – Auftrag abschliessen", hint: "Rechnung prüfen und den Versand bestätigen. Erst dann wird der Auftrag abgeschlossen.", target: "service-billing" }
      : { label: "Zur QR-Rechnung", hint: "Beträge prüfen. Die Rechnung wird nicht automatisch erstellt.", target: "service-invoice" };
    default: return { label: "Weiter zu Vor Ort", hint: "Arbeit, Material und Rapport erfassen.", next: "erfassung" };
  }
}