// Scenario 1: the Super Admin creates HR and Admin; HR creates the Accountant
// (the Super Admin's form offers Super Admin / Admin / HR only, by design),
// a Faculty (Probationary), a Department Head (Regular) and a Non-Teaching
// Staff (Regular) with every field, plus one by CSV; HR registers a card for
// each; every new account signs in once (first-time password change).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { pickDate } from "../support/flow.mjs";
import { db, rows } from "../support/db.mjs";
import { FAST_DIR, choose, expectNoServerErrors, letters, main, open, people, savePerson, settle } from "./lib.mjs";

test.describe.configure({ mode: "serial" });

const BRANCH = "Main Branch";
const T = people().tag || savePerson("tag", { v: letters() }).v;
const tag = typeof T === "string" ? T : T.v;
const Tag = tag.charAt(0).toUpperCase() + tag.slice(1);
const num = (n) => String(Date.now()).slice(-n);
const titled = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); // the default password title-cases the last name
const done = (key) => Boolean(people()[key]?.id);

async function staffAccount(page, { key, role, first, last, dob, extra }) {
  await main(page).getByRole("button", { name: "Add staff account" }).click();
  const d = page.getByRole("dialog", { name: "Add staff account" });
  const f = (n) => d.locator(`#sa-add-${n}`);
  const email = `${first.toLowerCase()}.${tag}@e2e.test`;
  await f("first_name").fill(first);
  await f("last_name").fill(last);
  await f("email").fill(email);
  await choose(page, f("role"), role === "hr" ? /^HR$/ : /^Admin$/);
  if (role === "admin") await choose(page, f("branch_id"), BRANCH);
  if (role === "hr") {
    await f("basic_salary").fill("32000");
    await choose(page, f("employment_status"), "Regular");
    await pickDate(page, f("date_hired"), "2024-06-03");
  }
  await pickDate(page, f("date_of_birth"), dob);
  await choose(page, f("sex"), "Female");
  await choose(page, f("civil_status"), "Single");
  await f("cp_number").fill(`0917${num(7)}`);
  await f("address").fill("12 Mabini St, Antipolo City");
  await f("emergency_contact_name").fill("Rosa Santos");
  await choose(page, f("emergency_contact_relationship"), "Spouse");
  await f("emergency_contact_number").fill(`0918${num(7)}`);
  await f("emergency_contact_address").fill("12 Mabini St, Antipolo City");
  await d.getByRole("button", { name: "Create account" }).click();
  const issued = d.locator('[role="status"] code');
  await expect(issued).toBeVisible({ timeout: 15000 });
  const password = (await issued.innerText()).trim();
  const p = await rows(db().from("profiles").select("id,role,branch_id").eq("email", email).single());
  expect(p.role).toBe(role);
  savePerson(key, { id: p.id, email, password, role, name: `${first} ${last}`, ...extra });
  await d.getByRole("button", { name: "Done" }).click();
}

test("1a. Super Admin creates the HR and the Admin accounts", async ({ browser }) => {
  const page = await open(browser, "sa", "sa-accounts");
  if (!done("hr")) await staffAccount(page, { key: "hr", role: "hr", first: "Hana", last: `Fast${Tag}`, dob: "1988-04-12" });
  if (!done("admin")) await staffAccount(page, { key: "admin", role: "admin", first: "Adam", last: `Fast${Tag}`, dob: "1985-09-20" });
  await settle(page);
  await expect(main(page).getByText(`Hana Fast${Tag}`).first()).toBeVisible();
  expectNoServerErrors();
});

const EMPLOYEES = [
  { key: "acct", role: "Accountant", first: "Paula", type: "Non-Teaching", position: /^Accountant$/, status: "Regular", salary: "28000", dob: "1990-02-14" },
  { key: "faculty", role: "Employee", first: "Fiona", type: "Teaching", position: /^Faculty$/, status: "Probationary", salary: "26000", dob: "1995-07-08" },
  { key: "head", role: "Employee", first: "Diego", type: "Teaching", position: /^Department Head$/, status: "Regular", salary: "45000", dob: "1982-11-30" },
  { key: "staff", role: "Employee", first: "Nora", type: "Non-Teaching", position: /^Registrar Staff$/, status: "Regular", salary: "22000", dob: "1992-05-17" },
];

async function addEmployee(page, e) {
  await main(page).getByRole("button", { name: "Add employee" }).click();
  const d = page.getByRole("dialog", { name: "Add employee" });
  const f = (n) => d.locator(`#emp-form-${n}`);
  const last = `Fast${Tag}`;
  const email = `${e.first.toLowerCase()}.${tag}@e2e.test`;
  await f("first_name").fill(e.first);
  await f("middle_initial").fill("Reyes");
  await f("last_name").fill(last);
  await f("email").fill(email);
  await choose(page, f("role"), e.role);
  await choose(page, f("branch_id"), BRANCH);
  await pickDate(page, f("date_of_birth"), e.dob);
  await choose(page, f("sex"), "Male");
  await choose(page, f("civil_status"), "Married");
  await choose(page, f("employee_type"), e.type);
  await f("position").click();
  const opt = e.position ? page.getByRole("option", { name: e.position }) : page.getByRole("option");
  await opt.first().click();
  await choose(page, f("employment_status"), e.status);
  await pickDate(page, f("date_hired"), "2025-06-02");
  await f("basic_salary").fill(e.salary);
  await f("address").fill("45 Rizal Ave, Antipolo City, Rizal");
  await f("cp_number").fill(`0917${num(7)}`);
  await f("emergency_contact_name").fill("Maria Fast");
  await choose(page, f("emergency_contact_relationship"), "Spouse");
  await f("emergency_contact_number").fill(`0918${num(7)}`);
  await f("emergency_contact_address").fill("45 Rizal Ave, Antipolo City, Rizal");
  await f("sss_number").fill(`34${num(8)}`);
  await f("philhealth_number").fill(`12${num(10)}`);
  await f("pagibig_number").fill(`12${num(10)}`);
  await f("tin_number").fill(`1${num(8)}`);
  await d.getByRole("button", { name: "Create employee" }).click();
  await expect(page.getByText(/created \(/).first()).toBeVisible({ timeout: 15000 });
  const p = await rows(db().from("profiles").select("id,role,employee_type,employment_status,position,basic_salary,employee_id").eq("email", email).single());
  expect(p.employee_type).toBe(e.type);
  expect(p.employment_status).toBe(e.status);
  expect(Number(p.basic_salary)).toBe(Number(e.salary));
  const [y, m, dd] = e.dob.split("-");
  savePerson(e.key, { id: p.id, email, password: `${titled(last)}${m}${dd}${y}!`, role: e.role === "Accountant" ? "accountant" : "employee", name: `${e.first} Reyes ${last}`, short: `${e.first}`, employee_id: p.employee_id, salary: Number(e.salary), status: e.status, type: e.type, position: p.position });
  if (await d.isVisible()) await page.keyboard.press("Escape");
  await expect(d).toBeHidden();
}

test("1b. HR (first sign-in) adds the Accountant, Faculty, Department Head and Non-Teaching Staff with every field", async ({ browser }) => {
  const page = await open(browser, "hr", "hr-employees");
  for (const e of EMPLOYEES) if (!done(e.key)) await addEmployee(page, e);
  expectNoServerErrors();
});

test("1c. HR imports one employee from a CSV file", async ({ browser }) => {
  test.skip(done("csv"), "already imported");
  const page = await open(browser, "hr", "hr-employees");
  const COLS = [...readFileSync("src/lib/employees/csv-import.js", "utf8").matchAll(/^ {2}\["([a-z_]+)", "([^"]+)"\],$/gm)].map((m) => [m[1], m[2]]);
  expect(COLS.length).toBeGreaterThan(20);
  const last = `Fast${Tag}`;
  const email = `carla.${tag}@e2e.test`;
  const v = {
    first_name: "Carla", last_name: last, email, role: "employee", branch: BRANCH, employee_type: "Non-Teaching", position: "Staff",
    employment_type: "Full-time", employment_status: "Regular", employee_status: "Active", date_hired: "2025-06-02", basic_salary: 18000,
    date_of_birth: "1993-03-12", sex: "Female", civil_status: "Single", address: "7 Sumulong Hwy, Antipolo City", cp_number: `0917${num(7)}`,
    sss_number: `34${num(8)}`, philhealth_number: `13${num(10)}`, pagibig_number: `13${num(10)}`, tin_number: `2${num(8)}`,
    emergency_contact_name: "Rosa Fast", emergency_contact_relationship: "Parent", emergency_contact_address: "7 Sumulong Hwy, Antipolo City", emergency_contact_number: `0918${num(7)}`,
  };
  const q = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const file = join(FAST_DIR, `import-${tag}.csv`);
  writeFileSync(file, [COLS.map(([, l]) => q(l)).join(","), COLS.map(([k]) => q(String(v[k] ?? ""))).join(",")].join("\n"));
  await main(page).getByRole("button", { name: "Import CSV" }).click();
  const d = page.getByRole("dialog");
  await d.locator("#emp-import-file").setInputFiles(file);
  await d.getByRole("button", { name: "Check file" }).click();
  await expect(d.getByText("1 ready")).toBeVisible({ timeout: 20000 });
  await d.getByRole("button", { name: "Import 1 employee" }).click();
  await expect(d.getByText("1 created")).toBeVisible({ timeout: 30000 });
  await d.getByRole("button", { name: "Done" }).click();
  const p = await rows(db().from("profiles").select("id,employee_id").eq("email", email).single());
  savePerson("csv", { id: p.id, email, password: `${titled(last)}03121993!`, role: "employee", name: `Carla ${last}`, short: "Carla", employee_id: p.employee_id, salary: 18000, status: "Regular" });
  expectNoServerErrors();
});

test("1d. HR registers an RFID card for each new employee", async ({ browser }) => {
  const page = await open(browser, "hr", "hr-rfid-cards");
  for (const key of ["acct", "faculty", "head", "staff", "csv"]) {
    const p = people()[key];
    if (p.card) continue;
    const uid = `8${num(9)}`;
    await main(page).getByRole("button", { name: "Register card" }).click();
    const d = page.getByRole("dialog");
    await choose(page, d.locator("#rf-emp"), new RegExp(p.name.split(" ")[0]));
    await d.locator("#rf-uid").fill(uid);
    await d.locator("#rf-reason").fill("New hire card");
    await d.getByRole("button", { name: "Register card" }).click();
    await expect(d).toBeHidden({ timeout: 15000 });
    const cards = await rows(db().from("rfid_cards").select("uid,status").eq("employee_id", p.id));
    expect(cards.map((c) => c.uid)).toContain(uid);
    savePerson(key, { card: uid });
  }
  expectNoServerErrors();
});

test("1e. every new account signs in once (first-time password change) and lands in its own portal", async ({ browser }) => {
  for (const key of ["admin", "acct", "faculty", "head", "staff", "csv"]) {
    const page = await open(browser, key);
    await expect(page.locator("#portal-main")).toBeVisible();
    await page.context().close();
  }
  expectNoServerErrors();
});
