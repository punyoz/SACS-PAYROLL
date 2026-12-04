// BEFORE / AFTER screenshots for the panel revisions (2026-12-04). No assertions about the
// rules (99-panel-revisions-2026-12-04 checks them): it opens the same screens on the old code
// (run from an ehdd worktree, PANEL_PHASE=before) and on the new code (PANEL_PHASE=after).
//
//   $env:PANEL_PHASE="after"; $env:E2E_HEADLESS=1; $env:E2E_SLOWMO=0; npx playwright test e2e/specs/99-panel-shots-2026-12-04.spec.mjs --project=desktop
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "../support/test.mjs";
import { as } from "../support/auth.mjs";
import { main, settle } from "../support/portal.mjs";
import { choose, manilaDay, newRequest, pickDate } from "../support/flow.mjs";

test.describe.configure({ mode: "serial" });

const PHASE = process.env.PANEL_PHASE || "after";
const OUT = join(process.cwd(), "screenshots", "2026-12-04-panel", PHASE);
mkdirSync(OUT, { recursive: true });
const shot = (page, name, opts = {}) => page.screenshot({ path: join(OUT, `${name}.png`), ...opts });
// A screen that differs between the versions must never stop the run.
const tryStep = async (name, fn) => { try { await fn(); } catch (e) { console.log(`[${PHASE}] ${name}: ${String(e.message).split("\n")[0]}`); } };
const stamp = String(Date.now()).slice(-6);

test(`${PHASE}: HR > Add employee (status, position, relationship, create)`, async ({ page }) => {
  await as(page, "hr", "hr-employees");
  await settle(page);
  await main(page).getByRole("button", { name: "Add employee" }).click();
  const dialog = page.getByRole("dialog").first();
  await dialog.waitFor();
  const f = (key) => dialog.locator(`#emp-form-${key}`);

  await shot(page, "00-add-employee-dialog");
  await tryStep("fill", async () => {
    await f("first_name").fill("Panel");
    await f("last_name").fill(`Check${stamp.replace(/\d/g, (d) => "abcdefghij"[d])}`);
    await f("email").fill(`panel.${stamp}@e2e.test`);
    if (await f("branch_id").isVisible().catch(() => false)) { await f("branch_id").click(); await page.getByRole("option").first().click(); }
    await pickDate(page, f("date_of_birth"), "1990-05-01");
    await choose(page, f("sex"), "Female");
    await choose(page, f("civil_status"), "Single");
    await choose(page, f("employee_type"), "Teaching");
  });

  await tryStep("status dropdown", async () => {
    await f("employment_status").click();
    await page.waitForTimeout(300);
    await shot(page, "02-status-dropdown");
    await page.getByRole("option", { name: "Probationary" }).click();
  });
  await tryStep("position dropdown", async () => {
    await f("position").click();
    await page.waitForTimeout(300);
    await shot(page, "03-position-dropdown-teaching");
    const faculty = page.getByRole("option", { name: "Faculty" });
    if (await faculty.count()) await faculty.click();
    else await page.keyboard.press("Escape");
  });
  await tryStep("relationship dropdown", async () => {
    await f("emergency_contact_relationship").scrollIntoViewIfNeeded();
    await f("emergency_contact_relationship").click();
    await page.waitForTimeout(300);
    await shot(page, "04-relationship-dropdown");
    const others = page.getByRole("option", { name: /^Others|^Other$/ });
    await others.first().click();
    const other = dialog.locator("#emp-form-emergency_contact_relationship-other");
    if (await other.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await other.fill("Cousin"); await shot(page, "05-relationship-others-specify"); }
  });
  await tryStep("rest of the form", async () => {
    await pickDate(page, f("date_hired"), "2026-06-01");
    await f("basic_salary").fill("20000");
    await f("address").fill("12 Rizal St, Antipolo City");
    await f("cp_number").fill("09171230000");
    await f("emergency_contact_name").fill("Maria Check");
    await f("emergency_contact_number").fill("09181230000");
    await f("emergency_contact_address").fill("12 Rizal St, Antipolo City");
    await f("sss_number").fill("1234567890");
    await f("philhealth_number").fill("123456789012");
    await f("pagibig_number").fill("123456789012");
    await f("tin_number").fill("123456789");
  });
  await tryStep("create", async () => {
    await dialog.getByRole("button", { name: /Create employee|Add employee|Save/ }).last().click();
    await page.waitForTimeout(2500);
    await shot(page, "01-create-employee-result");
  });
});

test(`${PHASE}: Employee > New request (types, sick leave date, proof)`, async ({ page }) => {
  await as(page, "employee", "emp-leave");
  await settle(page);
  await tryStep("leave credits", async () => { await shot(page, "10-employee-leave-credits", { fullPage: false }); });
  const form = await newRequest(page, "leave");
  const dialog = page.getByRole("dialog", { name: "New request" });
  await shot(page, "11-new-request-dialog");
  await tryStep("type list", async () => {
    await dialog.locator("#new-request-type").click();
    await page.waitForTimeout(300);
    await shot(page, "12-new-request-types");
    await page.keyboard.press("Escape");
  });
  await tryStep("sick leave start date", async () => {
    await choose(page, form.getByRole("combobox").first(), "Sick Leave");
    await form.getByLabel("Start date").click();
    await page.waitForTimeout(300);
    await shot(page, "13-sick-leave-start-date-picker");
    await page.keyboard.press("Escape");
  });
  await tryStep("sick leave 2 days ago, no proof", async () => {
    await pickDate(page, form.getByLabel("Start date"), manilaDay(-2));
    await pickDate(page, form.getByLabel("End date"), manilaDay(-2));
    await form.getByPlaceholder("State the reason for your leave request").fill("Fever");
    await form.getByRole("button", { name: /Submit/ }).click();
    await page.waitForTimeout(1200);
    await shot(page, "14-submit-sick-leave-past-date-without-proof");
  });
});

test(`${PHASE}: HR > Status & Leave Rules (leave credits)`, async ({ page }) => {
  await as(page, "hr", "hr-dashboard");
  await page.goto("/hr?page=hr-classification-rules");
  await settle(page);
  await tryStep("rules", async () => {
    const card = main(page).locator("[data-slot=card]").filter({ hasText: "Leave credits" }).first();
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: join(OUT, "20-hr-leave-credit-rules.png") });
  });
});
