-- Panel revision 2026-12-04, part 2: employment status is Regular or Probationary only.
--
-- Run AFTER the owner has decided each Contractual employee (20261204010000 maps
-- Provisional -> Probationary; Contractual is decided by the owner and recorded as a
-- dated classification change). Stops, changing nothing, while anyone is still
-- Provisional or Contractual. Old values stay in employee_classification_changes (the
-- history); only new values are limited. Safe to run more than once.

DO $$
DECLARE
  v_left TEXT;
BEGIN
  SELECT string_agg(full_name || ' (' || employment_status || ')', ', ') INTO v_left
  FROM public.profiles WHERE employment_status IN ('Provisional', 'Contractual');
  IF v_left IS NOT NULL THEN
    RAISE EXCEPTION 'Decide these first (status Regular or Probationary): %', v_left;
  END IF;
END $$;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_employment_status_valid;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_employment_status_valid
  CHECK (employment_status IS NULL OR employment_status IN ('Regular', 'Probationary'));

-- New history rows: Regular or Probationary only; rows already written keep their values.
ALTER TABLE public.employee_classification_changes DROP CONSTRAINT IF EXISTS employee_classification_changes_status_new_values;
ALTER TABLE public.employee_classification_changes ADD CONSTRAINT employee_classification_changes_status_new_values
  CHECK (field <> 'employment_status' OR new_value IN ('Regular', 'Probationary') OR created_at < TIMESTAMPTZ '2026-12-04 00:00:00+08') NOT VALID;
