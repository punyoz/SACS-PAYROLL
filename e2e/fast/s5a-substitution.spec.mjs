// Scenario 5, part 1 (before payroll): HR adds a teacher (Tomas) who files sick
// leave for today with proof; HR approves; the system proposes a substitution;
// HR assigns Fiona (her taps cover the day). Part 2 (s5b) reads her payslip.
import { test, expect } from "@playwright/test";
import { pickDate, newRequest } from "../support/flow.mjs";
import { db, rows } from "../support/db.mjs";
import { addEmployee } from "./forms.mjs";
import { choose, expectNoServerErrors, main, manilaDay, open, people, person } from "./lib.mjs";
import { proofFile } from "./proof.mjs";

test.describe.configure({ mode: "serial" });
const TODAY = manilaDay(0);
const proposal = async () => (await rows(db().from("substitutions").select("id,status,substitute_id,periods").eq("absent_employee_id", person("teacher").id).eq("sub_date", TODAY)))[0];

test("5a. Tomas (new teacher) is sick today; HR approves; the system proposes a substitute slot; HR assigns Fiona", async ({ browser }) => {
  const hr = await open(browser, "hr", "hr-employees");
  if (!people().teacher?.id) {
    await addEmployee(hr, { key: "teacher", role: "Employee", first: "Tomas", type: "Teaching", position: /^Faculty$/, status: "Regular", salary: "30000", dob: "1989-01-21" });
  }
  if ((await proposal())?.status !== "approved") {
    const [leave] = await rows(db().from("leave_requests").select("status").eq("employee_id", person("teacher").id).neq("status", "cancelled"));
    if (!leave) {
      const tomas = await open(browser, "teacher", "emp-leave");
      const form = await newRequest(tomas, "leave");
      await choose(tomas, form.getByRole("combobox").first(), "Sick Leave");
      await pickDate(tomas, form.getByLabel("Start date"), TODAY);
      await pickDate(tomas, form.getByLabel("End date"), TODAY);
      await form.getByPlaceholder("State the reason for your leave request").fill("Flu, with medical certificate");
      await form.locator("#leave-proof").setInputFiles(proofFile());
      await form.getByRole("button", { name: /Submit/ }).click();
      await expect(tomas.getByRole("dialog", { name: "New request" })).toBeHidden();
    }
    if (leave?.status !== "approved") {
      await hr.goto("/hr?page=hr-leaves");
      const li = main(hr).locator("li").filter({ hasText: "Tomas" }).filter({ hasText: "Sick Leave" }).first();
      await li.getByRole("button", { name: "Approve" }).click();
      await hr.locator("#lv-approve-preset").click();
      await hr.getByRole("option").filter({ hasNotText: /^Other/ }).first().click();
      await hr.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
      await expect(hr.getByRole("dialog")).toBeHidden();
    }
    await expect.poll(async () => (await proposal())?.status, { message: "the system's proposal" }).toBe("pending");

    await hr.goto("/hr?page=hr-leaves");
    const row = main(hr).getByTestId("substitutions").locator("tr", { hasText: "Tomas" }).first();
    await row.getByTestId("pick-substitute").click();
    const d = hr.getByTestId("arrange-substitute");
    // A whole day is 8 hours; the proposal is capped at the weekly cap (5 by default), so a teacher fits as proposed.
    await expect(d.getByLabel("Class periods covered")).toHaveValue(String((await proposal()).periods));
    await d.getByRole("button", { name: "Find substitutes" }).click();
    const list = d.getByTestId("sub-suggestions");
    const search = d.getByRole("searchbox", { name: "Search teachers" });
    if (await search.count()) await search.fill("Fiona");
    await list.getByRole("radio", { name: /Fiona/ }).check();
    await d.getByRole("button", { name: "Assign", exact: true }).click();
    await expect(d).toBeHidden({ timeout: 20000 });
  }
  const saved = await proposal();
  expect(saved.status).toBe("approved");
  expect(saved.substitute_id).toBe(person("faculty").id);
  expect(saved.periods, "capped at the weekly cap").toBeLessThanOrEqual(5);
  expect(saved.periods).toBeGreaterThan(0);
  expectNoServerErrors();
});
