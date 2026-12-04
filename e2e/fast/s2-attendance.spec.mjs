// Scenario 2: attendance. The branch Admin's RFID terminal takes today's taps
// at chosen times (the browser clock is set and the kiosk is offline, so the
// tap is kept with its time and sent when the connection is back, the same as
// a real kiosk on a bad network): Fiona on time, Diego late, Nora a short day.
// HR overrides Diego's time in with a preset remark; Nora files a correction
// with proof from My Attendance; HR approves; minutes update.
import { test, expect } from "@playwright/test";
import { db, rows } from "../support/db.mjs";
import { NEW_PASSWORD, choose, go, expectNoServerErrors, main, manilaDay, open, person, settle, shownDay } from "./lib.mjs";
import { proofFile } from "./proof.mjs";

test.describe.configure({ mode: "serial" });
const TODAY = manilaDay(0);
const log = async (key) => rows(db().from("attendance_logs").select("id,time_in,time_out,status,late_minutes,undertime_minutes").eq("employee_id", person(key).id).eq("log_date", TODAY).eq("archived_duplicate", false).maybeSingle());

async function tapAt(page, uid, hhmm) {
  await page.clock.setFixedTime(new Date(`${TODAY}T${hhmm}:00+08:00`));
  await page.context().setOffline(true);
  await page.locator("#rt-scan-input").click();
  await page.keyboard.type(uid);
  await page.keyboard.press("Enter");
  await expect(page.getByText(/Tap saved/).first()).toBeVisible();
  const sent = page.waitForResponse((r) => r.url().includes("/api/admin/attendance") && r.request().method() === "POST" && r.status() === 200, { timeout: 15000 });
  await page.context().setOffline(false);
  await sent;
}

test("2a. terminal taps: on time, late, short day", async ({ browser }) => {
  const [fiona, diego, nora] = ["faculty", "head", "staff"].map(person);
  test.skip(Boolean((await log("staff"))?.time_out), "today's taps are already in");
  const page = await open(browser, "admin", "adm-maintenance");
  await main(page).getByRole("button", { name: "Open RFID Terminal" }).click();
  await page.waitForURL(/rfid-terminal/);
  await page.locator("#rt-lock-password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Unlock terminal" }).click();
  await page.locator("#rt-scan-input").waitFor();
  await tapAt(page, fiona.card, "06:55");
  await tapAt(page, diego.card, "09:40");
  await tapAt(page, nora.card, "06:58");
  await tapAt(page, fiona.card, "17:31");
  await tapAt(page, diego.card, "17:32");
  await tapAt(page, nora.card, "12:05");
  const [f, d, n] = [await log("faculty"), await log("head"), await log("staff")];
  expect(f.late_minutes, "on time").toBe(0);
  expect(f.undertime_minutes).toBe(0);
  expect(d.late_minutes, "late").toBeGreaterThan(0);
  expect(n.undertime_minutes, "short day").toBeGreaterThan(0);
  expectNoServerErrors();
});

test("2b. HR overrides Diego's time in with a preset remark; his late minutes go to 0", async ({ browser }) => {
  const diego = person("head");
  test.skip((await log("head")).late_minutes === 0, "already overridden");
  const page = await open(browser, "hr", "hr-attendance");
  await main(page).getByTestId("att-search").first().fill(diego.name.split(" ").at(-1));
  await settle(page);
  const row = main(page).getByRole("row").filter({ hasText: "Diego" }).first();
  await row.getByRole("button", { name: "Override", exact: true }).click();
  const d = page.getByRole("dialog");
  await choose(page, d.locator("#att-correct-type"), /^Override time in/);
  await d.locator("#att-correct-in").fill("07:00");
  await d.locator("#att-correct-remark-preset").click();
  await page.getByRole("option").filter({ hasNotText: /^Other/ }).first().click();
  await d.getByRole("button", { name: "Save override" }).click();
  await expect(d).toBeHidden();
  await expect.poll(async () => (await log("head")).late_minutes).toBe(0);
  expectNoServerErrors();
});

test("2c. Nora files a correction with proof from My Attendance; HR approves; her undertime goes away", async ({ browser }) => {
  const nora = person("staff");
  const before = await log("staff");
  test.skip(before.undertime_minutes === 0, "already corrected");
  const filed = await rows(db().from("attendance_corrections").select("id").eq("employee_id", nora.id).eq("status", "pending"));
  const emp = await open(browser, "staff", "emp-attendance");
  const mine = async () => {
    await go(emp, "/employee", "emp-leave");
    await main(emp).getByRole("tab", { name: /^Attendance correction/ }).click();
    return main(emp).getByTestId("my-correction-requests");
  };
  if (!filed.length) {
  const req = main(emp).getByRole("button", { name: "Request correction" }).first();
  await req.click();
  const d = emp.getByRole("dialog", { name: "Attendance correction request" });
  const fix = d.locator("#corr-fix");
  await fix.click();
  await emp.getByRole("option", { name: /time out/i }).first().click();
  await d.locator("#corr-out").fill("17:00");
  await choose(emp, d.locator("#corr-reason"), /.+/);
  await d.locator("#corr-note").fill("Tapped out at lunch by mistake, worked until 5 PM");
  await d.locator("#corr-file").setInputFiles(proofFile());
  await d.getByRole("button", { name: "Send request" }).click();
  await expect(d).toBeHidden();
  await expect(await mine()).toContainText("Pending");
  }

  const hr = await open(browser, "hr", "hr-leaves");
  const card = main(hr).getByTestId("hr-correction-requests");
  const row = card.getByRole("row").filter({ hasText: "Nora" });
  await row.getByRole("button", { name: "Review" }).click();
  await hr.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await hr.locator("#corr-remark-preset").click();
  await hr.getByRole("option").filter({ hasNotText: /^Other/ }).first().click();
  await hr.getByRole("dialog").filter({ hasText: "Approve the correction" }).getByRole("button", { name: "Approve" }).click();
  await expect(hr.getByRole("dialog")).toHaveCount(0);
  await expect.poll(async () => (await log("staff")).undertime_minutes).toBe(0);
  const after = await log("staff");
  expect(after.time_out).not.toBe(before.time_out);
  await expect(await mine()).toContainText("Approved");
  expectNoServerErrors();
});
