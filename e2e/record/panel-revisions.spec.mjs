// Screen recording: the panel revisions applied 2026-12-04 (PR #77), on the LOCAL copy.
// One continuous video; the user switches between HR and employees with a title card.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { pickDate } from "../support/flow.mjs";
import { db, rows } from "../support/db.mjs";
import { FAST_DIR, choose, letters, main, manilaDay, open, person, savePerson, settle } from "../fast/lib.mjs";
import { BRANCH } from "../fast/forms.mjs";

const OUT = process.env.REC_OUT || join(process.cwd(), "test-results", "record");
const VIDEO_DIR = join(OUT, "raw");
const W = 1366, H = 768;

// ---- captions and title cards (drawn in the page, survive navigation) ----
const OVERLAY = () => {
  const draw = () => {
    if (!document.body) return;
    const cap = sessionStorage.getItem("rec-cap") || "";
    const slate = sessionStorage.getItem("rec-slate") || "";
    let c = document.getElementById("rec-cap");
    if (!c) {
      c = document.createElement("div");
      c.id = "rec-cap";
      c.style.cssText = "position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483646;pointer-events:none;"
        + "background:rgba(6,40,22,.94);color:#fff;font:600 17px/1.35 system-ui,Segoe UI,sans-serif;padding:10px 20px;border-radius:12px;"
        + "border:2px solid #d4af37;box-shadow:0 4px 18px rgba(0,0,0,.4);max-width:86vw;text-align:center";
      document.body.appendChild(c);
    }
    c.style.display = cap ? "block" : "none";
    c.innerHTML = cap;
    let s = document.getElementById("rec-slate");
    if (!s) {
      s = document.createElement("div");
      s.id = "rec-slate";
      s.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:flex;flex-direction:column;align-items:center;justify-content:center;"
        + "background:linear-gradient(135deg,#06331c,#0b5130);color:#fff;font:500 20px/1.5 system-ui,Segoe UI,sans-serif;text-align:center;padding:40px";
      document.body.appendChild(s);
    }
    s.style.display = slate ? "flex" : "none";
    s.innerHTML = slate;
  };
  window.__recDraw = draw;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", draw);
  else draw();
  new MutationObserver(() => { if (!document.getElementById("rec-cap")) draw(); }).observe(document.documentElement, { childList: true, subtree: false });
};

async function setOverlay(page, cap, slate) {
  await page.evaluate(([c, s]) => {
    sessionStorage.setItem("rec-cap", c);
    sessionStorage.setItem("rec-slate", s);
    window.__recDraw && window.__recDraw();
  }, [cap, slate]);
}
const caption = (page, text) => setOverlay(page, text, "");
async function slate(page, html, ms = 3500) {
  await setOverlay(page, "", html);
  await page.waitForTimeout(ms);
  await setOverlay(page, "", "");
}
const hold = (page, ms = 2200) => page.waitForTimeout(ms);
const title = (t, sub = "") => `<div style="font-size:34px;font-weight:700;color:#f4d774;margin-bottom:14px">${t}</div>${sub ? `<div style="max-width:900px">${sub}</div>` : ""}`;

// ---- switch the signed-in user inside the same recorded tab ----
async function signedInAs(page, key, portal, pageId, who) {
  const state = JSON.parse(readFileSync(join(FAST_DIR, "auth", `${key}.json`), "utf8"));
  await slate(page, title(who.title, who.sub), 50);
  await setOverlay(page, "", title(who.title, who.sub));
  const ctx = page.context();
  await ctx.clearCookies();
  await ctx.addCookies(state.cookies);
  await page.goto("/api/health");
  await page.evaluate((origins) => {
    localStorage.clear();
    const o = origins.find((x) => x.origin === location.origin);
    for (const { name, value } of o?.localStorage || []) localStorage.setItem(name, value);
  }, state.origins);
  await page.goto(`${portal}?page=${pageId}`);
  await page.locator("#portal-main").waitFor();
  await settle(page);
  await page.waitForTimeout(2200);
  await setOverlay(page, "", "");
}

test("panel revisions, Dec 4 2026", async ({ browser }) => {
  mkdirSync(OUT, { recursive: true });
  // Local copy only: earlier practice takes left pending requests; cancel them so HR's list shows this take's one.
  await db().from("leave_requests").update({ status: "cancelled", cancelled_at: new Date().toISOString() }).like("reason", "Fever and flu;%").in("status", ["pending_admin", "pending_accountant"]);
  // Fresh sessions for the people shown (signed in off camera).
  for (const k of ["hr", "head"]) await (await open(browser, k)).context().close();

  const context = await browser.newContext({ recordVideo: { dir: VIDEO_DIR, size: { width: W, height: H } }, viewport: { width: W, height: H } });
  await context.addInitScript(OVERLAY);
  const page = await context.newPage();
  await page.goto("/api/health");
  await slate(page, title("SACS Payroll: panel revisions", "Changes applied on December 4, 2026 (redefense notes)<br><br>"
    + "<div style='text-align:left;display:inline-block;font-size:18px'>1. Add employee: no Employment type<br>2. Status: Regular or Probationary only<br>"
    + "3. Teaching positions: Faculty or Department Head<br>4. Probation: teachers 3 years (Year 1/2/3), non-teaching 6 months<br>"
    + "5. Leave credits by status: Regular 5, Probationary 3 (read only)<br>6. New request: no Attendance correction; sick leave up to 3 days back; proof on every request<br>"
    + "7. Emergency contact relationship: Spouse, Parent, Child, Sibling, Guardian, Others (specify)</div>"), 9000);

  // ---------------- HR: Add employee ----------------
  await signedInAs(page, "hr", "/hr", "hr-employees", { title: "Signed in as HR", sub: "HR > Employees" });
  await caption(page, "HR > Employees > <b>Add employee</b>");
  await main(page).getByRole("button", { name: "Add employee" }).click();
  const d = page.getByRole("dialog", { name: "Add employee" });
  await d.waitFor();
  const f = (n) => d.locator(`#emp-form-${n}`);
  await caption(page, "1. The form no longer asks for an <b>Employment type</b> (it was hidden and always Full-time)");
  await hold(page, 3500);

  const tag = letters();
  const first = "Rina";
  const last = `Panel${tag.charAt(0).toUpperCase()}${tag.slice(1)}`;
  const email = `rina.${tag}@e2e.test`;
  const dob = "1994-03-15";
  await f("first_name").fill(first);
  await f("last_name").fill(last);
  await f("email").fill(email);
  await choose(page, f("role"), "Employee");
  await choose(page, f("branch_id"), BRANCH);
  await pickDate(page, f("date_of_birth"), dob);
  await choose(page, f("sex"), "Female");
  await choose(page, f("civil_status"), "Single");

  await caption(page, "3. Employee type <b>Teaching</b>: the position is <b>Faculty</b> or <b>Department Head</b> only");
  await choose(page, f("employee_type"), "Teaching");
  await f("position").click();
  await hold(page, 3500);
  await page.getByRole("option", { name: "Faculty", exact: true }).click();

  await caption(page, "2. Status: <b>Regular</b> or <b>Probationary</b> only (Provisional / Contractual removed)");
  await f("employment_status").click();
  await hold(page, 3500);
  await page.getByRole("option", { name: "Probationary" }).click();

  await caption(page, "4. Teachers: probation of <b>3 years</b> from the hire date");
  await pickDate(page, f("date_hired"), "2025-06-02");
  await f("basic_salary").fill("22000");
  await f("address").fill("12 Rizal St, Antipolo City, Rizal");
  await f("cp_number").fill(`0917${String(Date.now()).slice(-7)}`);
  await f("emergency_contact_name").fill("Liza Panel");

  await caption(page, "7. Emergency contact relationship: Spouse, Parent, Child, Sibling, Guardian, <b>Others (specify)</b>");
  await f("emergency_contact_relationship").scrollIntoViewIfNeeded();
  await f("emergency_contact_relationship").click();
  await hold(page, 3500);
  await page.getByRole("option", { name: "Others (specify)" }).click();
  const other = d.locator("#emp-form-emergency_contact_relationship-other");
  await other.waitFor();
  await caption(page, "7. <b>Others</b> opens a box to type the relationship");
  await other.fill("Cousin");
  await hold(page, 2000);
  await f("emergency_contact_number").fill(`0918${String(Date.now()).slice(-7)}`);
  await f("emergency_contact_address").fill("12 Rizal St, Antipolo City, Rizal");
  const n = String(Date.now());
  await f("sss_number").fill(`34${n.slice(-8)}`);
  await f("philhealth_number").fill(`12${n.slice(-10)}`);
  await f("pagibig_number").fill(`12${n.slice(-10)}`);
  await f("tin_number").fill(`1${n.slice(-8)}`);
  await caption(page, "1. <b>Create employee</b> works without an Employment type");
  await d.getByRole("button", { name: "Create employee" }).click();
  await expect(page.getByText(/created \(/).first()).toBeVisible({ timeout: 20000 });
  await hold(page, 3000);
  if (await d.isVisible()) await page.keyboard.press("Escape");
  await expect(d).toBeHidden();

  const p = await rows(db().from("profiles").select("id,employee_id").eq("email", email).single());
  const [y, m, dd] = dob.split("-");
  const titled = last.charAt(0).toUpperCase() + last.slice(1).toLowerCase();
  savePerson("recRina", { id: p.id, email, password: `${titled}${m}${dd}${y}!`, role: "employee", name: `${first} ${last}`, short: first, changed: false });

  await caption(page, "4. The record reads <b>Probationary: Year 2</b> (hired June 2, 2025; teachers renew yearly, Regular on the 3rd anniversary)");
  const search = main(page).getByRole("searchbox").first();
  if (await search.count()) { await search.fill(last); await settle(page); }
  const row = main(page).getByRole("row").filter({ hasText: new RegExp(last, "i") }).first();
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await hold(page, 5000);

  // ---------------- HR: Status & Leave Rules ----------------
  await caption(page, "HR > <b>Status &amp; Leave Rules</b>");
  await page.goto("/hr?page=hr-classification-rules");
  await page.locator("#portal-main").waitFor();
  await settle(page);
  await hold(page, 2500);
  await caption(page, "5. Leave credits follow the status: <b>Regular 5</b>, <b>Probationary 3</b>; read only, no overrides");
  const card = main(page).locator("[data-slot=card]").filter({ hasText: "Leave credits" }).first();
  if (await card.count()) await card.scrollIntoViewIfNeeded();
  await hold(page, 5000);
  await caption(page, "4. Probation: teachers 3 years (Year 1, 2, 3), non-teaching 6 months");
  const probation = main(page).getByRole("textbox", { name: "Remind HR before a teacher's yearly contract renewal (days)" });
  await page.mouse.move(780, 420);
  for (let i = 0; i < 30 && !(await probation.isVisible().catch(() => false) && (await probation.boundingBox())?.y < 520); i += 1) await page.mouse.wheel(0, 250);
  await probation.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 120);
  await hold(page, 5000);

  // ---------------- the new probationary employee ----------------
  rmSync(join(FAST_DIR, "auth", "recRina.json"), { force: true });
  await (await open(browser, "recRina")).context().close();
  await signedInAs(page, "recRina", "/employee", "emp-leave", { title: `Signed in as ${first} ${last}`, sub: "New probationary teacher > Leave &amp; Overtime" });
  await caption(page, "5. A <b>Probationary</b> employee has <b>3</b> leave credits");
  await hold(page, 4500);

  await caption(page, "6. <b>New request</b>: Leave, Half day or Overtime; there is no <b>Attendance correction</b> type any more");
  await main(page).getByTestId("new-request").click();
  const nr = page.getByRole("dialog", { name: "New request" });
  if (!(await nr.isVisible().catch(() => false))) { await page.waitForTimeout(800); if (!(await nr.isVisible())) await main(page).getByTestId("new-request").click(); }
  await nr.waitFor();
  await nr.locator("#new-request-type").click();
  await hold(page, 4000);
  await page.getByRole("option", { name: "Leave (whole days)" }).click();
  const form = nr.locator("form").first();

  await caption(page, "6. <b>Sick leave</b> can be filed up to <b>3 days after</b> the day (other leave needs advance notice)");
  await choose(page, form.getByRole("combobox").first(), "Sick Leave");
  await form.getByTestId("leave-start-hint").scrollIntoViewIfNeeded().catch(() => {});
  await hold(page, 3500);
  await form.getByLabel("Start date").click();
  await hold(page, 3500);
  await page.keyboard.press("Escape");
  await pickDate(page, form.getByLabel("Start date"), manilaDay(-2));
  await pickDate(page, form.getByLabel("End date"), manilaDay(-2));
  await form.getByPlaceholder("State the reason for your leave request").fill("Fever and flu; medical certificate attached");

  await caption(page, "6. A <b>proof document</b> is required on every request: submitting without one is refused");
  await form.getByRole("button", { name: /Submit/ }).click();
  await expect(form.getByText("Attach a proof document: every request needs at least one.")).toBeVisible();
  await form.getByText("Attach a proof document: every request needs at least one.").scrollIntoViewIfNeeded();
  await hold(page, 4000);

  await caption(page, "6. Several files can be attached (private: only HR, Super Admin and the employee can open them)");
  const files = [];
  const drawer = await browser.newPage({ viewport: { width: 620, height: 800 } });
  for (const [name, heading, body] of [
    ["sample-medical-certificate.png", "MEDICAL CERTIFICATE", "This is to certify that the patient was seen for fever and flu and was advised to rest for one (1) day."],
    ["sample-prescription.png", "PRESCRIPTION", "Paracetamol 500 mg, 1 tablet every 6 hours as needed for fever. Rest and fluids."],
  ]) {
    await drawer.setContent(`<body style="margin:0;font:16px/1.5 Georgia,serif;background:#fff"><div style="margin:30px;border:2px solid #333;padding:30px;height:660px;position:relative">
      <div style="text-align:center;font-weight:bold;font-size:22px">SAMPLE CLINIC</div><div style="text-align:center;color:#555">Test document for the screen recording</div>
      <h2 style="text-align:center;margin-top:40px;letter-spacing:2px">${heading}</h2><p>Patient: ${first} ${last}</p><p>Date: ${manilaDay(-2)}</p><p>${body}</p>
      <p style="margin-top:80px">______________________<br>Attending physician (sample)</p>
      <div style="position:absolute;top:300px;left:40px;transform:rotate(-25deg);font-size:64px;color:rgba(200,0,0,.18);font-weight:bold">SAMPLE ONLY</div></div></body>`);
    const file = join(FAST_DIR, name);
    await drawer.screenshot({ path: file });
    files.push(file);
  }
  await drawer.close();
  await form.locator("#leave-proof").setInputFiles(files);
  await hold(page, 3000);
  await form.getByRole("button", { name: /Submit/ }).click();
  await expect(nr).toBeHidden({ timeout: 20000 });
  await settle(page);
  await caption(page, "6. The sick leave from 2 days ago is filed, with its two proofs");
  await hold(page, 4000);

  // ---------------- a regular employee ----------------
  await signedInAs(page, "head", "/employee", "emp-leave", { title: `Signed in as ${person("head").name}`, sub: "Regular teacher > Leave &amp; Overtime" });
  await caption(page, "5. A <b>Regular</b> employee has <b>5</b> leave credits");
  await hold(page, 5000);

  // ---------------- HR sees the proof ----------------
  await signedInAs(page, "hr", "/hr", "hr-leaves", { title: "Signed in as HR", sub: "HR > Leave Approval" });
  await caption(page, "6. HR sees the request with its proof documents");
  const item = main(page).locator("li", { hasText: "Fever and flu" }).first();
  await item.scrollIntoViewIfNeeded();
  await hold(page, 3000);
  await caption(page, "6. Two proofs: <b>Proof 1</b> and <b>Proof 2</b> open privately for HR");
  for (const name of ["Proof 1", "Proof 2"]) {
    await item.getByRole("button", { name, exact: true }).click();
    await expect(page.getByRole("dialog", { name: /Proof document/ })).toBeVisible();
    await hold(page, 3000);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: /Proof document/ })).toBeHidden();
  }

  await slate(page, title("End of the panel revisions walkthrough", "Recorded on the local copy of live (test data)"), 4000);
  const video = page.video();
  await context.close();
  const out = join(OUT, "panel-revisions-2026-12-04.webm");
  copyFileSync(await video.path(), out);
  console.log("VIDEO", out);
});
