-- Speed S1 (2026-11-29, owner's yes): attendance reads stop re-doing the Absent check for days
-- the nightly job already closed SUCCESSFULLY.
--
-- Before: every attendance read (board, employee attendance, HR attendance) ran
-- attendance_close_days over its whole range: on live 533 calls, 101 ms mean, 1.6 s max, and
-- the Absent part (attendance_missing_days) almost always found nothing, because the nightly
-- job (00:05 Manila, last 7 days) had already closed those days.
--
-- Now:
--   * attendance_day_closes: one row per day the nightly job closed. It is written in the
--     SAME transaction as the close, so a failed nightly run records nothing.
--   * attendance_nightly_close(): what the cron runs (the same close as before, then records
--     the 7 days).
--   * attendance_close_days_for_read(from, to): what the reads call. Open taps in the whole
--     range are re-checked as before (cheap; today's open rows). Absent rows are inserted from
--     the first to the last day in the range that is NOT recorded as closed. A day the nightly
--     job missed, or that failed, is still closed by the read (the fallback).
--   * attendance_close_days itself is unchanged: Process Payroll keeps its full-period close,
--     and the nightly job still re-closes the last 7 days every night.
--
-- Undo: point the reads back at attendance_close_days (app), and re-schedule the cron with
-- the old command (in 20260926030000_schedule_attendance_nightly.sql).

CREATE TABLE IF NOT EXISTS public.attendance_day_closes (
  day DATE PRIMARY KEY,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.attendance_day_closes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attendance_day_closes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.attendance_day_closes TO service_role;
COMMENT ON TABLE public.attendance_day_closes IS 'Days the nightly attendance close finished successfully (written in its own transaction). Attendance reads skip the Absent check for these days; payroll always closes the full period.';

CREATE OR REPLACE FUNCTION public.attendance_nightly_close()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Manila')::DATE;
  v_result JSONB;
BEGIN
  v_result := public.attendance_close_days(v_today - 7, v_today - 1);
  -- Reached only when the close above succeeded (an error rolls back both).
  INSERT INTO public.attendance_day_closes (day, closed_at)
  SELECT g::DATE, NOW() FROM generate_series(v_today - 7, v_today - 1, INTERVAL '1 day') g
  ON CONFLICT (day) DO UPDATE SET closed_at = EXCLUDED.closed_at;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.attendance_close_days_for_read(p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Manila')::DATE;
  v_last_closed DATE := LEAST(p_to, v_today - 1);
  v_first_open DATE;
  v_last_open DATE;
  v_reevaluated INTEGER := 0;
  v_absent INTEGER := 0;
BEGIN
  PERFORM set_config('app.change_source', 'day_close', true);
  PERFORM set_config('app.actor_id', '', true);
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RETURN jsonb_build_object('reevaluated', 0, 'absent_inserted', 0, 'checked_from', NULL, 'checked_to', NULL);
  END IF;

  -- Open taps: the same re-check as attendance_close_days, over the whole range.
  UPDATE public.attendance_logs
  SET status_computed_at = NOW()
  WHERE time_in IS NOT NULL
    AND time_out IS NULL
    AND archived_duplicate = FALSE
    AND status NOT IN ('Incomplete', 'Pending Correction', 'Corrected')
    AND log_date BETWEEN p_from AND LEAST(p_to, v_today);
  GET DIAGNOSTICS v_reevaluated = ROW_COUNT;

  -- Absent rows: only the span of days the nightly job has NOT recorded as closed.
  IF v_last_closed >= p_from THEN
    SELECT MIN(g::DATE), MAX(g::DATE) INTO v_first_open, v_last_open
    FROM generate_series(p_from, v_last_closed, INTERVAL '1 day') g
    WHERE NOT EXISTS (SELECT 1 FROM public.attendance_day_closes c WHERE c.day = g::DATE);

    IF v_first_open IS NOT NULL THEN
      INSERT INTO public.attendance_logs
        (employee_id, employee_name, employee_type, time_in, time_out, total_hours, status, log_date, branch_id)
      SELECT m.employee_id, m.full_name, m.employee_type, NULL, NULL, 0, 'Absent', m.day, m.branch_id
      FROM public.attendance_missing_days(v_first_open, v_last_open) m
      ON CONFLICT DO NOTHING;
      GET DIAGNOSTICS v_absent = ROW_COUNT;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'reevaluated', v_reevaluated,
    'absent_inserted', v_absent,
    'checked_from', v_first_open,
    'checked_to', v_last_open
  );
END;
$$;

REVOKE ALL ON FUNCTION public.attendance_nightly_close() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attendance_close_days_for_read(DATE, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_close_days_for_read(DATE, DATE) TO service_role;

-- The nightly job now records what it closed (cron.schedule with an existing name updates it).
CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.schedule('attendance-nightly-close', '5 16 * * *', $$SELECT public.attendance_nightly_close();$$);
