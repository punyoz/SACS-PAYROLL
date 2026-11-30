# Part 2: cleanup find-list and speed baseline (2026-11-29)

Nothing below has been removed or changed. Waiting for the owner's yes.

## 1. Cleanup candidates

| # | Item | Why unused | Proof | Size | Risk | Proposal |
|---|---|---|---|---|---|---|
| C1 | `src/components/portal/automation-card.jsx` | Old Automation card (replaced by the automation switches, 2026-11-25) | imported by no file in src, e2e, tests or scripts | 11.1 KB | low | delete |
| C2 | `src/components/portal/branch-counts-card.jsx` | "By branch" card removed 2026-11-24 | imported nowhere | 2.1 KB | low | delete |
| C3 | `src/components/portal/bulk-lines-dialog.jsx` | bulk lines moved into the Part F flow | imported nowhere | 5.6 KB | low | delete |
| C4 | DB table `defense_data_rows` | no code, function, trigger or cron uses it | 0 rows; no reference in src / functions | 32 KB | low | archive (rename to `archived_defense_data_rows`), not drop |
| C5 | DB functions `backup_export_count`, `early_bird_lock_on_final` | replaced (`backup_export_counts`; final lock trigger) | no caller in src, tests, scripts, other functions, triggers or cron | tiny | low | archive: revoke EXECUTE, keep the body |
| C6 | DB functions `rfid_terminal_save`, `rfid_terminal_touch` | RFID terminals removed 2026-10-27 | only a manual check script calls them | tiny | low | archive (revoke EXECUTE); table `rfid_terminals` KEPT (old taps / triggers reference it) |
| C7 | DB functions `automation_dry_run_all`, `tenure_protection_grant_for` | only manual check / rollback SQL scripts use them | no app caller | tiny | low | keep (tools for the check scripts) unless you want them archived |
| C8 | Local folders (git-ignored, not on GitHub or live) | build and test output | regenerated on every build / test run | `.next-check` 405 MB, `.next-e2e` 607 MB, `test-results` 232 MB, `screenshots` 107 MB | none | delete locally (they come back on the next run) |
| C9 | `docs/reports/leave-overtime/*.png` (13, modified) | a test run overwrote the committed screenshots | `git status` | — | none | restore the committed versions (`git checkout`) |
| C10 | `docs/reports/2026-11-22-morning-report.md`, `docs/reports/storage-backup.mjs` (untracked) | night report + a storage download script, never committed | `git status` | small | none | commit both (keep), or tell me to drop them |

Checked and **kept** (not dead):

- **Old Cash Advances page:** no page left. The old table `payroll_cash_advances` is read-only and still shown on the Loans page and on old payslips.
- **Admin endorsements and recommendations:** still live. They are the Admin's Branch Review tabs Leave, Transfers and Incentives (`src/app/admin/endorsement-pages.jsx`). You listed them as removed. Removing them is a feature change, so I need your decision first.
- **RFID terminal tab:** no page left. `hr-rfid-terminals` only redirects old links to RFID Cards. The `/rfid-terminal` kiosk page is the live tap screen.
- **"Group" field (`staff_group`):** not shown anywhere. The column is still read by the HR employee list and the backup. Keep the column, since old records hold it.
- **Part-time pay:** no code path is left; only comments and the fixed "Full-time" value remain.
- **₱150 substitution allowance:** no code left (one comment only). Old payslip lines still display.
- **Per-type leave balances:** replaced by the leave pool (`leaveBalances`). Nothing old is left in the code.
- **npm packages:** every dependency is used. No duplicate libraries: one PDF library (@react-pdf), one chart library (recharts), no second date library.
- **13 nightly database jobs:** all in use, none failing. The Vercel cron `recompute-period` is done ("skipped" every Thursday). It can be removed from `vercel.json` with the next deploy.
- **`/api/me/attendance/corrections`:** no page calls it, but the demo build script and a test use it. Keep.

Not done: a line-by-line search for commented-out code blocks and unused exports inside used files.

## 2. Speed baseline

**Setup.**
- **Pages and APIs:** production build (`next build` + `next start`) on this PC, local database. That is about 10 people, so absolute times are lower than live. Each page was opened fresh, signed in, 1366 px; 80 pages over 5 roles.
- **Database:** live `pg_stat_statements`, counted since 2026-11-12.

**Page load (until the page has settled), per role:**

| Role | Pages | Median | Slowest |
|---|---|---|---|
| Accountant | 22 | 1.15 s | Dashboard 1.77 s (`/api/accountant/payroll` 1.07 s) |
| Super Admin | 12 | 1.10 s | Attendance Records 1.76 s (`/api/attendance/logs` 1.17 s) |
| Admin | 13 | 1.06 s | Leave Recommendations 1.60 s (`/api/admin/branch-oversight` 1.07 s, called twice) |
| HR | 25 | 1.18 s | Dashboard 1.53 s (`/api/hr/dashboard` 0.59 s) |
| Employee | 8 | 1.10 s | 1.19 s |

**Repeat API calls:** 713 calls over the 80 pages; 94 of them repeat a call the same page already made.

| API | Repeats | Notes |
|---|---|---|
| `/api/hr/final-pay-approvals` | 26 | 51 calls in total |
| `/api/admin/branch-oversight` | 10 | about 1 s each |
| `/api/admin/branches` | 10 | |
| `/api/hr/employees` | 9 | |

**JavaScript per page:** 189–633 KB downloaded. The build has 4.1 MB of chunks over 63 files. The largest:
- 387 KB: Supabase client + Sentry, on every page;
- 341 KB: recharts;
- 286 KB.

**Slowest database work (live):**

| Query | Calls | Mean | Max | Total |
|---|---|---|---|---|
| `attendance_close_days` (run before every attendance read) | 533 | 101 ms | 1,558 ms | 54 s |
| nightly close (cron) | 17 | 421 ms | | |

- The read-only part of the close, `attendance_missing_days`, takes 217 ms for 14 days and finds nothing, because the nightly job already closed those days.
- The other heavy queries were the one-off demo-removal script and backups (COPY), not the app.

## 3. Proposed speed fixes (waiting for yes)

| # | Fix | Expected gain | Risk |
|---|---|---|---|
| S1 | Attendance reads (board, employee attendance, HR attendance) close only today and days older than the nightly window, not the last 7 days the nightly job already closed. Process Payroll keeps its full-period close. | about 100–200 ms per attendance page on live; fewer writes on reads | medium: the attendance specs and the payroll flow must stay green |
| S2 | One shared fetch of `/api/hr/final-pay-approvals` per HR page (sidebar badge + card) | 1–2 fewer calls per HR page | low |
| S3 | Admin pages: one `/api/admin/branch-oversight` and one `/api/admin/branches` call per page | about 1 s less work per Admin page | low |
| S4 | Load recharts (341 KB chunk) only when a chart is on screen (dashboards), if it is in the portal's first load today: not yet checked page by page | up to ~100 KB gzipped less JS on first load of non-chart pages, if so | low |
| S5 | Remove the finished `recompute-period` Vercel cron | none (tidy) | none |

After the fixes, the same measurements are run again (`test-results/speed-after.jsonl`) and shown before vs after.
