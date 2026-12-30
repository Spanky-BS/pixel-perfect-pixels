# Auftrag 19 – Migration 0036 (Versandstatus und Auftragsabschluss) anwenden

## Ausgangslage (soeben geprüft)

- PR #17 ist synchronisiert (Merge `1deb2f3`), die Datei `0036_send_status_and_close.sql` ist unverändert vorhanden und im Journal als Nr. 36 eingetragen.
- In der Datenbank sind 38 Einträge angewendet; 0036 ist die einzige ausstehende Migration.
- Die vier neuen Funktionen (Offerte als versendet markieren, Rechnung als versendet markieren, Auftrag mit versendeter Rechnung abschliessen, Auftrag nach Korrektur wieder öffnen) fehlen noch.
- Der Sonderfall 0012 hat weiterhin keinen Historieneintrag und bleibt unberührt.
- Deine Freigabe für die leere Migration 0037 liegt vor.

## Vorgehen

1. **Sicherung vor dem Lauf**
   - Zeilenzahlen und Prüfsummen aller Geschäftstabellen festhalten.
   - Stand der bestehenden Funktionen, Trigger, Zugriffsregeln und Rechte festhalten.
   - Versandstatus aller Offerten und Rechnungen sowie Status und Abschlussdatum aller Aufträge gesondert festhalten.
   - Direkt vor dem Lauf nochmals bestätigen: nur 0036 wartet, Datei unverändert.

2. **Migration**
   - Migration 0037 mit ausschliesslich `SELECT 1;` einreichen; dadurch läuft 0036 unverändert mit.
   - Keine frühere Migration wird erneut ausgeführt, 0012 bleibt wie es ist.
   - Sollte der Lauf etwas anderes als 0036 und 0037 ausführen wollen oder fehlschlagen: stoppen und melden.

3. **Kontrolle nach dem Lauf**
   - Historie: 40 Einträge, nichts ausstehend.
   - Vier neue Funktionen vorhanden, nur für angemeldete Benutzer, mit Rechten des Aufrufers.
   - Von 0036 angepasste bestehende Funktionen: Rechte unverändert; alle übrigen Funktionen, Trigger und Zugriffsregeln identisch.
   - Prüfsummen aller Geschäftstabellen vergleichen; historische Offerten, Rechnungen, Versandstatus und abgeschlossene Aufträge müssen unverändert sein. Jede Abweichung wird einzeln ausgewiesen.

4. **Funktionstest mit fiktiven Daten (vollständig zurückgerollt)**
   - Offertversion einzeln als versendet markieren; Rücknahme betrifft nur diese Version.
   - Akontorechnung als versendet markieren, Auftrag bleibt offen.
   - Erstellung und Freigabe der Schlussrechnung schliessen den Auftrag noch nicht ab.
   - Versandbestätigung und Abschluss gemeinsam, für Projekt und Regie.
   - Rücknahme der Versandmarkierung öffnet den Auftrag wieder.
   - Storno der Schlussrechnung öffnet den abgeschlossenen Auftrag für die Ersatzrechnung.
   - Entwurf und stornierte Schlussrechnung können keinen Auftrag abschliessen.
   - Bezahlt/offen bleibt unabhängig von Versand und Auftragsstatus.
   - Bestehender Schutz: Offertversionen, Rechnungsinhalt, Nummern, Original-PDF, Akontoabzug, Storno/Doppelstorno, Löschsperre, Benutzertrennung, kein Zugriff ohne Anmeldung.
   - Danach prüfen, dass keine Testdaten und keine veränderten Zähler zurückbleiben.

5. **Abschluss**
   - Datenbanktypen aktualisieren, Typprüfung und Build prüfen, vorhandene Tests zu Versand und Abschluss ausführen.
   - Nur 0037, Journal, Snapshot und Typen auf `audit-fixes` festhalten; `main` bleibt unverändert.
   - Kompakter Abschlussbericht: Migrationsstand, Prüfergebnisse, verbleibende Risiken.

## Nicht Teil dieses Auftrags

- Keine Änderungen an Oberfläche, Design oder Geschäftslogik.
- Keine echten E-Mails, Zahlungen oder Rechnungen.
- Keine Korrektur bestehender Geschäftsdaten.

## Technische Details

- Auslöser: `lov_database--migration` mit Name `apply_send_status_and_close`, Inhalt `SELECT 1;`.
- 0036: sha256 `0511c68f…a7232f7`, Journal-Zeit `1798642800000`, neuer als der jüngste Historieneintrag `1798631331777`, läuft daher mit.
- Neue Funktionen: `set_offer_sent`, `set_invoice_sent`, `close_job_with_sent_invoice`, `reopen_job_after_send_correction`; angepasst werden laut Datei `release_offer`, `create_customer_invoice`, `cancel_customer_invoice` (Rechte `authenticated, service_role`).
- Funktionstest in einem absichtlich abbrechenden `DO`-Block mit gesetzter Benutzerkennung, sodass alles zurückgerollt wird.
- Die beiden SQL-Testdateien (`send-close-sql.test.ts`, `invoice-create-sql.test.ts`) benötigen eine eigene Testdatenbank und werden nicht gegen die echte Datenbank ausgeführt.
