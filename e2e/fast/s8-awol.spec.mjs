// Scenario 8: AWOL on the clock. HR adds two employees with cards (UI). The
// clock: their cards are dated two weeks back (the only time shift; the
// database's own jobs read NOW()), then the nightly jobs run with their date
// parameter: day close -> automatic case + 1st notice.
//   Odessa replies from My Notices -> the automation stops -> HR closes it.
//   Quintin never replies -> ready for decision -> HR separates -> separated on
//   the date -> the Accountant computes final pay (unused leave line) -> HR approves.
import { test, expect } from "@playwright/test";
import { db, psql, rows } from "../support/db.mjs";
import { pickDate } from "../support/flow.mjs";
import { addEmployee, registerCard } from "./forms.mjs";
import { choose, expectNoServerErrors, go, main, manilaDay, open, people, person, settle } from "./lib.mjs";
import { proofFile } from "./proof.mjs";

test.describe.configure({ mode: "serial" });
const TODAY = manilaDay(0);
const kase = async (key) => (await rows(db().from("employee_awol_cases").select("*").eq("employee_id", person(key).id).order("created_at", { ascending: false })))[0];
const job = (sql) => psql(`select ${sql};`);

async function hrRow(hr, key) {
  await go(hr, "/hr", "hr-awol");
  const row = main(hr).getByRole("row").filter({ hasText: new RegExp(person(key).short, "i") }).first();
  await expect(row).toBeVisible();
  return row;
}
async function presetIn(page, dialog, id) {
  await dialog.locator(`#${id}-preset`).click();
  await page.getByRole("option").filter({ hasNotText: /^Other/ }).first().click();
}

test("8a. two employees with cards; the nightly jobs open an automatic case and send the 1st notice", async ({ browser }) => {
  const hr = await open(browser, "hr", "hr-employees");
  for (const [key, first] of [["awolReply", "Odessa"], ["awolGone", "Quintin"]]) {
    if (!people()[key]?.id) await addEmployee(hr, { key, role: "Employee", first, type: "Non-Teaching", position: /^Registrar Staff$/, status: "Regular", salary: "20000", dob: "1990-04-11" });
  }
  await go(hr, "/hr", "hr-rfid-cards");
  for (const key of ["awolReply", "awolGone"]) await registerCard(hr, key);
  if (!(await kase("awolReply")) || !(await kase("awolGone"))) {
    // The clock: cards in use for two weeks; the days before today closed; the AWOL job for yesterday.
    const ids = ["awolReply", "awolGone"].map((k) => `'${person(k).id}'`).join(",");
    psql(`begin; select set_config('sacs.rfid_flow', 'on', true); update rfid_cards set registered_at = registered_at - interval '14 days' where employee_id in (${ids}); commit;`);
    job(`attendance_close_days('${manilaDay(-14)}', '${manilaDay(-1)}')`);
    job(`awol_flag_candidates('${manilaDay(-1)}')`);
  }
  for (const key of ["awolReply", "awolGone"]) {
    const c = await kase(key);
    expect(c, `${key}: a case`).toBeTruthy();
    expect(c.auto_flagged).toBe(true);
    if (c.stage === "flagged") {
      // A guard failed: HR reviews and proceeds (sends the 1st notice) on the screen.
      const row = await hrRow(hr, key);
      await row.getByTestId("awol-proceed").click();
      const d = hr.getByRole("dialog");
      await d.getByRole("button", { name: "Save" }).click();
      await expect(d).toBeHidden();
    }
    expect((await kase(key)).first_notice_sent_on, "the 1st notice went out").toBeTruthy();
  }
  expectNoServerErrors();
});

test("8b. Odessa replies from My Notices; the automation stops; HR closes the case with a preset", async ({ browser }) => {
  const id = person("awolReply").id;
  if (!(await kase("awolReply")).employee_reply) {
    const emp = await open(browser, "awolReply", "emp-dash");
    const banner = main(emp).getByTestId("awol-banner");
    await expect(banner).toContainText("You have an attendance notice.");
    await banner.getByRole("button", { name: "Open My Notices" }).click();
    const form = main(emp).getByTestId("awol-reply-form");
    await form.getByRole("combobox").first().click();
    await emp.getByRole("option", { name: "Illness / medical" }).click();
    await form.locator("textarea").fill("I was confined at the hospital; the medical certificate is attached.");
    await form.locator('input[type="file"]').setInputFiles(proofFile());
    await form.getByRole("button", { name: "Send reply" }).click();
    await expect(main(emp).getByTestId("reply-received")).toContainText("Your reply was received on");
  }
  job(`awol_daily_review('${TODAY}')`);
  expect((await kase("awolReply")).automation).toBe("response");
  if ((await kase("awolReply")).stage !== "closed") {
    const hr = await open(browser, "hr");
    const row = await hrRow(hr, "awolReply");
    await row.getByRole("button", { name: /^More for / }).click();
    await hr.getByRole("menuitem", { name: "Close" }).click();
    const d = hr.getByRole("dialog");
    await choose(hr, d.locator("#hr-awol-outcome"), "Excused by leave");
    await presetIn(hr, d, "hr-awol-remark");
    await d.getByRole("button", { name: "Save" }).click();
    await expect(d).toBeHidden();
  }
  const c = await kase("awolReply");
  expect(c.stage).toBe("closed");
  expect((await rows(db().from("notifications").select("kind").eq("recipient_id", id).eq("kind", "awol_decision"))).length, "the employee hears HR's decision").toBeGreaterThan(0);
  expectNoServerErrors();
});

test("8c. Quintin never replies: ready for decision; HR separates; separated on the date; final pay with unused leave; HR approves", async ({ browser }) => {
  let c = await kase("awolGone");
  if (c.stage === "first_notice") {
    job(`awol_daily_review('${manilaDay(Math.round((Date.parse(c.first_notice_reply_by) - Date.parse(TODAY)) / 864e5) + 1)}')`);
    expect((await kase("awolGone")).stage).toBe("for_decision");
  }
  const hr = await open(browser, "hr");
  if ((await kase("awolGone")).stage === "for_decision") {
    const row = await hrRow(hr, "awolGone");
    await row.getByTestId("awol-separate").click();
    const d = hr.getByRole("dialog");
    await presetIn(hr, d, "hr-awol-sep");
    await d.getByRole("button", { name: "Save" }).click();
    await expect(d).toBeHidden();
  }
  c = await kase("awolGone");
  if (c.stage === "second_notice") {
    expect(c.separation_scheduled_on, "the notice of separation sets the date").toBeTruthy();
    job(`awol_daily_review('${c.separation_scheduled_on}')`);
  }
  c = await kase("awolGone");
  expect(c.outcome).toBe("separated");
  const [p] = await rows(db().from("profiles").select("employee_status,rfid_uid").eq("id", person("awolGone").id));
  expect(p.employee_status).toBe("Separated");
  expect(p.rfid_uid, "card deactivated").toBeNull();

  const fp = async () => (await rows(db().from("payroll_final_pay_submissions").select("status").eq("employee_id", person("awolGone").id).order("created_at", { ascending: false })))[0];
  if (!(await fp())) {
    const acct = await open(browser, "acct", "ac-final-pay");
    const row = main(acct).getByRole("row").filter({ hasText: /Quintin/i }).first();
    await row.getByRole("button", { name: /Compute final pay/ }).click();
    await expect(main(acct).getByTestId("final-pay-summary")).toBeVisible({ timeout: 20000 });
    await expect(main(acct).getByTestId("leave-conversion")).toContainText(/unused day/);
    // The clock put the separation in the future; the release is on or after it.
    await pickDate(acct, main(acct).locator("#fp-release"), (await kase("awolGone")).separation_effective);
    await main(acct).getByTestId("generate-final-pay").click();
    const saved = acct.waitForResponse((r) => r.url().includes("/api/accountant/final-pay") && r.request().method() === "POST");
    await acct.getByRole("alertdialog").getByRole("button", { name: "Submit for HR approval" }).click();
    const res = await saved;
    expect(res.ok(), `final pay saved: ${await res.text()}`).toBe(true);
    await expect.poll(async () => (await fp())?.status).toBe("pending");
  }
  if ((await fp()).status === "pending") {
    await go(hr, "/hr", "hr-final-pay-approvals");
    const card = main(hr).getByTestId("final-pay-approval").filter({ hasText: /Quintin/i }).first();
    await expect(card.getByTestId("leave-conversion")).toBeVisible();
    await card.getByTestId("fp-approve").click();
    const d = hr.getByRole("dialog");
    await presetIn(hr, d, "fp-remark");
    await d.getByTestId("fp-confirm-approve").click();
    await expect(d).toBeHidden();
  }
  expect((await fp()).status).toBe("approved");
  expectNoServerErrors();
});
