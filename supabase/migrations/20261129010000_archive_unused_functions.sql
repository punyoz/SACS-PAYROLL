-- Part 2 cleanup (2026-11-29, owner's yes): ARCHIVE, not drop, three functions nothing calls.
-- Their bodies stay; only the right to call them is taken away (owner postgres keeps it, so
-- the manual check scripts that run as postgres still work). Undo: GRANT EXECUTE ... TO service_role.
--
--   backup_export_count(uuid, text)  replaced by backup_export_counts
--   early_bird_lock_on_final()       trigger function, attached to no trigger
--   rfid_terminal_touch(uuid, text)  RFID terminals removed 2026-10-27
--
-- NOT archived: rfid_terminal_save is an intentional guard (20261029030000), and the
-- defense_data_rows table is used by scripts/demo/defense-*.mjs.

REVOKE EXECUTE ON FUNCTION public.backup_export_count(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.early_bird_lock_on_final() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.rfid_terminal_touch(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.backup_export_count(UUID, TEXT) IS 'ARCHIVED 2026-11-29 (EXECUTE revoked, body kept). Replaced by backup_export_counts.';
COMMENT ON FUNCTION public.early_bird_lock_on_final() IS 'ARCHIVED 2026-11-29 (EXECUTE revoked, body kept). Attached to no trigger.';
COMMENT ON FUNCTION public.rfid_terminal_touch(UUID, TEXT) IS 'ARCHIVED 2026-11-29 (EXECUTE revoked, body kept). RFID terminals removed 2026-10-27.';
