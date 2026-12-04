// Panel revisions (redefense notes, 2026-12-04), in the browser and through the API:
//   create an employee with no Employment type; Teaching = Faculty / Department Head; Regular or
//   Probationary only; relationship Others (specify); New request without Attendance correction;
//   sick leave up to 3 days after; proof required on every request, private to HR / Super Admin /
//   the filer; "Probationary: Year N" on the record.
//
//   E2E_HEADLESS=1 E2E_SLOWMO=0 E2E_RESET=0 npx playwright test e2e/specs/99-panel-revisions-2026-12-04.spec.mjs --project=desktop
import { test, expect } from "../support/test.mjs";
import { as } from "../support/auth.mjs";
import { step } from "../support/banner.mjs";
import { main, settle } from "../support/portal.mjs";
import { api, choose, manilaDay, newRequest, pickDate } from "../support/flow.mjs";
import { db, profileByEmail } from "../support/db.mjs";
import { ACCOUNTS } from "../accounts.mjs";
import { PROOFS, PROOF_FILE } from "../support/proof.mjs";

test.describe.configure({ mode: "serial" });

const stamp = String(Date.now()).slice(-6);
const letters = stamp.replace(/\d/g, (d) => "abcdefghij"[d]);
const body = (over = {}) => ({
  first_name: "Panel", last_name: `Api${letters}`, email: `panel.api.${stamp}@e2e.test`, role: "employee", employee_status: "Active",
  date_of_birth: "1990-05-01", sex: "Female", civil_status: "Single", employee_type: "Teaching", position: "Faculty",
  employment_status: "Probationary", date_hired: "2026-06-01", basic_salary: 20000, address: "12 Rizal St, Antipolo City",
  cp_number: "09171239999", sss_number: "1234567890", philhealth_number: "123456789012", pagibig_number: "123456789012", tin_number: "123456789",
  emergency_contact_name: "Maria Api", emergency_contact_relationship: "Others", emergency_contact_relationship_other: "Cousin",
  emergency_contact_number: "09181239999", emergency_contact_address: "12 Rizal St, Antipolo City", ...over,
});

test("HR: create an employee (no Employment type), positions by category, two statuses, Others (specify)", async ({ page }) => {
  const mainBranch = (await db().from("branches").select("id").eq("name", "Main Branch").maybeSingle()).data
    || (await db().from("branches").select("id").limit(1).single()).data;
  await as(page, "hr", "hr-employees");
  await settle(page);

  await step(page, "HR > API: refused Teaching + Librarian, Contractual, generic Employee; accepted Faculty + Others: Cousin", async () => {
    const wrongPosition = await api(page, "POST", "/api/admin/employees", body({ branch_id: mainBranch.id, position: "Librarian", email: `panel.a.${stamp}@e2e.test` }));
    expect(wrongPosition.status).toBe(400);
    expect(wrongPosition.data.error).toMatch(/Faculty or Department Head/);
    const generic = await api(page, "POST", "/api/admin/employees", body({ branch_id: mainBranch.id, employee_type: "Non-Teaching", position: "Employee", email: `panel.b.${stamp}@e2e.test` }));
    expect(generic.status).toBe(400);
    const contractual = await api(page, "POST", "/api/admin/employees", body({ branch_id: mainBranch.id, employment_status: "Contractual", email: `panel.c.${stamp}@e2e.test` }));
    expect(contractual.status).toBe(400);
    const ok = await api(page, "POST", "/api/admin/employees", body({ branch_id: mainBranch.id }));
    expect(ok.status, JSON.stringify(ok.data)).toBeLessThan(300);
    const saved = await profileByEmail(`panel.api.${stamp}@e2e.test`);
    const row = (await db().from("profiles").select("position,employment_status,employment_type,emergency_contact_relationship").eq("id", saved.id).single()).data;
    expect(row).toMatchObject({ position: "Faculty", employment_status: "Probationary", employment_type: "Full-time", emergency_contact_relationship: "Others: Cousin" });
  });

  await step(page, "HR > Add employee form: no Employment type asked; Teaching offers Faculty / Department Head; two statuses; Others opens a box", async () => {
    await main(page).getByRole("button", { name: "Add employee" }).click();
    const dialog = page.getByRole("dialog").first();
    await expect(dialog.locator("#emp-form-employment_type")).toHaveCount(0);
    await choose(page, dialog.locator("#emp-form-employee_type"), "Teaching");
    await dialog.locator("#emp-form-position").click();
    await expect(page.getByRole("option")).toHaveText(["Department Head", "Faculty"]);
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("button", { name: "+ Add a position" })).toHaveCount(0);
    await choose(page, dialog.locator("#emp-form-employee_type"), "Non-Teaching");
    await dialog.locator("#emp-form-position").click();
    await expect(page.getByRole("option", { name: "Faculty" })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "Employee", exact: true })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "Accountant", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await dialog.locator("#emp-form-employment_status").click();
    await expect(page.getByRole("option")).toHaveText(["Regular", "Probationary"]);
    await page.keyboard.press("Escape");
    await dialog.locator("#emp-form-emergency_contact_relationship").click();
    await expect(page.getByRole("option")).toHaveText(["Spouse", "Parent", "Child", "Sibling", "Guardian", "Others (specify)"]);
    await page.getByRole("option", { name: "Others (specify)" }).click();
    await expect(dialog.locator("#emp-form-emergency_contact_relationship-other")).toBeVisible();
    await page.keyboard.press("Escape");
  });
});

test("Employee: New request has no correction type; sick leave 2 days back with proof; proof required; private", async ({ page }) => {
  const ana = await profileByEmail(ACCOUNTS.employee.email);
  const reason = `E2E panel sick ${stamp}`;
  await as(page, "employee", "emp-leave");
  await settle(page);

  await step(page, "Employee > New request: Leave, Half day, Overtime only", async () => {
    await newRequest(page, "leave");
    await page.getByRole("dialog", { name: "New request" }).locator("#new-request-type").click();
    await expect(page.getByRole("option")).toHaveText(["Leave (whole days)", "Half day", "Overtime"]);
    await page.keyboard.press("Escape");
  });

  await step(page, "Employee > Sick leave 2 days ago: refused without proof, filed with a medical certificate", async () => {
    const form = page.getByRole("dialog", { name: "New request" }).locator("form").first();
    await choose(page, form.getByRole("combobox").first(), "Sick Leave");
    await expect(form.getByTestId("leave-start-hint")).toContainText("up to 3 days after");
    await expect(form.getByTestId("proof-hint")).toContainText("medical certificate");
    await pickDate(page, form.getByLabel("Start date"), manilaDay(-2));
    await pickDate(page, form.getByLabel("End date"), manilaDay(-2));
    await form.getByPlaceholder("State the reason for your leave request").fill(reason);
    await form.getByRole("button", { name: /Submit/ }).click();
    await expect(form.getByText("Attach a proof document: every request needs at least one.")).toBeVisible();
    await form.locator("#leave-proof").setInputFiles(PROOF_FILE);
    await form.getByRole("button", { name: /Submit/ }).click();
    await expect.poll(async () => (await db().from("leave_requests").select("id").eq("employee_id", ana.id).eq("reason", reason)).data?.length || 0, { timeout: 30000 }).toBe(1);
  });

  await step(page, "Server: 4 days back refused; vacation needs 7 days; every type refused without proof", async () => {
    const late = await api(page, "POST", "/api/me/leave-requests", { proofs: PROOFS, leave_type: "Sick Leave", pay_status: "with_pay", start_date: manilaDay(-4), end_date: manilaDay(-4), reason: "E2E too late" });
    expect(late.data.code).toBe("sick_leave_window");
    const vacation = await api(page, "POST", "/api/me/leave-requests", { proofs: PROOFS, leave_type: "Vacation Leave", pay_status: "with_pay", start_date: manilaDay(-1), end_date: manilaDay(-1), reason: "E2E past vacation" });
    expect(vacation.data.code).toBe("leave_advance_notice");
    for (const [path, b] of [
      ["/api/me/leave-requests", { leave_type: "Vacation Leave", pay_status: "with_pay", start_date: manilaDay(20), end_date: manilaDay(20), reason: "E2E no proof" }],
      ["/api/me/leave-requests", { leave_type: "Sick Leave", pay_status: "without_pay", start_date: manilaDay(5), end_date: manilaDay(5), half_day: "AM", reason: "E2E no proof" }],
      ["/api/me/overtime-requests", { request_date: manilaDay(5), planned_start: "17:00", planned_end: "18:00", reason: "E2E no proof" }],
    ]) {
      const refused = await api(page, "POST", path, b);
      expect(refused.status, path).toBe(400);
      expect(refused.data.code, path).toBe("proof_required");
    }
  });

  await step(page, "HR sees the proof in Leave Approval; the branch Admin and the Accountant cannot open it", async () => {
    const leave = (await db().from("leave_requests").select("id,proof_paths").eq("employee_id", ana.id).eq("reason", reason).single()).data;
    expect(leave.proof_paths).toHaveLength(1);
    await as(page, "hr", "hr-leaves");
    await settle(page);
    const card = main(page).locator("li", { hasText: reason });
    await card.getByRole("button", { name: "View proof" }).click();
    await expect(page.getByRole("dialog", { name: "Proof document" })).toBeVisible();
    await page.keyboard.press("Escape");
    for (const role of ["admin", "accountant"]) {
      await as(page, role, role === "admin" ? "adm-dashboard" : "ac-dashboard");
      const res = await api(page, "GET", `/api/hr/leave-requests/proof?id=${leave.id}`);
      expect(res.status, role).toBe(403);
    }
    // Cleanup: cancel it so it does not hold the day for other specs.
    await db().from("leave_requests").update({ status: "cancelled", cancelled_at: new Date().toISOString() }).eq("id", leave.id);
  });
});

test("HR: a probationary teacher reads 'Probationary: Year N'", async ({ page }) => {
  const carlo = await profileByEmail(ACCOUNTS.employee3.email);
  const before = (await db().from("profiles").select("employment_status,date_hired").eq("id", carlo.id).single()).data;
  await db().from("profiles").update({ employment_status: "Probationary", date_hired: manilaDay(-400) }).eq("id", carlo.id);
  try {
    await as(page, "hr", "hr-employees");
    await settle(page);
    await expect(main(page).getByRole("row").filter({ hasText: "Carlo" }).getByText("Probationary: Year 2")).toBeVisible();
  } finally {
    await db().from("profiles").update(before).eq("id", carlo.id);
  }
});
