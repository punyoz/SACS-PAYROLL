// Forms shared by the scenarios: HR's Add employee (every field) and Register card.
import { expect } from "@playwright/test";
import { pickDate } from "../support/flow.mjs";
import { db, rows } from "../support/db.mjs";
import { choose, main, people, savePerson } from "./lib.mjs";

export const BRANCH = "Main Branch";
const tag = () => people().tag.v;
const Tag = () => tag().charAt(0).toUpperCase() + tag().slice(1);
const num = (n) => String(Date.now()).slice(-n);
const titled = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); // the default password title-cases the last name

export async function addEmployee(page, e) {
  await main(page).getByRole("button", { name: "Add employee" }).click();
  const d = page.getByRole("dialog", { name: "Add employee" });
  const f = (n) => d.locator(`#emp-form-${n}`);
  const last = `Fast${Tag()}`;
  const email = `${e.first.toLowerCase()}.${tag()}@e2e.test`;
  await f("first_name").fill(e.first);
  await f("middle_initial").fill("Reyes");
  await f("last_name").fill(last);
  await f("email").fill(email);
  // The role by keyboard: a pointer click on its option closed the whole dialog now and then (run 2026-12-04).
  await f("role").click();
  await page.keyboard.type(e.role);
  await page.keyboard.press("Enter");
  await expect(f("role")).toHaveText(e.role);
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


/** HR > RFID Cards > Register card for `key`'s person. */
export async function registerCard(page, key) {
  const p = people()[key];
  if (p.card) return;
  const uid = `8${num(9)}`;
  await main(page).getByRole("button", { name: "Register card" }).click();
  const d = page.getByRole("dialog");
  await choose(page, d.locator("#rf-emp"), new RegExp(p.name.split(" ")[0]));
  await d.locator("#rf-uid").fill(uid);
  await d.locator("#rf-reason").fill("New hire card");
  await d.getByRole("button", { name: "Register card" }).click();
  await expect(d).toBeHidden({ timeout: 15000 });
  const cards = await rows(db().from("rfid_cards").select("uid").eq("employee_id", p.id));
  expect(cards.map((c) => c.uid)).toContain(uid);
  savePerson(key, { card: uid });
}
