# Morning report: night of Nov 21–22, 2026

Nothing was merged, deployed or migrated on live, and nothing on live was written. The only live access was read-only: two queries, the payslip report under task 4.

## Tasks

### 1. Separated-staff rule in fix (a): already there
Commit `e33b177` on `fix/current-role-every-request` (PR #39). When someone is separated, their HR / Accountant / Admin / Super Admin permissions end at once. Until the account is archived they keep only their own payslips (final pay included) and My Profile.
- **Unit tests:** `tests/live-account-guard.test.js`.
- **E2E:** `96-separated-access`. An HR account is separated, then its HR request is refused, while My Payslips and My Profile still work.
- No new PR was needed.

### 2. Process Payroll cleanup test: PR #42
- **Branch:** `test/process-cleanup-own-data`, base: item 3.
- **Cause:** the handoff spec processes Bea's October 16–31 earlier in a full run. Her row was then Final, not Blocked, so the test failed only in the full suite.
- **Fix:** the test creates its own employee (a copy of Bea, same branch, no RFID card), with on-time October attendance and an Incomplete Oct 20. It retires that employee afterwards. No checks changed.
- **Tested:** passes alone, and after `20-payroll-flow`, `57-decided-rules` and `98-handoff-rollover`, the order that broke it.

### 3. Release prepared: PRs open, nothing merged
| Order | PR | Branch | Base |
|---|---|---|---|
| 1 | [#37](https://github.com/punyoz/SACS-PAYROLL/pull/37) item 3, outdated specs | `test/outdated-specs-2026-11-21` | `ehdd` |
| 2 | [#38](https://github.com/punyoz/SACS-PAYROLL/pull/38) Part K wording | `feat/part-k-wording` | #37 |
| 3 | [#39](https://github.com/punyoz/SACS-PAYROLL/pull/39) (a) current role on every request + separation | `fix/current-role-every-request` | #38 |
| 4 | [#40](https://github.com/punyoz/SACS-PAYROLL/pull/40) (b)+(c) hand entry on own schedule; date picker | `fix/hand-entry-schedule-date-picker` | #39 |
| 5 | [#41](https://github.com/punyoz/SACS-PAYROLL/pull/41) (d) Deferred incentives list | `fix/deferred-incentives-list` | #40 |
| 6 | [#42](https://github.com/punyoz/SACS-PAYROLL/pull/42) cleanup test makes its own data | `test/process-cleanup-own-data` | #37 |
| 7 | [#43](https://github.com/punyoz/SACS-PAYROLL/pull/43) payslip PDF/print, two panels | `feat/payslip-two-panel` | #41 |
| 8 | [#44](https://github.com/punyoz/SACS-PAYROLL/pull/44) Part B step 1: overtime requests (+ 125%, old tap approval removed) | `feat/part-b-overtime-requests` | #43 |
| 9 | [#45](https://github.com/punyoz/SACS-PAYROLL/pull/45) ₱0 salary refused; final pay never negative; separated read-only | `fix/zero-salary-final-pay-separated` | #44 |

### 4. Payslip PDF/print: PR #43, waiting for your approval
- **Layout:** A4 portrait, one page. Header (seal, school, branch, PAYSLIP, number, status) with shaded cells for pay period, pay date and pay type, then the employee grid.
- **Two panels:** **Earnings | Deductions side by side**, both totals on one line. Deductions read positive, grouped: attendance, government contributions, tax, loans and advances, other.
- **Net pay box:** Gross − Total deductions (+ Carried to next month) = Net.
- **2nd half:** month total and the monthly tax computation.
- **1st half:** attendance lines only, plus the deferral line.
- **Year to date:** gross, taxable income, tax withheld, SSS, PhilHealth, Pag-IBIG.
- **Footer:** as specified, with Page 1 of 1.
- **Final pay and 13th month** use the same layout.
- **Print** fetches the same PDF.
- **No computation changes.**
- **PNGs at 200%** in `screenshots/2026-11-22-payslip/`: 1st half, 2nd half, final pay, 13th month, print preview (a real Paid payslip from the local stack), long name with large amounts, and deductions above pay.
- **Alignment measurements** (`alignment-measurements.json`), for all 6 cases:
  - 1 page each;
  - 0 overlapping text boxes and 0 text boxes crossing a line (19–45 lines checked per page);
  - amounts in each panel end at one x: spread 0.000 pt, within 0.36 pt of the reference x (limit 0.5).
- **Live report (read-only, 19 non-draft payslips):** `live-payslip-totals.md`. **12 add up; 7 don't**, all data findings, nothing changed:
  - **SACS-EMP-001 / SACS-ACCT-001, 6 payslips** (Oct 1–15, Oct 16–31, Nov 1–15): ₱0 salary, but ₱3,000 or ₱6,000 absence deductions, and net ₱0. The pay was zero, so nothing was actually taken.
  - **PS-202610-0012**, final pay for SACS-006 (separated Oct 21): salary line −₱603.45 and 13th month ₱50.29, so gross −₱553.16, net ₱0. The overpayment isn't shown as recovered.
  - PS-202610-0013 adds up once the new "Carried to next month ₱843.20" term is shown.

### 5. Part B: step 1 of 2 done (PR #44)
- **Done (overtime requests):**
  - filed ahead on the Leave page / My Account;
  - plain-word refusals for the limits, duplicates, the filing window and Part A pay rules;
  - cancel while pending;
  - HR sees the prepared facts and approves or rejects (reason required);
  - pay = the smaller of approved and worked past the employee's own shift end, through database triggers into the table payroll already pays from;
  - a late tap out with no request is flagged **Overtime not filed** and pays nothing;
  - settings are pending policy manual.
- **Screenshots:** `screenshots/2026-11-22-part-b/`.
- **Not done (step 2):**
  - half-day requests (AM/PM; with pay using 0.5 credit, or without pay);
  - "no Half day status" (late / undertime / absent below the minimum);
  - late approval as a next-payslip adjustment in Action needed.

  Half day runs through the leave → attendance trigger; done halfway, it would mark a half day worked as a full leave day. So I stopped at a clean line rather than ship that.

### 5b. Your answers of 2026-11-22 (you were still awake): done, on PRs
- **Overtime 125%** (commit `7ba4038`, added to #44):
  - request overtime on a regular working day pays 125% of the hourly rate, a setting (`requests.overtime_regular_pct`, never below 125); rest days and holidays use the rate table;
  - payroll pays overtime **only from approved requests**;
  - past payslips are stored and unchanged;
  - on live there are **0** older direct approvals, so nothing paid before is affected.
- **Old "approve overtime from late taps" removed** (#44): the Review/Change button, its dialog and `PATCH /api/attendance/overtime` are gone. The Attendance board's Overtime tab is now read-only: it shows the request's state, "Not filed", and any past approval as history.
- **₱0 salary refused** ([#45](https://github.com/punyoz/SACS-PAYROLL/pull/45)): by single process, generate and batch, with a plain message; Process Payroll shows such rows as Blocked.
- **Who SACS-EMP-001 and SACS-ACCT-001 are** (read-only lookup): "Default Employee" (Employee) and "Payroll JM" (Accountant), both Main Branch, created Apr 19 as the original seed logins, `@maxxspace.com` emails, on payroll, Active.
  - "Demo HR One" set their salaries on **Nov 13** (₱24,000 and ₱30,000, effective Nov 1). Their October payslips and the pending Nov 1–15 payslips were made with ₱0.
  - **Nothing changed.** If you want them "not on payroll", say so and I'll show the exact change first.
  - Two other active HR accounts still have ₱0 salary: Jane Marinel Dela Pena Benitez and Nona Guido (known). Payroll will now refuse them until HR sets a salary.
- **Final pay never negative** (#45):
  - **new final pays:** a 1st half above what was earned becomes a "1st half already paid" deduction, and the shortfall is the Overpayment to recover, shown on HR's final-pay list;
  - **PS-202610-0012** (not changed) now displays: Gross ₱50.29 − ₱603.45 + Overpayment to recover ₱553.16 = ₱0.00.
- **Separated employees** (#45): own Timesheet, Attendance, Leave (balances and requests) and dashboard numbers are read-only; new filings are refused. The forms still show; the server refuses a filing with a plain message. Hiding the forms needs the status on the page, which is a small UI follow-up.

### 5c. Half-day requests: not started; plan ready
A half day touches the core of leave and attendance, so I stopped at a clean line rather than half-ship it:
- the database's leave → attendance sync (`attendance_sync_leave`, `leave_requests_sync_attendance`) marks the whole day On Leave;
- `attendance_approved_leave` makes the kiosk **refuse taps** on a leave day, but a half day must accept taps for the worked half;
- `awol_flag_candidates` reads leave;
- 14 app files count leave days: balances, payroll leave days, the forms.

Plan (one PR):
1. Add `leave_requests.half_day` (AM/PM); start = end date required.
2. Count it as 0.5 everywhere through one helper (balances; refused below 0.5 credit).
3. The sync writes a "Half-day leave" day that keeps the taps, and the kiosk accepts taps on it.
4. Payroll: with pay, no deduction and 0.5 credit used; without pay, a deduction at the half-day rate.
5. Without a request: no Half day status; late / undertime minutes, or Absent below the minimum (a setting, default half the shift).
6. A request approved after its cutoff becomes a next-payslip adjustment in Action needed.

### 6. Full browser suite on everything together
This run covers #37–#44's first commit plus #42. Tonight's later commits (#44's overtime-rate commit and #45) were written in a separate worktree while it ran, and were checked by unit tests only. They need one more full run.

**Run 1** (#37–#44 first commit + #42): **did not finish**. Playwright crashed with an internal error ("step id not found", exit 4) after 184 of 230 tests: **168 passed, 8 failed**, the rest skipped by design.
- **6 failures from my overtime form:** page sweep My Leave (HR, Accountant, Employee) and date pickers (HR, Accountant, Employee). The sweep presses every button, so "File overtime request" on an empty form sent a request the server refused (400). **Fixed** in #44 (`b2a8cd0`): the form checks its required fields first, like the leave form.
- **EM-01 / EM-03** (scenarios): "A corrected time cannot be in the future." The test records an 08:00 time-in "today", and the run reached it before 8 AM Manila. It depends on the time of day; the server is right to refuse.
- **Employee Dashboard** (page sweep): "data gone after refresh" right after sign-in. That page wasn't changed tonight; run 2 will show whether it repeats.

**Run 2** (everything: #45 with #44 and its fixes, plus #42): 214 passed, 7 failed, 11 skipped (2.5 h). Fixed and rerun alone (all pass, no check removed or weakened):
- Field alignment HR / Accountant / Employee: the overtime form sat beside its list and its first box started 236px lower; now stacked (#44).
- 96 separated access: the test asked for the timesheet without dates (a correct 400); now passes dates (#45).
- Salary not set: the name is in the form boxes, not text; checks the opened record's email box (#45).
- Process Payroll cleanup: the planted copy of Bea carried her photo (must sit in its owner's folder); now left out (#42).
- Phone Super Admin pages: one 500 from GET /api/payroll/bir-exports (code not touched by any PR); passed on rerun, noted as flaky.
- Rerun found EM-01 (#46) sending only a time in for a past day (correctly refused); now sends both times; EM-01 / EM-03 pass.
- Phone Employee payslip failed only when run alone (needs the payslip earlier specs make); passed in Run 2.
- Employee Dashboard "data gone after refresh" passed in Run 2: flaky, not seen twice.

## Test results
- **Unit (Vitest), worktree with #45:** 1,519 passed, 2 failed, 1 skipped. Both failures (`the kiosk accepts the registered card`, `works normally when no approved leave covers today`) also fail on the base branch. They assume today is a working day, and today is Sunday, Nov 22.
- **Unit (Vitest), earlier:** 1,515 passed, 1 skipped (the live report, which runs only with its input file). That was the run before the last wording fix; the Part B rules file was rerun afterwards, 10/10.
- **SQL scenarios:**
  - `hand-entry-own-schedule-scenarios.sql`: 7 checks passed;
  - `overtime-request-scenarios.sql`: all passed (rolled back).
- **E2E (single specs):**
  - `99-process-page-cleanup`: alone, and after the specs that broke it;
  - `99-payslip-print`: after `20-payroll-flow`;
  - `99-part-b-overtime`: 2/2.
- **Handoff spec soft checks:** 8 FAIL in its own log (the spec itself passes), in both the earlier full run and tonight's. The loan it files starts with the Oct 16–31 payslip, which the server now refuses because today is past it ("must be this month's 16–end payslip or a later one"). The loan and HR-breakdown checks after it fail as a knock-on. A date-dependent test; not fixed tonight.

## Decisions I made
1. **Stacked PRs.** Each PR's base is the one before it, so every diff shows only its own change. GitHub doesn't delete merged branches here (`delete_branch_on_merge` is off), so before merging each next PR, change its base to `ehdd` (or delete the merged branch and GitHub retargets it).
2. **#42 sits on item 3**, because it uses item 3's retire helper.
3. **Payslip: two panels, as you wrote.** The image's style (shaded header cells, total bars) was used inside that layout.
4. **Two existing payslip PDF checks updated to the new spec, not removed:** "deductions show −₱" is now "deductions show positive, and −₱ does not appear"; "all amounts end at one x" is now "amounts end at one x per panel". Every other check is unchanged.
5. **Screen money format kept as "₱ 1,475.00"** (app-wide, with a space). The PDF writes "₱1,475.00". The new test compares them with the space removed. Changing the app-wide format was out of scope.
6. **Deductions above pay:** the net equation shows "+ Carried to next month" from the stored carry, so the payslip adds up without any computation change.
7. **13th month slip:** built on the same layout and tested, but there's **no download button yet** (no route or button was added).
8. **Older semi-monthly payslips without per-line figures** keep their old one-column layout inside the new header and net box. None exist on live; all 19 have line figures.
9. **Part B overtime premium:** decided by you on 2026-11-22: 125% on regular days, a setting (done).
10. **Part B routes:** employees and staff file through `/api/me/overtime-requests` (My Account permission), because the proxy treats PATCH (cancel) as "update", which employees don't have for leave. HR decides through `/api/hr/overtime-requests`. Both new routes are mapped in the proxy.
11. **Part B step 2 deferred**, for the half-day reason above.
12. **The old "approve overtime from late taps"**: removed on your decision; the tab is read-only history.
13. **`body.json`** in the repo root was mine (written by my read-only live query script). Deleted.

## What needs your yes, in order
0. New since you went to bed: #44 now includes the overtime-rate commit (`7ba4038`), and #45 has the ₱0 salary, final pay and separated rules.
1. Merge #37 → #38 → #39 → #40 → #41 → #42 (release checklist below).
2. Then #43 (payslip), after you look at the PNGs.
3. Then #44 (Part B step 1). It needs migration `20261122010000` on live.
4. Decisions:
   - whether to set SACS-EMP-001 / SACS-ACCT-001 "not on payroll" (I'll show the change first);
   - Part B step 2 (half day) as planned in 5c.

## Release checklist (for #37–#42)
1. **Check:** all 6 PRs open, CI (if any) green, local full suite as reported above.
2. **Merge in order.** For each PR: set its base to `ehdd` → merge (merge commit) → confirm `ehdd` moved.
   - #37 item 3
   - #38 Part K
   - #39 (a)
   - #40 (b)+(c)
   - #41 (d)
   - #42 cleanup test (test-only)
3. **Back up live before the migration:**
   - `npm run db:backup` (writes `backups/<date>/`);
   - `node docs/reports/storage-backup.mjs <same folder>` (the storage files; copied here from my scratchpad, not in the repo);
   - keep the Nov 20 backup.
4. **Migration `20261121020000_hand_entry_own_schedule`:**
   - apply through the Management API;
   - add its `supabase_migrations.schema_migrations` row (keep history row 20261018032608, new rows after it);
   - check: live count 170 = local files through #40.
5. **Deploy:** the Vercel build from `ehdd` → READY.
6. **Live page check, signed out:** `/login` loads, `/api/health` is 200, and every portal redirects to `/login`.
7. **Live page check, signed in (you):**
   - an HR hand entry on a weekend scheduled day is accepted;
   - re-clicking a picked date keeps it;
   - the Deferred incentives list;
   - "Category" columns; "Pay on hold" card filter;
   - a role change takes effect on the next request.
8. **Afterwards:** #43 and #44 as their own steps. #44 needs `20261122010000` (backup first, same way).

## Anything that worried me
- **The ₱0-salary accounts** (SACS-EMP-001, SACS-ACCT-001) get absence deductions every cutoff. That's harmless for pay at ₱0, but it shows on their payslips as deductions that don't add up.
- **The handoff spec's 8 soft check failures** are date-dependent and will stay red in its own log until the spec's loan dates move with the calendar.
- **PowerShell editing mangled ₱ characters in one file once tonight.** It was caught and fixed before commit (diff checked), and I've stopped editing files that way.
