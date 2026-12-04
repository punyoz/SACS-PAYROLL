// Scenario 4: payroll. The Accountant processes Main Branch's 2nd half
// (November 16-30) and 1st half (December 1-15: today's taps and Diego's
// approved sick leave), processes each again (no duplicates), submits; HR
// approves; Diego sees his payslips and the PDF adds up, with the leave with
// pay in Earnings; tax is withheld on the 2nd half only.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { pdfText } from "../support/pdf-text.mjs";
import { db, rows } from "../support/db.mjs";
import { FAST_DIR, expectNoServerErrors, go, hrDecidesAdjustments, main, open, person, settle } from "./lib.mjs";

test.describe.configure({ mode: "serial" });
const BRANCH = "Main Branch";
const NOV1 = "November 1-15, 2026"; // the new hires' supplemental run (the branch's run was approved before they existed)
const SECOND = "November 16-30, 2026";
const FIRST = "December 1-15, 2026";
const PERIODS = [NOV1, SECOND, FIRST];
const branchId = async () => (await rows(db().from("branches").select("id").eq("name", BRANCH).single())).id;
const run = async (period) => (await rows(db().from("payroll_runs").select("id,status,created_at").eq("branch_id", await branchId()).eq("period_label", period).order("created_at", { ascending: false }).limit(1)))[0] || null;
const entries = async (key, period) => rows(db().from("payroll_entries").select("id,status,gross_pay,net_pay,withholding_tax").eq("employee_id", person(key).id).eq("pay_period", period));
const money = (s) => Number(String(s).replace(/[₱,\s]/g, ""));
const mine = ["faculty", "head", "staff", "csv"]; // not Paula: an Accountant never processes her own payslip (by design)

for (const period of PERIODS) {
  test(`4a. Accountant processes ${period}, reprocesses Diego (no duplicate) and submits it to HR`, async ({ browser }) => {
    test.setTimeout(4 * 60 * 1000);
    const done = (await entries("head", period)).length && ["pending", "approved"].includes((await run(period))?.status) && (await run(period)).created_at > (await rows(db().from("profiles").select("created_at").eq("id", person("head").id).single())).created_at;
    test.skip(Boolean(done), "already submitted");
    // A run goes to HR only when HR has decided the incentives filed for it (the live copy has one waiting).
    await hrDecidesAdjustments(await open(browser, "hr"));
    const page = await open(browser, "acct");
    await go(page, "/accountant", `ac-process&period=${encodeURIComponent(period)}`);
    const all = main(page).getByTestId("process-all");
    if (await all.isEnabled()) {
      await all.click();
      await page.locator('[role="alertdialog"]:visible, [role="dialog"]:visible').last().getByRole("button", { name: "Process payroll", exact: true }).click();
      await expect(page.getByText(/Payroll processed for \d+ employee|Processed \d+ payslip/).first()).toBeVisible({ timeout: 60000 });
      await settle(page);
    }
    for (const key of mine) expect(await entries(key, period), `${person(key).short}: one ${period} payslip`).toHaveLength(1);
    await go(page, "/accountant", `ac-process&period=${encodeURIComponent(period)}`);
    // Bug 1 (2026-12-04): her own row was "Ready" and counted in Process all, then skipped; now blocked, with why.
    await main(page).getByRole("searchbox", { name: "Search employees" }).fill(person("acct").short);
    const own = main(page).getByTestId("batch-status").first();
    await expect(own).toHaveAttribute("data-status", /^(blocked|first_half)$/); // never "ready"
    await own.getByRole("button", { name: /: why$/ }).click();
    await expect(page.getByTestId("batch-blocked-reason")).toContainText("Your own payslip: another Accountant of your branch processes it.");
    await page.keyboard.press("Escape");
    await main(page).getByRole("searchbox", { name: "Search employees" }).fill("Diego");
    await main(page).getByRole("button", { name: `More actions for ${person("head").name}` }).first().click();
    await page.getByRole("menuitem", { name: "Reprocess" }).click();
    await page.locator('[role="alertdialog"]:visible').getByRole("button", { name: "Reprocess" }).click();
    await expect(page.getByText(/Generating .* payslip/).first()).toBeHidden({ timeout: 30000 });
    expect(await entries("head", period), "reprocessing makes no duplicate").toHaveLength(1);
    const list = await rows(db().from("payroll_entries").select("employee_id").eq("pay_period", period).eq("branch_id", await branchId()));
    expect(new Set(list.map((e) => e.employee_id)).size, "one payslip per person in the branch").toBe(list.length);

    // A payslip HR's later decision changed is recomputed before the run goes to HR.
    const recomputeList = `ac-process&period=${encodeURIComponent(period)}&batch=recompute`;
    await go(page, "/accountant", recomputeList);
    for (let i = 0; i < 10 && (await main(page).getByTestId("batch-recompute").count()); i += 1) {
      await main(page).getByTestId("batch-recompute").first().click();
      await expect(page.getByText(/Generating .* payslip/).first()).toBeHidden({ timeout: 30000 });
      await go(page, "/accountant", recomputeList);
    }
    await go(page, "/accountant", `ac-process&period=${encodeURIComponent(period)}`);
    const submitRun = async () => {
      // The run card's own Recompute (a 2nd half whose 1st half changed), until none is left.
      for (let i = 0; i < 10; i += 1) {
        const again = main(page).getByRole("button", { name: "Recompute", exact: true }).first();
        if (!(await again.count())) break;
        await again.click();
        await expect(page.getByText(/Generating .* payslip|Recomputing/).first()).toBeHidden({ timeout: 30000 });
        await settle(page);
      }
      const leftOut = main(page).getByRole("button", { name: /^Left out/ }).first();
      if ((await leftOut.count()) && (await leftOut.getAttribute("aria-expanded")) === "false") await leftOut.click();
      const ack = main(page).locator('[id^="ex-ack-"]');
      if (await ack.count()) await ack.first().check();
      const answer = page.waitForResponse((r) => r.url().includes("/api/accountant/payroll-runs") && r.request().method() === "PATCH");
      await main(page).getByRole("button", { name: /^(Submit for HR Approval|Submit supplemental run \d+)$/ }).first().click();
      await page.locator('[role="alertdialog"]:visible, [role="dialog"]:visible').last().getByRole("button", { name: "Submit for HR Approval" }).click();
      return (await answer).json();
    };
    let result = await submitRun();
    // Refused for a payslip HR's incentive decision changed: the page names it; Reprocess it (row menu), submit again.
    for (const who of result.incentives_recompute || []) {
      const name = who.replace(/ \(.*$/, "");
      await expect(main(page).getByText(/Recompute first/).first(), "the page says why").toBeVisible();
      await main(page).getByRole("searchbox", { name: "Search employees" }).fill(name);
      await main(page).getByRole("button", { name: `More actions for ${name}` }).first().click();
      await page.getByRole("menuitem", { name: "Reprocess" }).click();
      await page.locator('[role="alertdialog"]:visible').getByRole("button", { name: "Reprocess" }).click();
      await expect(page.getByText(/Generating .* payslip/).first()).toBeHidden({ timeout: 30000 });
    }
    if (result.incentives_recompute?.length) {
      await go(page, "/accountant", `ac-process&period=${encodeURIComponent(period)}`);
      result = await submitRun();
    }
    await expect.poll(async () => (await run(period))?.status).toBe("pending");
    expectNoServerErrors();
  });
}

test("4b. HR approves both runs", async ({ browser }) => {
  const page = await open(browser, "hr", "hr-payroll-approval");
  for (const period of PERIODS) {
    if ((await run(period)).status === "approved") continue;
    await page.getByRole("tab", { name: /Pending HR approval/ }).click();
    await settle(page);
    await main(page).locator("tr", { hasText: period }).filter({ hasText: BRANCH }).first().getByRole("button", { name: "Review" }).click();
    await settle(page);
    await main(page).getByRole("button", { name: "Approve", exact: true }).click();
    await page.locator("#pa-remark-preset").click();
    await page.getByRole("option").filter({ hasNotText: /^Other/ }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 30000 });
    await expect.poll(async () => (await run(period)).status).toBe("approved");
    await go(page, "/hr", "hr-payroll-approval");
  }
  expectNoServerErrors();
});

test("4c. Diego sees both payslips; the PDF adds up; leave with pay in Earnings; tax on the 2nd half only", async ({ browser }) => {
  const page = await open(browser, "head", "emp-payslips");
  const texts = {};
  for (const period of [FIRST, SECOND]) {
    const row = main(page).getByRole("row").filter({ hasText: period.split(",")[0] }).first();
    if (!(await row.getByRole("button", { name: "Showing" }).count())) await row.getByRole("button", { name: "View" }).click();
    const download = page.waitForEvent("download");
    await main(page).getByRole("button", { name: "Download PDF" }).click();
    const file = join(FAST_DIR, `payslip-${period.replace(/\W+/g, "-")}.pdf`);
    await (await download).saveAs(file);
    texts[period] = await pdfText(readFileSync(file));
    writeFileSync(`${file}.txt`, texts[period]);
  }
  const [dec] = await entries("head", FIRST);
  const [nov] = await entries("head", SECOND);
  expect(texts[FIRST]).toMatch(/Sick Leave|Leave with pay|Paid leave/i);
  expect(Number(dec.withholding_tax || 0), "no tax on the 1st half").toBe(0);
  for (const [period, e] of [[FIRST, dec], [SECOND, nov]]) {
    const t = texts[period];
    const gross = money(t.match(/Gross (?:pay|earnings)[^\d₱]*₱?\s*([\d,]+\.\d\d)/i)?.[1]);
    const ded = money(t.match(/Total deductions[^\d₱]*₱?\s*([\d,]+\.\d\d)/i)?.[1]);
    const net = money(t.match(/Net pay[^\d₱]*₱?\s*([\d,]+\.\d\d)/i)?.[1]);
    expect(Math.round((gross - ded) * 100), `${period}: gross - deductions = net`).toBe(Math.round(net * 100));
    expect(net).toBeCloseTo(Number(e.net_pay), 2);
  }
  expectNoServerErrors();
});

test("4d. tax is withheld on the 2nd half only (a taxed employee's November halves, the Accountant's PDF)", async ({ browser }) => {
  const page = await open(browser, "acct");
  const [taxed] = await rows(db().from("payroll_entries").select("id,employee_id,employee_name,withholding_tax").eq("pay_period", SECOND).eq("branch_id", await branchId()).gt("withholding_tax", 0).limit(1));
  expect(taxed, "someone in the branch is taxed on the 2nd half").toBeTruthy();
  const [first] = await rows(db().from("payroll_entries").select("withholding_tax").eq("pay_period", NOV1).eq("employee_id", taxed.employee_id));
  expect(Number(first.withholding_tax), `${taxed.employee_name}: no tax on the 1st half`).toBe(0);
  const res = await page.request.get(`/api/accountant/payroll?format=pdf&entry_id=${taxed.id}`);
  expect(res.status()).toBe(200);
  const text = await pdfText(await res.body());
  expect(text).toMatch(/Monthly tax computation/);
  expect(money(text.match(/Withholding tax ₱([\d,]+\.\d\d)/)?.[1])).toBeCloseTo(Number(taxed.withholding_tax), 2);
});
