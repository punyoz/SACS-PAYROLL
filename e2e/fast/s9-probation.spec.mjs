// Scenario 9: probation on the clock. Fiona (Teaching, Probationary, hired
// 2025-06-02) completes 3 years on 2028-06-02: the nightly job, run for that
// date, makes her Regular; she is told; her leave credits go from 3 to 5.
import { test, expect } from "@playwright/test";
import { db, psql, rows } from "../support/db.mjs";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAST_DIR, expectNoServerErrors, main, open, person } from "./lib.mjs";

test("9. a Faculty becomes Regular after 3 years; credits 3 -> 5", async ({ browser }) => {
  const id = person("faculty").id;
  const status = async () => (await rows(db().from("profiles").select("employment_status").eq("id", id)))[0].employment_status;
  if ((await status()) === "Probationary") {
    expect(psql(`select employee_probation_end('${id}');`)).toBe("2028-06-02");
    psql("select employee_probation_regularize_run('2028-06-01');");
    expect(await status(), "not a day early").toBe("Probationary");
    psql("select employee_probation_regularize_run('2028-06-02');");
  }
  expect(await status()).toBe("Regular");
  const told = await rows(db().from("notifications").select("title").eq("recipient_id", id).eq("kind", "regularized"));
  expect(told.map((n) => n.title)).toContain("You are now Regular");

  // On the screen (server clock = 2026): still 3; she earns the Regular rule only from 2028-06-02.
  const fiona = await open(browser, "faculty", "emp-leave");
  await expect(main(fiona).getByTestId("leave-credits")).toContainText(/of 3(\.0)? days?/);
  // The years ahead, from her stored history with the app's own rule (the server reads its own clock).
  // The app's rule module (no imports) as ESM: the repo's .js files are CommonJS to Node.
  const copy = join(FAST_DIR, "classification.mjs");
  copyFileSync("src/lib/employees/classification.js", copy);
  const { leaveEntitlement } = await import(pathToFileURL(copy).href);
  const [profile] = await rows(db().from("profiles").select("*").eq("id", id));
  const changes = await rows(db().from("employee_classification_changes").select("*").eq("employee_id", id).is("cancelled_at", null));
  const rules = await rows(db().from("leave_credit_rules").select("*"));
  const days = (year) => Object.values(leaveEntitlement({ rules, current: profile, changes, year, dateHired: profile.date_hired, separatedOn: profile.separated_on }))[0].days;
  expect([days(2026), days(2028), days(2029)], "credits: 2026, 2028 (Regular from Jun 2), 2029").toEqual([3, 4, 5]);
  expectNoServerErrors();
});
