-- Panel revisions (redefense notes, 2026-12-04).
--
-- 1. Probation becomes Regular automatically (school manual, "Probationary period"):
--    * Teaching: 3 consecutive years on a contract renewed every year. HR is reminded
--      before each yearly renewal (kind 'contract_renewal'); after 3 completed years the
--      employee is Regular on the anniversary.
--    * Non-Teaching: hr.probation_months (default 6, Labor Code Art. 296), then Regular.
--    The change is an employment_status row in employee_classification_changes dated the
--    anniversary, changed_by_name 'System', so leave credits switch from 3 to 5 that day,
--    pro-rated (src/lib/employees/classification.js leaveEntitlement). HR and the employee
--    are notified; audited. Nightly 00:05 Manila (16:05 UTC), before the 00:40 reminders.
-- 2. Status: only Regular and Probationary for new values. Provisional -> Probationary is
--    recorded here as a dated change (history keeps the old value). Contractual waits for
--    the owner's decision (20261204020000 adds the CHECK after it).
-- 3. Positions: a Teaching employee is Faculty or Department Head. Teaching employees with
--    another position become Faculty; Non-Teaching "Employee" becomes "Staff"; "Employee"
--    and "Teacher" leave the positions list. Staff roles (accountant, hr, admin,
--    super_admin) are not touched here.
-- 4. Emergency contact relationship: Spouse, Parent, Child, Sibling, Guardian or
--    "Others: <who>". Relative / Partner / Friend / Other become "Others: <old word>".
-- 5. Leave credits follow the status only: per-employee overrides are removed (the API no
--    longer writes them; the table stays for the backup).
-- 6. Proof documents: one or more files per request (leave, half day, overtime, attendance
--    correction) in the private leave-proofs bucket; proof_paths holds them all, each in
--    the employee's own folder. Rows filed before keep what they had.
--
-- Not additive in two places (told to the owner before the release): the relationship
-- CHECK refuses Relative / Partner / Friend / Other from the old forms during the deploy
-- gap, and the remapped positions. Safe to run more than once.

-- ── 2. Provisional -> Probationary (dated change; the history keeps Provisional) ──────────
INSERT INTO public.employee_classification_changes (employee_id, field, old_value, new_value, effective_on, reason, changed_by_name)
SELECT p.id, 'employment_status', 'Provisional', 'Probationary', (NOW() AT TIME ZONE 'Asia/Manila')::DATE,
  'Panel revision 2026-12-04: Provisional is no longer a status (now Probationary)', 'System'
FROM public.profiles p
WHERE p.employment_status = 'Provisional';
SELECT public.employee_classification_apply((NOW() AT TIME ZONE 'Asia/Manila')::DATE);

-- ── 3. Positions ─────────────────────────────────────────────────────────────────
INSERT INTO public.employee_positions (name, created_by_name)
VALUES ('Faculty', 'System'), ('Department Head', 'System')
ON CONFLICT DO NOTHING;

DROP TABLE IF EXISTS pg_temp.panel_position_map;
CREATE TEMP TABLE panel_position_map AS
SELECT p.id, p.full_name, p.position AS old_position,
  CASE WHEN p.employee_type = 'Teaching' THEN 'Faculty' ELSE 'Staff' END AS new_position
FROM public.profiles p
WHERE lower(p.role::TEXT) = 'employee'
  AND (
    (p.employee_type = 'Teaching' AND COALESCE(p.position, '') NOT IN ('Faculty', 'Department Head'))
    OR (COALESCE(p.employee_type, '') <> 'Teaching' AND lower(btrim(COALESCE(p.position, ''))) IN ('employee', ''))
  );

UPDATE public.profiles p SET position = m.new_position, updated_at = NOW()
FROM panel_position_map m WHERE p.id = m.id;
UPDATE auth.users u SET raw_user_meta_data = COALESCE(u.raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('position', m.new_position)
FROM panel_position_map m WHERE u.id = m.id;
INSERT INTO public.audit_logs (module, action, entity_type, entity_id, description, status, source, metadata, is_system_event, actor_name)
SELECT 'employee_information', 'position_remap', 'employee', m.id::TEXT,
  m.full_name || ': position ' || COALESCE(NULLIF(m.old_position, ''), 'none') || ' → ' || m.new_position || ' (panel revision 2026-12-04).',
  'success', 'migration', jsonb_build_object('old', m.old_position, 'new', m.new_position), TRUE, 'System'
FROM panel_position_map m;

DELETE FROM public.employee_positions
WHERE lower(btrim(name)) IN ('employee', 'teacher')
  AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE lower(btrim(p.position)) = lower(btrim(employee_positions.name)));
DROP TABLE IF EXISTS pg_temp.panel_position_map;

-- ── 4. Emergency contact relationship ─────────────────────────────────────────────
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_emergency_contact_relationship_valid;
UPDATE public.profiles
SET emergency_contact_relationship = 'Others: ' || emergency_contact_relationship, updated_at = NOW()
WHERE emergency_contact_relationship IN ('Relative', 'Partner', 'Friend', 'Other');
UPDATE auth.users u
SET raw_user_meta_data = u.raw_user_meta_data || jsonb_build_object('emergency_contact_relationship', 'Others: ' || (u.raw_user_meta_data->>'emergency_contact_relationship'))
WHERE u.raw_user_meta_data->>'emergency_contact_relationship' IN ('Relative', 'Partner', 'Friend', 'Other');

ALTER TABLE public.profiles ADD CONSTRAINT profiles_emergency_contact_relationship_valid CHECK (
  emergency_contact_relationship IS NULL
  OR emergency_contact_relationship IN ('Spouse', 'Parent', 'Child', 'Sibling', 'Guardian')
  OR emergency_contact_relationship ~ '^Others: [^ ].{1,59}$'
);

-- ── 5. No per-employee leave credit overrides ──────────────────────────────────────
DELETE FROM public.leave_credit_overrides;

-- ── 6. Proof documents: several files per request ─────────────────────────────────
-- True when every path is "<employee id>/<uuid>.<pdf|png|jpg>" (the filer's own folder).
CREATE OR REPLACE FUNCTION public.proof_paths_valid(p_paths TEXT[], p_employee UUID)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT p_paths IS NULL OR (
    cardinality(p_paths) BETWEEN 1 AND 5
    AND NOT EXISTS (
      SELECT 1 FROM unnest(p_paths) AS x(path)
      WHERE path !~ ('^' || p_employee::TEXT || '/[0-9a-f-]{36}\.(pdf|png|jpg)$')
    )
  );
$$;

ALTER TABLE public.leave_requests ADD COLUMN IF NOT EXISTS proof_paths TEXT[];
ALTER TABLE public.overtime_requests ADD COLUMN IF NOT EXISTS proof_paths TEXT[];
ALTER TABLE public.attendance_corrections ADD COLUMN IF NOT EXISTS proof_paths TEXT[];
ALTER TABLE public.leave_requests DROP CONSTRAINT IF EXISTS leave_requests_proof_paths_own_folder;
ALTER TABLE public.leave_requests ADD CONSTRAINT leave_requests_proof_paths_own_folder CHECK (public.proof_paths_valid(proof_paths, employee_id));
ALTER TABLE public.overtime_requests DROP CONSTRAINT IF EXISTS overtime_requests_proof_paths_own_folder;
ALTER TABLE public.overtime_requests ADD CONSTRAINT overtime_requests_proof_paths_own_folder CHECK (public.proof_paths_valid(proof_paths, employee_id));
ALTER TABLE public.attendance_corrections DROP CONSTRAINT IF EXISTS attendance_corrections_proof_paths_own_folder;
ALTER TABLE public.attendance_corrections ADD CONSTRAINT attendance_corrections_proof_paths_own_folder CHECK (public.proof_paths_valid(proof_paths, employee_id));

-- ── 1. Probation: end date per category, yearly renewals, automatic Regular ───────
ALTER TABLE public.employee_hr_reminders DROP CONSTRAINT IF EXISTS employee_hr_reminders_kind_check;
ALTER TABLE public.employee_hr_reminders ADD CONSTRAINT employee_hr_reminders_kind_check
  CHECK (kind IN ('probation_end', 'contract_end', 'contract_renewal', 'regularized'));

-- The day the probation is complete: Teaching 3 years, Non-Teaching hr.probation_months,
-- from the latest change to Probationary (or the date hired).
CREATE OR REPLACE FUNCTION public.employee_probation_end(p_employee UUID)
RETURNS DATE
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (COALESCE(
      (SELECT MAX(c.effective_on) FROM public.employee_classification_changes c
       WHERE c.employee_id = p.id AND c.field = 'employment_status' AND c.new_value IN ('Probationary', 'Provisional')
         AND c.cancelled_at IS NULL AND c.changed_by_name IS DISTINCT FROM 'System'),
      p.date_hired, p.created_at::DATE)
    + CASE WHEN p.employee_type = 'Teaching' THEN make_interval(years => 3)
           ELSE make_interval(months => COALESCE((SELECT NULLIF(value, '')::INTEGER FROM public.system_config WHERE section = 'hr' AND key = 'probation_months'), 6)) END)::DATE
  FROM public.profiles p
  WHERE p.id = p_employee AND p.employment_status = 'Probationary';
$$;

-- Probationary employees whose probation is complete on or before p_today become Regular,
-- dated the day it completed. Returns how many.
CREATE OR REPLACE FUNCTION public.employee_probation_regularize_run(
  p_today DATE DEFAULT (NOW() AT TIME ZONE 'Asia/Manila')::DATE
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r RECORD;
  v_count INTEGER := 0;
BEGIN
  FOR r IN
    SELECT p.id, p.full_name, p.role, p.branch_id, p.employee_type, public.employee_probation_end(p.id) AS due_on
    FROM public.profiles p
    WHERE p.employment_status = 'Probationary' AND p.on_payroll AND NOT COALESCE(p.archived, FALSE)
      AND p.separated_on IS NULL
      -- Not when a change of status is already waiting (HR decided otherwise).
      AND NOT EXISTS (SELECT 1 FROM public.employee_classification_changes c
                      WHERE c.employee_id = p.id AND c.field = 'employment_status' AND c.applied_at IS NULL AND c.cancelled_at IS NULL)
  LOOP
    CONTINUE WHEN r.due_on IS NULL OR r.due_on > p_today;
    INSERT INTO public.employee_classification_changes (employee_id, field, old_value, new_value, effective_on, reason, changed_by_name)
    VALUES (r.id, 'employment_status', 'Probationary', 'Regular', r.due_on,
      CASE WHEN r.employee_type = 'Teaching' THEN 'Probation completed: 3 years (school manual); Regular automatically'
           ELSE 'Probation completed; Regular automatically' END,
      'System');
    INSERT INTO public.employee_hr_reminders (employee_id, kind, due_on) VALUES (r.id, 'regularized', r.due_on) ON CONFLICT DO NOTHING;
    INSERT INTO public.audit_logs (module, action, entity_type, entity_id, branch_id, description, status, source, metadata, is_system_event, actor_name)
    VALUES ('employees', 'classification_change', 'employee', r.id::TEXT, r.branch_id,
      r.full_name || ': Employment status Probationary → Regular from ' || to_char(r.due_on, 'FMMonth FMDD, YYYY') || ' (probation completed), by System.',
      'success', 'cron', jsonb_build_object('field', 'employment_status', 'old_value', 'Probationary', 'new_value', 'Regular', 'effective_on', r.due_on, 'automatic', TRUE),
      TRUE, 'System');
    -- The employee, and every active HR (not about themselves).
    INSERT INTO public.notifications (recipient_id, kind, title, body, link_page)
    VALUES (r.id, 'regularized', 'You are now Regular',
      'Your probation is complete. You are a Regular employee from ' || to_char(r.due_on, 'FMMonth FMDD, YYYY') || '; your leave credits are now 5 days a year (pro-rated this year).',
      CASE lower(r.role::TEXT) WHEN 'accountant' THEN 'ac-profile' WHEN 'hr' THEN 'hr-profile' ELSE 'emp-profile' END);
    INSERT INTO public.notifications (recipient_id, kind, title, body, link_page)
    SELECT hr.id, 'hr_reminder', 'Probation completed',
      r.full_name || ' completed the probation and is Regular from ' || to_char(r.due_on, 'FMMonth FMDD, YYYY') || ' (automatic).',
      'hr-employees'
    FROM public.profiles hr
    WHERE lower(hr.role::TEXT) = 'hr' AND hr.id <> r.id AND NOT COALESCE(hr.archived, FALSE)
      AND COALESCE(hr.employee_status, 'Active') NOT IN ('Inactive', 'Archived', 'Separated');
    v_count := v_count + 1;
  END LOOP;
  IF v_count > 0 THEN PERFORM public.employee_classification_apply(p_today); END IF;
  RETURN v_count;
END;
$$;

-- Reminders: probation ending (Probationary only) and, for teachers, each yearly renewal.
CREATE OR REPLACE FUNCTION public.employee_hr_reminders_run(
  p_today DATE DEFAULT (NOW() AT TIME ZONE 'Asia/Manila')::DATE
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prob_days INTEGER := COALESCE((SELECT NULLIF(value, '')::INTEGER FROM public.system_config WHERE section = 'hr' AND key = 'probation_reminder_days'), 30);
  v_contract_days INTEGER := COALESCE((SELECT NULLIF(value, '')::INTEGER FROM public.system_config WHERE section = 'hr' AND key = 'contract_reminder_days'), 30);
  v_count INTEGER;
BEGIN
  WITH active AS (
    SELECT p.* FROM public.profiles p
    WHERE p.employment_status = 'Probationary' AND NOT COALESCE(p.archived, FALSE) AND p.on_payroll AND p.separated_on IS NULL
  ), due AS (
    SELECT a.id, 'probation_end'::TEXT AS kind, public.employee_probation_end(a.id) AS due_on, NULL::INTEGER AS year_no
    FROM active a
    UNION ALL
    -- A teacher's yearly renewal: the 1st and 2nd anniversaries of the probation start.
    SELECT a.id, 'contract_renewal', (public.employee_probation_end(a.id) - make_interval(years => 3 - n))::DATE, n
    FROM active a CROSS JOIN generate_series(1, 2) AS n
    WHERE a.employee_type = 'Teaching'
  ), fresh AS (
    INSERT INTO public.employee_hr_reminders (employee_id, kind, due_on)
    SELECT d.id, d.kind, d.due_on FROM due d
    WHERE d.due_on IS NOT NULL AND d.due_on >= p_today
      AND d.due_on <= p_today + CASE WHEN d.kind = 'probation_end' THEN v_prob_days ELSE v_contract_days END
    ON CONFLICT DO NOTHING
    RETURNING employee_id, kind, due_on
  ), sent AS (
    INSERT INTO public.notifications (recipient_id, kind, title, body, link_page)
    SELECT hr.id, 'hr_reminder',
      CASE f.kind WHEN 'probation_end' THEN 'Probation ends soon' ELSE 'Teacher contract renewal' END,
      p.full_name
        || CASE f.kind WHEN 'probation_end' THEN ' completes the probation on ' || to_char(f.due_on, 'FMMonth FMDD, YYYY') || ' and becomes Regular automatically.'
           ELSE '''s yearly contract is due for renewal on ' || to_char(f.due_on, 'FMMonth FMDD, YYYY') || ' (probation year '
             || (EXTRACT(YEAR FROM age(f.due_on, (public.employee_probation_end(p.id) - make_interval(years => 3))::DATE))::INTEGER + 1) || ' of 3).' END,
      'hr-employees'
    FROM fresh f
    JOIN public.profiles p ON p.id = f.employee_id
    CROSS JOIN public.profiles hr
    WHERE lower(hr.role::TEXT) = 'hr' AND hr.id <> p.id AND NOT COALESCE(hr.archived, FALSE)
      AND COALESCE(hr.employee_status, 'Active') NOT IN ('Inactive', 'Archived', 'Separated')
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_count FROM fresh;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.employee_probation_end(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.employee_probation_regularize_run(DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.employee_hr_reminders_run(DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proof_paths_valid(TEXT[], UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.employee_probation_end(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.employee_probation_regularize_run(DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.employee_hr_reminders_run(DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.proof_paths_valid(TEXT[], UUID) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'employee-probation-regularize';
    PERFORM cron.schedule('employee-probation-regularize', '5 16 * * *', 'SELECT public.employee_probation_regularize_run();');
  END IF;
END $$;

-- Anyone already past the end today becomes Regular now (dated their anniversary).
SELECT public.employee_probation_regularize_run();
