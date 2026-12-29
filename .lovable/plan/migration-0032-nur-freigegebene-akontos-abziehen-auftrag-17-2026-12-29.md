# Migration 0032 – nur freigegebene Akontos abziehen (Auftrag 17)

## Ergebnis der Vorprüfung (nur gelesen, nichts verändert)

- **GitHub-Stand:** PR #15 (`72538b0`) ist synchronisiert. `0032_deduct_released_akontos.sql` liegt vor und ist im Journal unter Nr. 32 eingetragen.
- **Migrationshistorie:** 31 Journal-Einträge angewendet. `0032` ist **ausstehend** (als einzige). `0012_estimate_rates` bleibt unverändert «übersprungen» (alle Objekte vorhanden). Die unregistrierte Originaldatei `0028_protect_customer_invoices.sql` wird nicht ausgeführt.
- **Inhalt von 0032:** ersetzt ausschliesslich die zwei Funktionen `create_customer_invoice` und `release_customer_invoice`. Keine Tabellen-, Daten- oder Rechteänderung.
- **Historische Fälle:** keine. Es gibt 6 Schlussrechnungen (RE-2026-001 bis -006), alle mit Akontoabzug 0, und keine einzige Akontorechnung. Es wurde also nie ein nicht freigegebenes Akonto abgezogen.
- **Prüfsummen:** Zeilenzahlen und Prüfsummen aller 32 Tabellen sind festgehalten (u. a. 6 Kundenrechnungen, 22 Aufträge, 5 Offerten, Zähler RE/2026 = 6).
- **Rechte heute:** beide Funktionen mit Aufrufer-Rechten, für angemeldete Benutzer und Serverprozesse ausführbar, ohne Anmeldung nicht.

## Benötigte Freigabe

Der Migrationslauf führt eine wartende Migration nur zusammen mit einer neu eingereichten aus. Dafür ist eine zusätzliche **Migration 0033 mit ausschliesslich `SELECT 1;`** nötig. Mit der Freigabe dieses Plans gilt auch 0033 als freigegeben.

## Vorgehen nach Freigabe

1. Unmittelbar vor dem Lauf nochmals prüfen: nur 0032 wartet, 0012 bleibt übersprungen, Prüfsumme der Datei 0032 unverändert (`69d34083…`). Weicht etwas ab, stoppen und melden.
2. Zeilenzahlen und Prüfsummen aller Tabellen erneut festhalten.
3. Migration 0033 (`SELECT 1;`) einreichen; 0032 läuft dabei unverändert mit.
4. Kontrollen nach dem Lauf:
   - Historie: 0032 und 0033 angewendet, nichts wartend, 0012 unverändert.
   - Beide Funktionen entsprechen 0032; Aufrufer-Rechte und Ausführungsrechte unverändert (angemeldet ja, anonym nein).
   - Die übrigen Rechnungsfunktionen und Trigger (Storno, PDF-Abschluss, Änderungs- und Löschschutz, Nummernvergabe) sind bitgleich zum Stand vorher.
   - Alle Tabellen mit identischen Zeilenzahlen und Prüfsummen.
5. Funktionstest mit fiktiven Daten in einem absichtlich abbrechenden Block, der alles zurückrollt:
   - Akontoentwurf wird bei der Schlussrechnung nicht abgezogen; ein Abzug des Entwurfs wird abgelehnt.
   - Freigegebenes Akonto wird abgezogen, sowohl offen als auch bezahlt.
   - Storniertes Akonto wird nicht abgezogen.
   - Freigabe der Schlussrechnung wird blockiert, solange ein Akontoentwurf besteht.
   - Nach Löschen des Entwurfs funktioniert die Freigabe; nach Freigabe des Entwurfs erst nach Neuberechnung mit dem neuen Abzug.
   - Bestehender Schutz: freigegebene Rechnung nicht änderbar und nicht löschbar, PDF-Verweis nicht überschreibbar, Storno und Doppelstorno-Sperre, Akonto-Sperre nach freigegebener Schlussrechnung, Auftrag mit freigegebener Rechnung nicht löschbar, Wiederholung derselben Vorgangs-ID ohne zweite Rechnung.
   - Danach kontrollieren: keine Testaufträge, -rechnungen oder -PDFs, Nummernzähler unverändert.
6. Typprüfung und Build kontrollieren, vorhandene Rechnungstests der App ausführen.
7. Stand auf dem aktuellen Arbeitszweig sichern; `main` bleibt unberührt.
8. Kurzer Abschlussbericht: Ergebnisse, ausstehende Migrationen, verbleibende Risiken.

## Abgrenzung

- Keine Änderungen an Oberfläche, Geschäftslogik oder bestehenden Geschäftsdaten.
- Keine frühere Migration wird erneut ausgeführt oder umgeschrieben; 0012 bleibt wie es ist.
- Keine echten Rechnungen werden versendet.

## Technische Details

- Auslöser: `lov_database--migration` mit Name `apply_deduct_released_akontos`, Inhalt `SELECT 1;`.
- 0032 ändert in `create_customer_invoice` die Akontosumme auf `released_at IS NOT NULL` und ergänzt in `release_customer_invoice` die Sperre «Es gibt noch nicht freigegebene Akontorechnungen» sowie dieselbe Summenbedingung. `CREATE OR REPLACE` behält die bestehenden Ausführungsrechte.
- Der Datenbanktest im Projekt braucht eine eigene Testdatenbank und läuft hier nicht; er wird durch den zurückgerollten Funktionstest ersetzt.
- Hinweis: Der Arbeitszweig heisst hier `edit/ast-46OHPUIM` und enthält den Merge von PR #15.
