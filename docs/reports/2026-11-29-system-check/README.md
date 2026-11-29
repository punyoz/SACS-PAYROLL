# Full system check, Part 1 (2026-11-28 / 29)

Branch `fix/system-check-2026-11-28` (not merged, not deployed). Local stack only for the browser runs; live checks were read-only.

## Runs

| Run | Result |
|---|---|
| Full browser suite (310 tests, 4.0 h) | 233 passed, 65 failed (30 = layout sweep findings, 35 triaged below), 9 skipped |
| Rerun of the 35 on a fresh database | 28 passed; the rest order- or clock-dependent, rerun with their prerequisites |
| Second / third pass (prerequisites in order, fixed tests) | all passed; the two RFID tap tests (clock-dependent: taps refused > 3 h before the 08:00 shift) passed at 05:05 (2 / 2) |
| Changed pages + Escape + phone toolbar, after fixes | 20 / 20 passed |
| Smoke suite | 17 / 17 passed |
| Unit tests | 1713 passed |
| Layout sweep (every role, every page; 1366 / 1920 / 390 px; light / dark; sidebar open / collapsed) | before → after below |

## Layout sweep, before → after (finding count over all pages and states)

| Rule | Before | After (full after-sweep) | After the last fixes (re-swept roles) |
|---|---|---|---|
| Money not right-aligned | 828 | 0 | 0 |
| Cut-off text | 562* | 2 | 0 (Process Payroll subtitle on phones, fixed; Accountant re-swept) |
| Raw ISO dates on screen | 54 | 12 | 12, all one typed change-log reason ("decision 2026-10-26"), not a date field |
| Tables over 10 rows | 50 | 26 | only the SSS salary credit table (by design); Admin attendance and the rate editor fixed and re-swept |
| Filter bars: heights / one line / dropdown width | 0 | 0 | 0 |
| Horizontal page scroll, tab-bar arrows, text under the sidebar | 0 | 0 | 0 |
| Empty columns | 190 | 194 | test data (Sunday, no taps, no contact numbers) |

\* most were the hidden screen-reader copy of animated numbers (false positive, rule fixed); the real one was the phone holiday list.

## Problems found

| # | Page | Role | Screen | What was wrong | Severity | Fixed |
|---|---|---|---|---|---|---|
| 1 | RFID > Report an issue | Admin | all | Form offered "Lost card" / "Broken card" (wanted: RFID Cards › Lost / Replace) | minor | yes (b82b034): Reader not working / Other only; API refuses lost/broken; old reports keep labels |
| 2 | Attendance boards (SA Attendance Records, Admin Branch Attendance, HR Attendance, Accountant View Attendance), Preset Remarks, Payroll Reports, Government Rates, payroll rate editor, Admin monthly tables, RFID card history | all | all | 12 / 20 / 25 rows or no paging (want 10) | cosmetic | yes (3caf447, 694fb24); 25 / 50 still in the Rows menu |
| 3 | RFID Cards › card history "Effective" | SA, Admin, HR | all | "2026-11-28"; fallback took the UTC day (an event before 08:00 Manila showed the day before) | minor | yes (a28d9b0) |
| 4 | My Timesheet › Date | Employee, HR, Accountant | all | "2026-11-16" | minor | yes (7a60ba8); Copy / Excel keep 2026-11-16 so spreadsheets sort |
| 5 | User Management › Date hired | HR | all | "2025-06-01" | minor | yes (7a60ba8) |
| 6 | Government Rates (rates, SSS salary credit) | HR, Accountant | all | money left-aligned | cosmetic | yes (7a60ba8) |
| 7 | Dashboard › Upcoming holidays | SA, Admin | 390 px | holiday names cut off with no way to read them | cosmetic | yes (7a60ba8): names wrap |
| 7b | Process Payroll › employee subtitle (ID · type · status) | Accountant | 390 px | cut off with no way to read it | cosmetic | yes: wraps; long names show in full on hover |
| 8 | Approval pages' filter bars | HR, Admin | all | not tagged as the shared filter bar, so the alignment checks skipped them (no visible change) | cosmetic | yes (c6fbd98) |
| 9 | HR Dashboard › "Total employees" | HR | all | card counts the HR officer viewing it (decision 2026-11-19, so Present + Absent add up); its link opens User Management, which did not list them: card 5, list 4 | minor | yes (owner 2026-11-29): User Management lists the signed-in HR officer too, read-only ("Your account", no Edit / Salary; the server still refuses edits to one's own record). Linking to today's attendance board was tried and dropped: empty on weekends and holidays |

Not changed, by design: SSS salary credit table (61 rows in its own scroll box: a lookup table); Tenure Pay Protection's two Save buttons (one per school-break box); one Grant button per row on phones; "decision 2026-10-26" (text typed in a change reason).

Screenshots: `*-before.png` / `*-after.png` in this folder (fixes 2 – 7). All pages: `screenshots/2026-11-28-layout/before|after/` (local).

## Checked, no problem

- **Escape in a date picker**: closes only the calendar; the dialog / date-range box stays open and typed text and picked dates stay (new test `99-date-picker-escape-2026-11-29`, dialog + filter bar). No fix needed.
- **License expiry**: saves and shows the same day after reopening for a normal employee on a fresh database (the test now checks the save response itself). The earlier refusal came from test data left by another test.
- **Live data (read-only)**: every payslip net = gross − deductions to the centavo; run totals = their payslips; no negative nets, no duplicate payslips; no time-out before time-in, no duplicate attendance days, statuses match taps; loan balances = payable − repayments; no leave pool overdrawn (22 / 22); no junk names.
- **Scheduled jobs (live)**: 13 pg_cron jobs, 0 failed runs in 14 days.
- **Permissions**: API matrix, portal access, no self-approval and branch scope tests pass.

## Test problems fixed (no check removed)

Tests behind later features: timesheet has no Generate button; RFID tap counts in the period whose attendance window holds today; final pay waits for HR approval; no amounts in notifications; Testing mode badge on Process Payroll; Admin leave page uses the shared filter bar; Perfect Attendance retired (now asserts ₱0 and nothing to HR). Tests that broke later tests: year-end tax left Ana Separated (now restored); CSV backup left Bea named "=1+1" when its setup failed (now restored); the incentive test created a second "Bea Reyes" (own name now). Date-picker test pressed Escape on the wrong layer; license test passed even when the save failed (now stricter).

## End-of-defense items (live, nothing changed)

- Demo tap cron: **on until 2026-12-04** (extended 2026-11-28 for the redefense); stops by itself after that.
- Nov 27 recompute: ran once (15 / 15), marked done; its weekly Thursday cron now only answers "skipped".
- Testing mode: **ON** (window not enforced) since 2026-11-06, no expiry. Owner 2026-11-29: keep it ON until after the Dec 4 redefense.

> **Reminder: turn Testing mode OFF before real school use** (Super Admin › Payroll › Processing window enforcement), so the attendance window and payroll cut-offs are enforced again.
