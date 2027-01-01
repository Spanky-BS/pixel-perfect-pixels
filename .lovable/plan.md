# Migration 0038 – Dokumentenablage kontrolliert anwenden

## Ergebnis der Vorprüfung (nur gelesen, nichts verändert)

- PR #19 ist synchronisiert (Merge `88daadc`). Es gibt genau eine Datei `0038_document_originals.sql`; sie stammt aus PR #19. Von PR #18 liegt keine Migration vor.
- 0038 ist im Journal als Nr. 38 eingetragen und die einzige ausstehende Migration. In der Datenbank sind 40 Einträge angewendet, der letzte ist 0037. 0012 bleibt wie bisher «übersprungen».
- In der Datenbank fehlen noch: die neuen Felder für Offert- und Rapport-Originale, die Funktionen `complete_offer_pdf` und `issue_service_report_original`, die neuen Löschsperren und die beiden Ablagen `offer-pdfs` und `report-pdfs`.
- Vorhandene Ablagen: `job-media` (68 Dateien) und `invoice-pdfs` (3 Dateien), beide privat.
- 0038 ändert keine bestehenden Geschäftsdaten: neue Felder bleiben bei allen bestehenden Zeilen leer, historische Belege erhalten kein nachträgliches Original.

## Zwei Freigaben, die mit diesem Plan erteilt werden

1. Zusätzliche Migration 0039, die ausschliesslich `SELECT 1;` enthält. Sie ist nötig, weil der Migrationslauf wartende Migrationen nur zusammen mit einer neu eingereichten ausführt.
2. Die beiden privaten Ablagen `offer-pdfs` und `report-pdfs` vorab separat anlegen: privat, 15 MB, nur PDF – genau die Werte aus 0038. Grund: 0038 enthält eine Anweisung, die Ablagen anlegt, und solche Anweisungen sind im Migrationslauf nicht zugelassen. Sind die Ablagen schon vorhanden, setzt diese Anweisung nur noch dieselben Werte.

Offener Punkt: Ob der Migrationslauf die Ablage-Anweisung in der bereits registrierten 0038 trotzdem ablehnt, lässt sich erst beim Lauf feststellen. Wird sie abgelehnt, wird nichts angewendet; ich stoppe dann und frage nach, bevor 0038 in irgendeiner Form angepasst oder anders angewendet wird.

## Schritte

1. Unmittelbar vor dem Lauf erneut prüfen: Branch, saubere Arbeitskopie, Prüfsumme von 0038 und 0012, nur 0038 wartend.
2. Sichern: Zeilenzahlen und Prüfsummen aller Geschäftstabellen (bei `jobs` und `quotations` nur die bisherigen Spalten), Liste und Kennwerte aller vorhandenen Dateien in `job-media` und `invoice-pdfs`, dazu Stand der Funktionen, Auslöser, Zugriffsregeln und Rechte.
3. Ablagen `offer-pdfs` und `report-pdfs` separat anlegen.
4. 0039 (`SELECT 1;`) einreichen; 0038 läuft unverändert mit.
5. Kontrollen: neue Felder, Funktionen, Auslöser, Zugriffsregeln der beiden Ablagen (Lesen und Ablegen nur im eigenen Ordner, kein Ändern oder Löschen, ohne Anmeldung nichts), Migrationshistorie 42 Einträge, 0012 unverändert.
6. Funktionstest mit fiktiven Daten in einem absichtlich abbrechenden Block, alles wird zurückgerollt:
   - neues Offert-Original speichern und unverändert wieder abrufen, nachträgliches Überschreiben blockiert
   - neues Rapport-Original speichern; früheres Rapport-Original bleibt nach neuem Stand beim Auftrag
   - historische Offerten und Rapporte ohne Original bleiben ohne Original
   - abgeschlossener Auftrag und Auftrag mit gesichertem Original lassen sich nicht löschen
   - Fotos, Sprachnotizen und Unterlagen abgeschlossener Aufträge lassen sich nicht löschen
   - Lieferantenbeleg lässt sich nach Abschluss noch zuordnen
   - Rechnungs-, Offert-, PDF- und Zugriffsschutz wie bisher, inkl. Benutzertrennung
7. Vergleich nach dem Lauf: Prüfsummen aller Geschäftsdaten und Dateien identisch, keine Testdaten oder Testdateien vorhanden.
8. Datenbanktypen prüfen bzw. neu erzeugen, TypeScript und Build prüfen, vorhandene Tests ausführen.
9. Speichern auf `audit-fixes`; `main` bleibt unverändert.
10. Kompakter Abschlussbericht: Migrationsstand, Prüfergebnisse, verbleibende Risiken.

## Nicht Teil des Auftrags

Keine neuen Funktionen, keine Designänderungen, keine Änderung bestehender Geschäftsdaten, keine erneute Ausführung früherer Migrationen. Der früher gemeldete Befund zum Erledigt-Datum bei Regieaufträgen bleibt offen und wird hier nicht angefasst.

## Technische Details

- 0038: sha256 `6bd115d3…5aa157`, 486 Zeilen; `ADD COLUMN IF NOT EXISTS` auf `quotations` (`pdf_path`, `pdf_issued_at`) und `jobs` (`report_pdf_path`, `report_content_hash`, `report_issued_at`, `report_pdf_history`), vier Policies auf `storage.objects`, ersetzt `protect_offer_version`, `release_offer`, `assign_service_report_number`, neu `offer_pdf_ready`, `report_pdf_ready`, `job_is_closed`, `complete_offer_pdf`, `issue_service_report_original`, `protect_service_report_original`, `protect_job_archive`, `protect_closed_job_media` samt Triggern; `REVOKE`/`GRANT EXECUTE` wie bei den bisherigen Funktionen.
- Die Zeile `INSERT INTO storage.buckets … ON CONFLICT DO UPDATE` ist der Grund für Freigabe 2.
- Testdateien für die Ablagen werden nur innerhalb der zurückgerollten Transaktion als Zeilen in `storage.objects` nachgestellt; es werden keine echten Dateien hochgeladen.
