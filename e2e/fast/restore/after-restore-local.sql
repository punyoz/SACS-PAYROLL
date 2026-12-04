-- LOCAL copy only: live rows were encrypted with live's key; re-encrypt placeholders (same last 4) with this vault's key.
SET session_replication_role = replica;
UPDATE public.profiles SET
  sss_number_enc        = CASE WHEN sss_number_enc        IS NOT NULL THEN private.encrypt_pii('340000' || COALESCE(sss_number_last4,'0000')) END,
  philhealth_number_enc = CASE WHEN philhealth_number_enc IS NOT NULL THEN private.encrypt_pii('12000000' || COALESCE(philhealth_number_last4,'0000')) END,
  pagibig_number_enc    = CASE WHEN pagibig_number_enc    IS NOT NULL THEN private.encrypt_pii('12000000' || COALESCE(pagibig_number_last4,'0000')) END,
  tin_number_enc        = CASE WHEN tin_number_enc        IS NOT NULL THEN private.encrypt_pii('10000' || COALESCE(tin_number_last4,'0000')) END,
  prc_license_no_enc    = CASE WHEN prc_license_no_enc    IS NOT NULL THEN private.encrypt_pii('100' || COALESCE(prc_license_no_last4,'0000')) END
 WHERE email NOT LIKE '%@e2e.test';
UPDATE public.employee_license_changes SET prc_license_no_enc = private.encrypt_pii('1000000') WHERE prc_license_no_enc IS NOT NULL;
SELECT count(*) AS decryptable FROM public.profiles WHERE private.decrypt_pii(sss_number_enc) IS NOT NULL;
