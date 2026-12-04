# Fast UI end-to-end run (2026-12-04)

Every main function through the screens, like a user (typing and clicking only; the one
exception is the bootstrap Super Admin in `global-setup.mjs`). LOCAL stack only, on a
restored copy of live.

    node scripts/backup/backup-db.mjs                        # read-only on live: backups/<dir>
    bash e2e/fast/restore/restore-local.sh backups/<dir>     # local DB = live data
    rm -rf test-results/fast                                 # new people for a new run
    npx playwright test -c playwright.fast.config.mjs        # builds + serves on :3102

Order (projects): s1 accounts -> s2 attendance, s3 requests, s5a substitution (parallel)
-> s4 payroll -> s5b, s6-s10 (parallel). Each spec skips what is already done, so a
failed scenario reruns alone: `--project=p2 --no-deps e2e/fast/s8-awol.spec.mjs`.

The clock: the browser uses `page.clock`; the database's nightly jobs take a date
(`attendance_close_days`, `awol_flag_candidates`, `awol_daily_review`,
`employee_probation_regularize_run`). Two shifts stand in for elapsed time: AWOL cards
dated two weeks back, and the probation credits for 2028/2029 read with the app's own rule
(the server reads its own clock).
