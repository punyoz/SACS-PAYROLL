-- School documents (2026-12-04): the school's Administrative and Employee Manual, and its versions.
--
-- 1. Storage bucket "school-documents": PRIVATE (no public URL), PDF only, at most 20 MB. Browsers have
--    no access (restrictive policy); the API hands out a 5-minute signed URL to signed-in users only
--    (GET /api/documents/manual) and only the Super Admin uploads (POST, checked on the server).
-- 2. school_documents: one row per uploaded version, never deleted. The current version is the one
--    with the latest effective date on or before today (ties: the latest upload). Uploads are audited.
-- The repository is public: the PDF itself is never committed; it lives only in the bucket.
--
-- Additive. Safe to run more than once.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('school-documents', 'school-documents', FALSE, 20971520, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE SET public = FALSE, file_size_limit = 20971520, allowed_mime_types = ARRAY['application/pdf'];

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'school_documents_no_client_access') THEN
    CREATE POLICY school_documents_no_client_access ON storage.objects
      AS RESTRICTIVE FOR ALL TO anon, authenticated
      USING (bucket_id <> 'school-documents')
      WITH CHECK (bucket_id <> 'school-documents');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.school_documents (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             TEXT NOT NULL CHECK (kind IN ('administrative_manual')),
  version_label    TEXT NOT NULL CHECK (char_length(btrim(version_label)) BETWEEN 1 AND 60),
  effective_on     DATE NOT NULL,
  storage_path     TEXT NOT NULL UNIQUE CHECK (storage_path ~ '^administrative_manual/[0-9a-f-]{36}\.pdf$'),
  file_name        TEXT,
  size_bytes       INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20971520),
  note             TEXT CHECK (note IS NULL OR char_length(note) <= 300),
  uploaded_by      UUID REFERENCES public.profiles(id),
  uploaded_by_name TEXT,
  uploaded_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS school_documents_kind_idx ON public.school_documents (kind, effective_on DESC, uploaded_at DESC);

ALTER TABLE public.school_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.school_documents FROM anon, authenticated;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'school_documents' AND policyname = 'school_documents_no_client_access') THEN
    CREATE POLICY school_documents_no_client_access ON public.school_documents FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
  END IF;
END $$;
-- Versions are kept: the API only inserts.
GRANT SELECT, INSERT ON public.school_documents TO service_role;

-- The Super Admin's backup reads the version list (both lists must match:
-- src/lib/backup/full-backup.js and tests/backup-allow-list.test.js).
CREATE OR REPLACE FUNCTION public.backup_export_tables()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT ARRAY[
    -- users, employees, branches, roles
    'profiles', 'branches', 'role_permissions', 'employee_branch_assignments', 'branch_admin_requests',
    'employee_salary_changes', 'employee_status_changes', 'employee_awol_cases',
    'employee_license_changes', 'employee_license_alerts', 'employee_license_documents',
    'tenure_protection_policies', 'tenure_protection_grants', 'tenure_protection_applications',
    'rfid_cards', 'rfid_card_events', 'rfid_terminals', 'transfer_requests',
    -- the positions list (20261109050000), added to the backup 2026-11-15
    'employee_positions',
    -- Part A (20261121010000): classification history, HR reminders, leave and pay rules
    'employee_classification_changes', 'employee_hr_reminders', 'leave_credit_rules', 'leave_credit_overrides',
    'statutory_leave_types', 'employee_pay_rules',
    'work_schedules', 'work_schedule_assignments',
    -- attendance
    'attendance_logs', 'attendance_logs_history', 'attendance_corrections', 'attendance_overtime_approvals',
    'attendance_blocked_taps', 'attendance_taps', 'attendance_holidays', 'school_break_periods',
    'holiday_duty_assignments', 'holiday_duty_history', 'holiday_work_reviews', 'early_bird_winners',
    -- possible device / data problem days (Part D, 20261123030000)
    'attendance_data_gaps', 'automation_actions',
    -- leave
    'leave_requests',
    -- overtime requests (Part B, 20261122010000)
    'overtime_requests',
    -- substitute teaching (Part C, 20261123020000)
    'substitutions',
    -- payroll
    'payroll_entries', 'payroll_records', 'payroll_runs', 'payroll_run_items', 'payroll_run_exclusions',
    'payroll_approval_history', 'payroll_corrections', 'payroll_final_overrides', 'payroll_review_flags',
    'payroll_tax_annualizations', 'payroll_bir_exports',
    -- final pay waiting for HR (20261120010000), added to the backup 2026-11-21
    'payroll_final_pay_submissions',
    -- loans, advances, incentives, subsidy, 13th month
    'payroll_loans', 'payroll_loan_payments', 'payroll_cash_advances', 'payroll_incentives',
    'payroll_monthly_incentives', 'incentive_recommendations', 'special_working_days', 'payroll_deductions', 'payroll_contribution_amounts',
    'payroll_subsidy_requests', 'payroll_subsidy_adjustments', 'payroll_subsidy_balances',
    'payroll_subsidy_settings', 'payroll_thirteenth_month',
    -- preset remarks for decisions (Part H, 20261122030000)
    'remark_presets',
    -- rates and settings
    'payroll_rate_configs', 'payroll_tax_brackets', 'payroll_sss_msc_brackets', 'payroll_schedule_settings',
    'payroll_setting_changes', 'payroll_window_enforcement', 'payroll_window_enforcement_changes', 'system_config',
    -- announcements, audit
    'branch_announcements', 'audit_logs',
    -- the school documents list (20261204030000); the files stay in Storage
    'school_documents'
  ]::text[];
$function$;
