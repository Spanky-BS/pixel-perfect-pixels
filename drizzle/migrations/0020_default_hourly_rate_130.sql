-- Fachlicher Standardansatz für neu angelegte Einstellungen und Positionsdefaults.
-- Bestehende gespeicherte Ansätze und bereits erfasste Positionen werden nicht überschrieben.
ALTER TABLE public.settings
  ALTER COLUMN default_hourly_rate SET DEFAULT 130;

ALTER TABLE public.settings
  ALTER COLUMN service_hourly_rate SET DEFAULT 130;

ALTER TABLE public.settings
  ALTER COLUMN travel_rate SET DEFAULT 130;

ALTER TABLE public.labour_items
  ALTER COLUMN hourly_rate SET DEFAULT 130;

ALTER TABLE public.service_labour_entries
  ALTER COLUMN hourly_rate SET DEFAULT 130;
