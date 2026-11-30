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

- Unit tests: 1,715 passed (final run 2026-11-30, after all fixes).
- Browser suite (full, on a reset database, in two parts because the disk filled): failures were re-run alone
  on a fresh reset, on this branch and on the code before Part 2 (5146878):
  - pass alone on the branch (left-over data from earlier tests in a long run): part-b overtime, part-e
    attendance flags, part-e incentive recommendations, process-page cleanup, csv-backup, card-dates
    (card-dates failed on a different card each run and passes alone on both);
  - fail the same way before Part 2 (already failing, not caused by Part 2), then fixed (owner 2026-11-29):
    - attendance-correction-money: **test, not app.** The test expected the refund on "November 16-30", but an
      item approved on Nov 29 is after that payslip's cutoff (Nov 26) and incentives are paid on the 2nd half of
      their payroll month, so it lands on December 16-31. Proven end to end: +₱827.59 refund and −₱517.25
      recovery each appear exactly once there and net pay moves by exactly that. The test now picks the next
      payslip by that rule.
    - mobile m1 (phone payslip): **test, not app.** It needed the payslip 20-payroll-flow creates; now
      self-contained (the Accountant computes Ana's October 1-15 payslip through the payroll API, marked paid).
    - layout matrix: see below.
- Runs need `E2E_ARTIFACTS=failures`: a full run with videos on writes about 16 GB.

## Admin Branch Review: endorse code removed (owner's yes 2026-11-29)

Tabs Leave, Transfers, Incentives stay read-only (status, HR's decision and remark, message thread).
Removed: the unreachable endorse / confirm branches of `POST /api/admin/branch-oversight` (attendance flag,
leave and transfer endorsement, schedule request, overtime confirmation) and its one-per-record update; the
unused Admin recommendation / `can_endorse` / `state_note` / endorsement fields on the leave and transfer
views; the Endorse / Not endorse answer in the Admin's file dialog; the dead "Transfer to endorse"
notification. Titles: **Leave Requests**, **Transfer Requests**. Kept: the 409 refusal of old endorse filings,
notifications to past endorsers, the old rows HR reads, **Propose an incentive** (Admin files, HR decides).
No database change.

## Layout check, all five roles

Fixed (UI): SSS salary credit table 10 brackets a page (read-only and the editor); readable dates in rate
notes ("decision Oct 26, 2026") and audit descriptions (old rows too, on screen); "Your last payslip";
subsidy actions column only when a row has an action; tenure break Save buttons secondary (two forms in
one card). Rule aligned: a row's own buttons on a phone card count like the same row's buttons in a table.

**Data-only findings (not UI problems, owner 2026-11-29):** "column empty on every row" on attendance
Time in / Time out / Hours / Notes / Flag / Messages, Accountant Process Tax, HR Employees Contact number /
License, RFID Last change, HR Schedules Upcoming, Super Admin Accounts ID. Empty only because of the local
test data (no taps in the shown range, no contact numbers, low salaries, ...). Left as they are.

## After Dec 4 (planned work)

- Realistic test data for the layout check: plant a realistic day (taps today, contact number and license,
  a flag with a message, a taxable salary, an upcoming schedule change, a card change, an account ID) so
  the data-only findings above stop showing.
- Testing mode OFF before real school use (Part 1 report).
- Daily demo taps stop on their own after Dec 4 (`until`); check they did.
- 99-two-hr-officers fails about 2 runs in 3 on its console check (401 on HR dashboard calls still in flight
  when the test switches HR accounts); same on the code before Part 2. Cancel in-flight portal requests on
  sign-out, or let the monitor ignore 401s after a sign-out.

## Final checks (2026-11-30)

Unit tests 1,715 passed. Smoke 17/17. Phone specs on a fresh reset 11/11 (m1 now self-contained). Affected
specs 36 passed, 1 failed (two-hr-officers console check, pre-existing and intermittent, see above).
Layout check, all five roles: no finding left except the data-only empty columns.

## Release (2026-11-30, owner's yes)

1. Vercel quota: 0 of 100 deploys in the last 24 h.
2. Backup `backups/2026-11-30_1221` (5 files; the 2026-11-29 16:30 scheduled one was incomplete).
3. Migrations 20261129010000 and 20261129020000 applied live, each in one transaction with its history row:
   212 history rows = 212 files. Checked: the 3 archived functions refuse every caller, the read function is
   server-only, the nightly job runs `attendance_nightly_close()`.
4. PR #75 merged: `ehdd` 4ea0e8a, production `sacs-payroll-9nvkxyetd` READY, alias sacs-payroll.vercel.app.
   **Rollback:** promote `sacs-payroll-m7grsb4ut` (80b8f45). The migrations can stay (additive); to undo S1 in
   the database, re-schedule the cron with `SELECT public.attendance_close_days(...)` (see the migration).
5. Read-only checks: health ok; pages redirect to sign-in; attendance and oversight APIs refuse without a
   session (401).
6. S1 on live (rolled-back transaction, last 7 days marked closed as tonight's run will; database time,
   network round trip taken off): one-week board read, first call 167 ms -> 3 ms, second call 17 ms -> 0 ms;
   two weeks 50 ms -> 20 ms (the older, unmarked week is still checked). Until the first nightly run
   (00:05 Manila, Dec 1) reads still take the full check, as designed.
