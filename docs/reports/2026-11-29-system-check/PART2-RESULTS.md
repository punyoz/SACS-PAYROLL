# Part 2 results — cleanup and speed (2026-11-29)

Branch `fix/part2-cleanup-speed-2026-11-29`. Not deployed yet.

## Removed / archived

| Item | What was done |
|---|---|
| C1–C3 | 3 unused components removed: `automation-card.jsx`, `branch-counts-card.jsx`, `bulk-lines-dialog.jsx` |
| C4 | Table `defense_data_rows` **kept, not renamed**: the redefense scripts (`scripts/demo/defense-accounts.mjs`, `defense-cleanup.mjs`) still use it (redefense Dec 4) |
| C5–C6 | 3 database functions archived (EXECUTE revoked, code kept, comment "ARCHIVED 2026-11-29"): `backup_export_count`, `early_bird_lock_on_final`, `rfid_terminal_touch`. `rfid_terminal_save` **kept**: it is a deliberate guard that refuses every call (migration 20261029030000 says do not remove) |
| C9 | 13 overwritten report pictures in `docs/reports/leave-overtime` restored; tests now save to `test-results/report-shots/` (`REPORT_SHOTS=1` to write into docs/reports) |
| C10 | `docs/reports/storage-backup.mjs` committed (no keys in it; reads `.env.live.local`), Nov 22 morning report committed |
| S1 | Attendance reads skip the Absent check only for days the nightly job closed successfully (`attendance_day_closes`, written in the same transaction). A missed or failed day is still closed by the read. Payroll keeps its full close. Test: `e2e/specs/99-read-close-fallback-2026-11-29.spec.mjs` |
| S2/S3 | Portals open the page in the address on the first render (before: the dashboard mounted first on every page and fired its calls). HR final-pay badge fetched once |
| S4 | No change needed: charts were already loaded lazily |
| S5 | Finished `recompute-period` cron removed from the Vercel schedule (route kept, off by its setting) |

## Before / after (local production build, same data, 80 pages, one sample each)

| | Before | After | Change |
|---|---|---|---|
| Time until page settles, all 80 pages | 93.8 s | 81.1 s | −14% |
| Median page | 1,146 ms | 984 ms | −14% |
| API calls, all pages | 713 | 635 | −78 |
| Repeat calls (same API twice on one page) | 94 | 53 | −41 |
| JS downloaded, all pages | 24.3 MB | 17.1 MB | −30% |
| Median JS per page | 246 KB | 195 KB | −21% |
| `/api/attendance/logs` median | 281 ms | 174 ms | −38% |

Per role (page time, API calls): Super Admin 14.3 → 12.1 s, 78 → 78; Admin 14.9 → 12.5 s, 114 → 72;
HR 30.1 → 26.4 s, 294 → 267; Accountant 25.9 → 22.4 s, 154 → 153; Employee 8.8 → 7.8 s, 73 → 65.

Biggest page gains: Admin Leave 1.60 → 0.97 s, Admin Attendance 1.52 → 0.99 s, SA Attendance 1.76 → 1.23 s
(and 536 → 194 KB JS), Accountant Process 1.49 → 1.04 s.

On live, the S1 saving is the skipped `attendance_missing_days` (217 ms for 14 days) on each attendance read;
it shows after the deploy. Raw data: `speed-before.jsonl`, `speed-after.jsonl`.

## Tests

- Unit tests: 1,713 passed.
- Browser suite (full, on a reset database, in two parts because the disk filled): failures were re-run alone
  on a fresh reset, on this branch and on the code before Part 2 (5146878):
  - pass alone on the branch (left-over data from earlier tests in a long run): part-b overtime, part-e
    attendance flags, part-e incentive recommendations, process-page cleanup, csv-backup, card-dates
    (card-dates failed on a different card each run and passes alone on both);
  - fail the same way before Part 2 (already failing, not caused by Part 2): attendance-correction-money
    ("the adjustment line, once"), mobile m1 (phone payslip), layout matrix (identical 20 findings for the
    Employee role before and after; it is meant to run on demo data, a reset seed has empty columns).
- Runs need `E2E_ARTIFACTS=failures`: a full run with videos on writes about 16 GB.
