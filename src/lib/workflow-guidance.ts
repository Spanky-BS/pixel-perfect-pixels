export type WorkflowAction = { label: string; hint: string; next?: string; target?: string };

/** Navigation never implies a customer decision or a saved invoice. */
export function projectGuidance(step: string, offerConfirmed: boolean, invoiceCreated: boolean): WorkflowAction {
  switch (step) {
    case "Begehung": return { label: "Weiter zu Grobkosten", hint: "Aufnahmen auswerten und Kosten prüfen.", next: "Grobkosten" };
    case "Grobkosten": return { label: "Kundenentscheid prüfen", hint: "Erst nach Kundenzusage die Offerte erstellen.", target: "estimate-decision" };
    case "Offerte": return offerConfirmed
      ? { label: "Weiter zur Ausführung", hint: "Die Offerte ist bestätigt.", next: "Ausführung" }
      : { label: "Offerte prüfen & bestätigen", hint: "PDF prüfen / senden. Nur nach Kundenzusage bestätigen.", target: "offer-decision" };
    case "Ausführung": return { label: "Weiter zur Abrechnung", hint: "Arbeitszeiten und verrechenbare Zusätze erfasst?", next: "Rechnung" };
    case "Rechnung": return invoiceCreated
      ? { label: "Weiter zum Abschluss", hint: "Rechnungs-PDF prüfen und senden, dann abschliessen.", next: "Abgeschlossen" }
      : { label: "Zur Schlussrechnung", hint: "Beträge und Konditionen prüfen, dann Rechnung erstellen.", target: "project-invoice" };
    default: return { label: "Abschluss prüfen", hint: "Das Projekt wird erst mit deiner Bestätigung abgeschlossen.", target: "project-complete" };
  }
}

export function serviceGuidance(section: string, invoiceCreated: boolean): WorkflowAction {
  switch (section) {
    case "auftrag": return { label: "Weiter zur Erfassung", hint: "Kunde, Adresse und Auftrag geprüft?", next: "erfassung" };
    case "erfassung": return { label: "Weiter zur Abrechnung", hint: "Arbeit, Material und Zusatzkosten erfasst?", next: "abrechnung" };
    case "abrechnung": return invoiceCreated
      ? { label: "Weiter zum Abschluss", hint: "Rechnungs-PDF prüfen und senden, dann Rapport abschliessen.", next: "abschluss" }
      : { label: "Zur QR-Rechnung", hint: "Beträge prüfen. Die Rechnung wird nicht automatisch erstellt.", target: "service-invoice" };
    default: return { label: "Rapport & Abschluss prüfen", hint: "Rapport, optionale Unterschrift und Abschluss prüfen.", target: "service-complete" };
  }
}