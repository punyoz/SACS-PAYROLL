-- ═══════════════════════════════════════════════════════════════════════════
-- Scenario checks for 20261204010000_panel_revisions.sql (+ 020000)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- LOCAL REPLAY ONLY. One transaction, rolled back.
--
--   docker exec -i supabase_db_SACS-PAYROLL psql -U postgres -v ON_ERROR_STOP=1 < scripts/checks/panel-revisions-scenarios.sql
--
-- Ends with NOTICE "all panel revision scenarios passed". Dates are fixed (p_today) so the
-- result never depends on the day it runs.

BEGIN;

INSERT INTO auth.users (id, email, aud, role, instance_id)
SELECT ('00000000-0000-4000-8000-000000000ca' || n)::UUID, 'p' || n || '@panel.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'
FROM generate_series(1, 6) n ON CONFLICT (id) DO NOTHING;
INSERT INTO public.branches (id, name) VALUES ('00000000-0000-4000-8000-000000000cf1', 'Panel Branch') ON CONFLICT (id) DO NOTHING;
INSERT INTO public.profiles (id, email, full_name, role, branch_id, archived, on_payroll, employee_status, employee_type, position, employment_status, date_hired) VALUES
  -- Tess: a teacher hired exactly 3 years before 2026-12-04: Regular that day.
  ('00000000-0000-4000-8000-000000000ca1', 'p1@panel.test', 'Tess Three',  'employee', '00000000-0000-4000-8000-000000000cf1', FALSE, TRUE, 'Active', 'Teaching',     'Faculty', 'Probationary', '2023-12-04'),
  -- Tim: a teacher one day short of 3 years: still Probationary (Year 3).
  ('00000000-0000-4000-8000-000000000ca2', 'p2@panel.test', 'Tim Tomorrow', 'employee', '00000000-0000-4000-8000-000000000cf1', FALSE, TRUE, 'Active', 'Teaching',     'Faculty', 'Probationary', '2023-12-05'),
  -- Nina: non-teaching, 6 months (the default setting) on 2026-12-04.
  ('00000000-0000-4000-8000-000000000ca3', 'p3@panel.test', 'Nina Six',     'employee', '00000000-0000-4000-8000-000000000cf1', FALSE, TRUE, 'Active', 'Non-Teaching', 'Staff',   'Probationary', '2026-06-04'),
  -- Ned: non-teaching, 5 months: not yet.
  ('00000000-0000-4000-8000-000000000ca4', 'p4@panel.test', 'Ned Five',     'employee', '00000000-0000-4000-8000-000000000cf1', FALSE, TRUE, 'Active', 'Non-Teaching', 'Staff',   'Probationary', '2026-07-04'),
  -- Yara: a teacher in year 1, renewal due 2026-12-20.
  ('00000000-0000-4000-8000-000000000ca5', 'p5@panel.test', 'Yara Year',    'employee', '00000000-0000-4000-8000-000000000cf1', FALSE, TRUE, 'Active', 'Teaching',     'Faculty', 'Probationary', '2025-12-20')
ON CONFLICT (id) DO NOTHING;
-- An HR to receive the notices.
INSERT INTO public.profiles (id, email, full_name, role, archived, on_payroll, employee_status)
VALUES ('00000000-0000-4000-8000-000000000ca6', 'p6@panel.test', 'Hana Panel HR', 'hr', FALSE, TRUE, 'Active') ON CONFLICT (id) DO NOTHING;

DO $$
DECLARE
  v_n INTEGER;
  v_row RECORD;
BEGIN
  -- Probation ends: teaching 3 years, non-teaching 6 months (hr.probation_months).
  IF public.employee_probation_end('00000000-0000-4000-8000-000000000ca1') <> DATE '2026-12-04' THEN RAISE EXCEPTION 'Tess: teaching probation should end 2026-12-04'; END IF;
  IF public.employee_probation_end('00000000-0000-4000-8000-000000000ca3') <> DATE '2026-12-04' THEN RAISE EXCEPTION 'Nina: non-teaching probation should end 2026-12-04'; END IF;

  -- The run on 2026-12-04: Tess and Nina become Regular, dated that day; Tim and Ned stay.
  v_n := public.employee_probation_regularize_run(DATE '2026-12-04');
  SELECT employment_status AS s INTO v_row FROM public.profiles WHERE id = '00000000-0000-4000-8000-000000000ca1';
  IF v_row.s <> 'Regular' THEN RAISE EXCEPTION 'Tess should be Regular, is %', v_row.s; END IF;
  SELECT employment_status AS s INTO v_row FROM public.profiles WHERE id = '00000000-0000-4000-8000-000000000ca3';
  IF v_row.s <> 'Regular' THEN RAISE EXCEPTION 'Nina should be Regular, is %', v_row.s; END IF;
  SELECT employment_status AS s INTO v_row FROM public.profiles WHERE id = '00000000-0000-4000-8000-000000000ca2';
  IF v_row.s <> 'Probationary' THEN RAISE EXCEPTION 'Tim should still be Probationary'; END IF;
  SELECT employment_status AS s INTO v_row FROM public.profiles WHERE id = '00000000-0000-4000-8000-000000000ca4';
  IF v_row.s <> 'Probationary' THEN RAISE EXCEPTION 'Ned should still be Probationary'; END IF;

  -- Logged "by System", dated the anniversary; the employee and HR notified; audited.
  SELECT * INTO v_row FROM public.employee_classification_changes
  WHERE employee_id = '00000000-0000-4000-8000-000000000ca1' AND field = 'employment_status' AND new_value = 'Regular';
  IF v_row.changed_by_name <> 'System' OR v_row.effective_on <> DATE '2026-12-04' OR v_row.applied_at IS NULL THEN RAISE EXCEPTION 'Tess change not logged by System on the anniversary'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notifications WHERE recipient_id = '00000000-0000-4000-8000-000000000ca1' AND kind = 'regularized') THEN RAISE EXCEPTION 'Tess not notified'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notifications WHERE recipient_id = '00000000-0000-4000-8000-000000000ca6' AND title = 'Probation completed' AND body LIKE 'Tess Three%') THEN RAISE EXCEPTION 'HR not notified about Tess'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs WHERE entity_id = '00000000-0000-4000-8000-000000000ca1' AND actor_name = 'System' AND action = 'classification_change') THEN RAISE EXCEPTION 'Tess change not audited'; END IF;

  -- Running again changes nothing.
  IF public.employee_probation_regularize_run(DATE '2026-12-04') <> 0 THEN RAISE EXCEPTION 'second run should do nothing'; END IF;
  -- Tim becomes Regular the next day.
  IF public.employee_probation_regularize_run(DATE '2026-12-05') <> 1 THEN RAISE EXCEPTION 'Tim should be regularized on 2026-12-05'; END IF;

  -- Teacher renewal reminder: Yara's first anniversary (2026-12-20) is within 30 days of 2026-12-04.
  PERFORM public.employee_hr_reminders_run(DATE '2026-12-04');
  IF NOT EXISTS (SELECT 1 FROM public.employee_hr_reminders WHERE employee_id = '00000000-0000-4000-8000-000000000ca5' AND kind = 'contract_renewal' AND due_on = DATE '2026-12-20') THEN
    RAISE EXCEPTION 'Yara renewal reminder missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notifications WHERE recipient_id = '00000000-0000-4000-8000-000000000ca6' AND title = 'Teacher contract renewal' AND body LIKE 'Yara Year%year 2 of 3%') THEN
    RAISE EXCEPTION 'HR renewal notice for Yara missing or wrong: %', (SELECT body FROM public.notifications WHERE title = 'Teacher contract renewal' LIMIT 1);
  END IF;

  -- Relationship: the five words, or "Others: <who>"; Friend alone is refused.
  UPDATE public.profiles SET emergency_contact_relationship = 'Others: Cousin' WHERE id = '00000000-0000-4000-8000-000000000ca2';
  BEGIN
    UPDATE public.profiles SET emergency_contact_relationship = 'Friend' WHERE id = '00000000-0000-4000-8000-000000000ca2';
    RAISE EXCEPTION 'Friend should be refused';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.profiles SET emergency_contact_relationship = 'Others: ' WHERE id = '00000000-0000-4000-8000-000000000ca2';
    RAISE EXCEPTION 'Others with no text should be refused';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- Status: Contractual is refused for new values (020000).
  BEGIN
    UPDATE public.profiles SET employment_status = 'Contractual' WHERE id = '00000000-0000-4000-8000-000000000ca2';
    RAISE EXCEPTION 'Contractual should be refused';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- Proof paths: the employee's own folder only, 1 to 5 files.
  IF NOT public.proof_paths_valid(ARRAY['00000000-0000-4000-8000-000000000ca1/0b7c6a1e-1f2d-4c3b-9a8e-123456789abc.pdf'], '00000000-0000-4000-8000-000000000ca1') THEN RAISE EXCEPTION 'own proof refused'; END IF;
  IF public.proof_paths_valid(ARRAY['00000000-0000-4000-8000-000000000ca2/0b7c6a1e-1f2d-4c3b-9a8e-123456789abc.pdf'], '00000000-0000-4000-8000-000000000ca1') THEN RAISE EXCEPTION 'someone else''s folder accepted'; END IF;
  IF public.proof_paths_valid(ARRAY[]::TEXT[], '00000000-0000-4000-8000-000000000ca1') THEN RAISE EXCEPTION 'empty list accepted'; END IF;
  IF public.proof_paths_valid(ARRAY['00000000-0000-4000-8000-000000000ca1/0b7c6a1e-1f2d-4c3b-9a8e-123456789abc.exe'], '00000000-0000-4000-8000-000000000ca1') THEN RAISE EXCEPTION 'exe accepted'; END IF;

  RAISE NOTICE 'all panel revision scenarios passed';
END $$;

ROLLBACK;
