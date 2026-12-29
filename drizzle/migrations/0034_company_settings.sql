-- Firmendaten, Kontaktangaben und Kontoinhaber liegen in den Einstellungen.
-- Die Vorgaben übernehmen die bisher fest hinterlegten Angaben, damit bestehende
-- Einstellungen ohne Neueingabe weiter funktionieren. Monteurdaten bleiben getrennt.
ALTER TABLE public.settings
  ADD COLUMN IF NOT EXISTS company_street text DEFAULT 'Bruderholzstrasse 14',
  ADD COLUMN IF NOT EXISTS company_zip text DEFAULT '4153',
  ADD COLUMN IF NOT EXISTS company_city text DEFAULT 'Reinach BL',
  ADD COLUMN IF NOT EXISTS company_phone text DEFAULT '079 557 41 53',
  ADD COLUMN IF NOT EXISTS company_email text DEFAULT 'info@haustechnik-nws.ch',
  ADD COLUMN IF NOT EXISTS company_website text DEFAULT 'www.haustechnik-nws.ch',
  ADD COLUMN IF NOT EXISTS account_holder text DEFAULT 'Haustechnik-NWS Simonato';
