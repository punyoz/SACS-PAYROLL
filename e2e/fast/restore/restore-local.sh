#!/bin/bash
# Restore a live backup's DATA (scripts/backup/backup-db.mjs) into the LOCAL stack only
# (container supabase_db_SACS-PAYROLL), on a fresh migration reset:
#   bash e2e/fast/restore/restore-local.sh backups/<dir>
# Loads public + auth.users/identities + storage.buckets/objects (live's newer auth/storage
# columns differ from local), then re-encrypts ID numbers with the local key (after-restore-local.sql).
set -euo pipefail
B="$1"; C=supabase_db_SACS-PAYROLL; S="$(cd "$(dirname "$0")" && pwd)"
cd "$S/../../.."
T="test-results/fast-restore"; mkdir -p "$T"
npx supabase db reset --local --no-seed 2>&1 | tail -1
docker exec $C psql -U postgres -At -c "select table_schema||'.'||table_name from information_schema.tables where table_type='BASE TABLE' and (table_schema='public' or table_schema||'.'||table_name in ('auth.users','auth.identities','storage.buckets','storage.objects'))" > "$T/tables.txt"
python "$S/filter.py" "$B/data.sql" "$T/data.local.sql" "$T/tables.txt" "$T/trunc.txt"
docker cp "$T/data.local.sql" $C:/tmp/data.sql
docker exec -i $C psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q <<SQL
BEGIN;
SET session_replication_role = replica;
TRUNCATE $(cat "$T/trunc.txt") CASCADE;
\i /tmp/data.sql
COMMIT;
SQL
MSYS_NO_PATHCONV=1 docker exec $C rm /tmp/data.sql; rm "$T/data.local.sql"
docker exec -i $C psql -U postgres -v ON_ERROR_STOP=1 -q < "$S/after-restore-local.sql"
docker exec $C psql -U postgres -At -c "select (select count(*) from auth.users) users,(select count(*) from public.profiles) profiles,(select count(*) from public.payroll_entries) payslips"
