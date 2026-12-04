// Scenario 3: requests. Leave credits 3 (Fiona, Probationary) and 5 (Diego,
// Regular); a request without proof is refused; Diego files sick leave 2 days
// back with proof (HR approves it alone) and vacation 7+ days ahead; Fiona a
// half day and overtime; Carla a vacation HR rejects with a preset; HR
// approves the rest with one select-all bulk approve.
import { test, expect } from "@playwright/test";
import { pickDate, newRequest, requestTab } from "../support/flow.mjs";
import { db, rows } from "../support/db.mjs";
import { choose, expectNoServerErrors, main, manilaDay, open, person, people, settle } from "./lib.mjs";
import { proofFile } from "./proof.mjs";

test.describe.configure({ mode: "serial" });
const tag = people().tag.v;
const SICK = manilaDay(-2);
const VACATION = manilaDay(10);
const HALF = manilaDay(5);
const OVERTIME = manilaDay(3);
const REJECTED = manilaDay(11);
const leaves = async (key) => rows(db().from("leave_requests").select("id,leave_type,start_date,status").eq("employee_id", person(key).id).neq("status", "cancelled"));

async function fileLeave(page, { type, start, end, reason, proof = true, half = false }) {
  const form = await newRequest(page, half ? "half" : "leave");
  if (half) await choose(page, form.getByRole("combobox", { name: "Length" }), "Half day: afternoon (PM)");
  await choose(page, form.getByRole("combobox").first(), type);
  if (half) await pickDate(page, form.getByLabel("Date", { exact: true }), start);
  else {
    await pickDate(page, form.getByLabel("Start date"), start);
    await pickDate(page, form.getByLabel("End date"), end || start);
  }
  await form.getByPlaceholder("State the reason for your leave request").fill(reason);
  if (proof) await form.locator("#leave-proof").setInputFiles(proofFile());
  await form.getByRole("button", { name: /Submit/ }).click();
  return form;
}

test("3a. leave credits: Probationary 3, Regular 5", async ({ browser }) => {
  const fiona = await open(browser, "faculty", "emp-leave");
  await expect(main(fiona).getByTestId("leave-credits")).toContainText(/of 3(\.0)? days?/);
  const diego = await open(browser, "head", "emp-leave");
  await expect(main(diego).getByTestId("leave-credits")).toContainText(/of 5(\.0)? days?/);
});

test("3b. employees file: no proof refused; sick 2 days back, vacation 7+ ahead, half day, overtime, a vacation to reject", async ({ browser }) => {
  const diego = await open(browser, "head", "emp-leave");
  if (!(await leaves("head")).length) {
    const refused = await fileLeave(diego, { type: "Vacation Leave", start: VACATION, reason: "Family trip", proof: false });
    await expect(refused.getByText("Attach a proof document: every request needs at least one.")).toBeVisible();
    await diego.keyboard.press("Escape");
    await fileLeave(diego, { type: "Sick Leave", start: SICK, reason: "Fever, with medical certificate" });
    await expect(diego.getByRole("dialog", { name: "New request" })).toBeHidden();
    await fileLeave(diego, { type: "Vacation Leave", start: VACATION, reason: `Family trip ${tag}` });
    await expect(diego.getByRole("dialog", { name: "New request" })).toBeHidden();
  }
  expect((await leaves("head")).map((l) => l.leave_type).sort()).toEqual(["Sick Leave", "Vacation Leave"]);

  const fiona = await open(browser, "faculty", "emp-leave");
  if (!(await leaves("faculty")).length) {
    await fileLeave(fiona, { type: "Vacation Leave", start: HALF, reason: `Afternoon appointment ${tag}`, half: true });
    await expect(fiona.getByRole("dialog", { name: "New request" })).toBeHidden();
  }
  if (!(await rows(db().from("overtime_requests").select("id").eq("employee_id", person("faculty").id).neq("status", "cancelled"))).length) {
    const ot = await newRequest(fiona, "overtime");
    await pickDate(fiona, ot.locator("#ot-date"), OVERTIME);
    await ot.locator("#ot-start").fill("17:00");
    await ot.locator("#ot-end").fill("19:00");
    await ot.locator("#ot-reason").fill("Grade encoding before the deadline");
    await ot.locator("#ot-proof").setInputFiles(proofFile());
    await ot.getByRole("button", { name: "File overtime request" }).click();
    await requestTab(fiona, "Overtime");
    await expect(main(fiona).getByTestId("my-overtime-requests")).toContainText("Pending");
  }

  const carla = await open(browser, "csv", "emp-leave");
  if (!(await leaves("csv")).length) {
    await fileLeave(carla, { type: "Vacation Leave", start: REJECTED, reason: `Personal errand ${tag}` });
    await expect(carla.getByRole("dialog", { name: "New request" })).toBeHidden();
  }
  expectNoServerErrors();
});

test("3c. HR approves the sick leave alone, rejects Carla's with a preset, select-all approves the rest, approves the overtime", async ({ browser }) => {
  const hr = await open(browser, "hr", "hr-leaves");
  const item = (name, text) => main(hr).locator("li").filter({ hasText: name }).filter({ hasText: text });
  const decide = async (li, action) => {
    await li.getByRole("button", { name: action }).click();
    await hr.locator(`#lv-${action.toLowerCase()}-preset`).click();
    await hr.getByRole("option").filter({ hasNotText: /^Other/ }).first().click();
    await hr.getByRole("dialog").getByRole("button", { name: action, exact: true }).click();
    await expect(hr.getByRole("dialog")).toBeHidden();
  };
  if ((await leaves("head")).find((l) => l.leave_type === "Sick Leave").status !== "approved") await decide(item("Diego", "Sick Leave").first(), "Approve");
  if ((await leaves("csv"))[0].status !== "rejected") await decide(item("Carla", "Vacation Leave").first(), "Reject");

  // Select all shown, narrowed to this run's people (the live copy has other pending leave).
  const filters = main(hr).getByTestId("leave-pending-filters");
  await filters.getByRole("searchbox", { name: "Search name, ID or details" }).fill(tag);
  await expect(main(hr).locator("li").filter({ hasText: /Diego|Fiona/ })).toHaveCount(2);
  await filters.getByRole("checkbox", { name: /Select all shown/ }).check();
  await main(hr).getByTestId("bulk-bar").getByRole("button", { name: "Approve selected" }).click();
  const bulk = hr.getByTestId("bulk-dialog");
  await expect(bulk.getByTestId("bulk-row")).toHaveCount(2);
  await bulk.locator("#bulk-remark-preset").click();
  await hr.getByRole("option").filter({ hasNotText: /^Other/ }).first().click();
  await bulk.getByRole("button", { name: /^Approve \(\d+\)$/ }).click();
  await expect(bulk.getByTestId("bulk-summary")).not.toContainText("not done");
  await bulk.getByRole("button", { name: "Done" }).click();

  const ot = main(hr).getByTestId("hr-overtime-requests").getByRole("row").filter({ hasText: "Fiona" });
  await ot.getByRole("button", { name: "Approve" }).click();
  await hr.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await expect(hr.getByRole("dialog")).toBeHidden();

  expect((await leaves("head")).every((l) => l.status === "approved")).toBe(true);
  expect((await leaves("faculty"))[0].status).toBe("approved");
  expect((await leaves("csv"))[0].status).toBe("rejected");
  const [otRow] = await rows(db().from("overtime_requests").select("status").eq("employee_id", person("faculty").id).neq("status", "cancelled"));
  expect(otRow.status).toBe("approved");

  // The employee sees it, and the used credits.
  const diego = await open(browser, "head", "emp-leave");
  await settle(diego);
  await expect(main(diego).getByTestId("leave-credits")).toContainText(/^.*2(\.0)? of 5/);
  expectNoServerErrors();
});
