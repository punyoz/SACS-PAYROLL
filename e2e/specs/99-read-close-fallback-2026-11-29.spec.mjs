// Speed S1 (2026-11-29): attendance reads skip the Absent check only for days the nightly job
// closed successfully (attendance_day_closes). If the nightly job missed a day, the read still
// closes it and the absences are recorded. Runs in one transaction that is rolled back: no data
// is left behind. LOCAL stack only.
//   E2E_REUSE_SERVER=1 E2E_RESET=0 npx playwright test e2e/specs/99-read-close-fallback-2026-11-29.spec.mjs --project=desktop
import { test, expect } from "../support/test.mjs";
import { psql } from "../support/db.mjs";

test("nightly job missed a day: the attendance read still closes it and records the absences", () => {
  const out = psql(`
BEGIN;
-- Triggers off for this rolled-back transaction only (the hard-delete guard on attendance_logs);
-- the functions under test are plain SQL and do not depend on them.
SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  d DATE;
  n INTEGER;
  r JSONB;
  today DATE := (NOW() AT TIME ZONE 'Asia/Manila')::DATE;
BEGIN
  -- A past working day that has Absent records.
  SELECT log_date INTO d FROM public.attendance_logs
   WHERE status = 'Absent' AND time_in IS NULL AND log_date < today AND archived_duplicate = FALSE
   ORDER BY log_date DESC LIMIT 1;
  ASSERT d IS NOT NULL, 'no past Absent day in the local data to test with';

  -- 1. The nightly job missed day d: its Absent rows are gone and d is not recorded as closed.
  DELETE FROM public.attendance_day_closes WHERE day = d;
  DELETE FROM public.attendance_logs WHERE log_date = d AND status = 'Absent' AND time_in IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n > 0, 'nothing to remove';
  r := public.attendance_close_days_for_read(d, d);
  ASSERT (r->>'absent_inserted')::INT = n, format('missed day: expected %s Absent rows back, got %s', n, r);
  ASSERT (SELECT count(*) FROM public.attendance_logs WHERE log_date = d AND status = 'Absent' AND time_in IS NULL) = n, 'missed day: Absent rows not recorded';

  -- 2. The nightly job closed day d successfully: the read skips it (that is the saving).
  DELETE FROM public.attendance_logs WHERE log_date = d AND status = 'Absent' AND time_in IS NULL;
  INSERT INTO public.attendance_day_closes (day) VALUES (d);
  r := public.attendance_close_days_for_read(d, d);
  ASSERT (r->>'absent_inserted')::INT = 0 AND r->>'checked_from' IS NULL, format('closed day: expected a skip, got %s', r);

  -- 3. A range with a closed day and a missed day: the missed one is still closed.
  r := public.attendance_close_days_for_read(d - 1, d);
  ASSERT (r->>'checked_from')::DATE = d - 1 AND (r->>'checked_to')::DATE = d - 1, format('mixed range: expected only %s checked, got %s', d - 1, r);

  -- 4. The nightly job records the 7 days it closed (same transaction as the close).
  DELETE FROM public.attendance_day_closes;
  PERFORM public.attendance_nightly_close();
  ASSERT (SELECT count(*) FROM public.attendance_day_closes WHERE day BETWEEN today - 7 AND today - 1) = 7, 'nightly close did not record its 7 days';
  ASSERT NOT EXISTS (SELECT 1 FROM public.attendance_day_closes WHERE day >= today), 'today must never be recorded as closed';

  -- 5. Payroll's full close is unchanged: it ignores the record (d is recorded closed, its rows are gone).
  DELETE FROM public.attendance_logs WHERE log_date = d AND status = 'Absent' AND time_in IS NULL;
  INSERT INTO public.attendance_day_closes (day) VALUES (d) ON CONFLICT DO NOTHING;
  r := public.attendance_close_days(d, d);
  ASSERT (r->>'absent_inserted')::INT = n, format('payroll close: expected %s, got %s', n, r);

  RAISE NOTICE 'read-close fallback OK on %, % absences', d, n;
END $$;
ROLLBACK;
SELECT 'ok';`);
  expect(out).toContain("ok");
});
