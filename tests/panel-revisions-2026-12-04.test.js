/**
 * Panel revisions (redefense notes, 2026-12-04):
 *   1. creating an employee no longer needs "Employment type"
 *   2. employment status Regular / Probationary only
 *   3. Teaching = Faculty or Department Head; no generic "Employee" position
 *   4. probation: teachers 3 years (Year 1/2/3), non-teaching a setting, then Regular
 *   5. leave credits follow the status (Regular 5, Probationary 3), no overrides
 *   6. New request: no correction type, sick leave up to 3 days after, proof required
 *      (one or more files) on leave, half day, overtime and attendance corrections
 *   7. emergency contact relationship: Spouse … Guardian, or Others (specify)
 * The database side is scripts/checks/panel-revisions-scenarios.sql (local replay).
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { resetDb, table, users, rpc, storage } from "./helpers/fake-supabase.js";
import { positionCategoryError, positionsForCategory, TEACHING_POSITIONS } from "@/lib/hr/positions";
import { normalizeEmployeeFields, validateEmployeeRecord, EMPLOYMENT_STATUS_OPTIONS } from "@/lib/employees/record";
import {
  EMPLOYMENT_STATUS_OPTIONS as CLASS_STATUS_OPTIONS, HR_SETTINGS, leaveEntitlement, probationInfo, statusLabel,
} from "@/lib/employees/classification";
import {
  EMERGENCY_RELATIONSHIP_OPTIONS, normalizeEmergencyContact, relationshipOtherError, splitRelationship, validateEmergencyContact,
} from "@/lib/employees/emergency-contact";
import { checkProofs, proofsFromBody, PROOF_MAX_BYTES, proofPathsOf } from "@/lib/leave-requests/proof";
import { proofFilesError, proofHint } from "@/lib/leave-requests/proof-hints";
import { earliestStartFor, earliestLeaveStart, SICK_LEAVE } from "@/lib/leave-requests/advance-rule";
import { IMPORT_COLUMNS, readImportFile } from "@/lib/employees/csv-import";
import { normalizeStaffFields, validateStaffRecord } from "@/lib/employees/staff-record";

vi.mock("@supabase/supabase-js", async () => (await import("./helpers/fake-supabase.js")).supabaseModule);

const PDF = Buffer.from("%PDF-1.7\n%panel\n");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const dataUrl = (mime, bytes) => `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
const PDF_URL = dataUrl("application/pdf", PDF);
const PNG_URL = dataUrl("image/png", PNG);

// A complete Add Employee body (HR form): no employment_type anywhere.
const employeeBody = (over = {}) => ({
  first_name: "Ana", last_name: "Reyes", email: "ana.reyes@example.com", date_of_birth: "1990-05-01", sex: "Female",
  civil_status: "Single", employee_type: "Teaching", position: "Faculty", employment_status: "Probationary",
  employee_status: "Active", date_hired: "2026-06-01", basic_salary: 20000, address: "12 Rizal St, Antipolo",
  cp_number: "09171234567", sss_number: "1234567890", philhealth_number: "123456789012", pagibig_number: "123456789012",
  tin_number: "123456789", branch_id: "b-1", ...over,
});

describe("1. creating an employee: Employment type is not required", () => {
  it("a complete record with no employment type is accepted and saved as Full-time", () => {
    const record = normalizeEmployeeFields(employeeBody());
    expect(validateEmployeeRecord(record, { creating: true, today: new Date("2026-12-04T00:00:00Z") })).toBeNull();
    expect(record.employment_type).toBe("Full-time");
  });

  it("the HR form's required list no longer has Employment type (the bug)", () => {
    const form = readFileSync("src/app/hr/employee-form-dialog.jsx", "utf8");
    const required = form.slice(form.indexOf("const REQUIRED_COMMON"), form.indexOf("const REQUIRED_CREATE"));
    expect(required).not.toContain('"employment_type"');
    expect(form).not.toContain('employment_type: v("employment_type")');
  });

  it("the Super Admin's HR account needs only Regular or Probationary, no type", () => {
    const base = { role: "hr", first_name: "Hana", last_name: "Cruz", email: "hana.cruz@example.com", employee_status: "Active",
      date_of_birth: "1990-01-01", date_hired: "2026-01-05", sex: "Female", civil_status: "Single", cp_number: "09171234567",
      address: "12 Rizal St, Antipolo", basic_salary: 25000, emergency_contact_name: "Maria Cruz", emergency_contact_relationship: "Parent",
      emergency_contact_address: "12 Rizal St, Antipolo", emergency_contact_number: "09181234567" };
    expect(normalizeStaffFields({ ...base, employment_status: "Probationary" }).employment_status).toBe("Probationary");
    expect(validateStaffRecord(normalizeStaffFields({ ...base, employment_status: "Contractual" })))
      .toBe("Employment status is required (Regular or Probationary).");
  });

  it("the CSV template has no type and no contract column; old templates still import", () => {
    const labels = IMPORT_COLUMNS.map(([, l]) => l).join("|");
    expect(labels).not.toMatch(/Employment type|Contract end date|Provisional|Contractual/);
    const old = "First name *,Last name *,Employment status * (Regular / Probationary / Provisional / Contractual),Contract end date (Contractual: YYYY-MM-DD),Employment type\nAna,Reyes,Probationary,,Full-time";
    const parsed = readImportFile(old);
    expect(parsed.unknown).toEqual([]);
  });
});

describe("2. employment status: Regular or Probationary", () => {
  it("only the two are offered and accepted", () => {
    expect(EMPLOYMENT_STATUS_OPTIONS).toEqual(["Regular", "Probationary"]);
    expect(CLASS_STATUS_OPTIONS).toEqual(["Regular", "Probationary"]);
    for (const status of ["Provisional", "Contractual"]) {
      const record = normalizeEmployeeFields(employeeBody({ employment_status: status }));
      expect(validateEmployeeRecord(record, { creating: true })).toMatch(/required field.*Employment status/);
    }
  });

  it("no form, filter or report lists Provisional or Contractual", () => {
    for (const file of ["src/app/hr/employee-form-dialog.jsx", "src/app/super-admin/staff-account-dialogs.jsx", "src/app/hr/reports-page.jsx",
      "src/app/hr/dashboard-page.jsx", "src/lib/employees/csv-import.js"]) {
      const text = readFileSync(file, "utf8").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
      expect(text, file).not.toMatch(/"(Provisional|Contractual)"/);
    }
  });
});

describe("3. positions by category", () => {
  it("Teaching is Faculty or Department Head only", () => {
    expect(TEACHING_POSITIONS).toEqual(["Faculty", "Department Head"]);
    expect(positionsForCategory("Teaching", ["Accountant", "Employee", "Teacher", "Faculty"])).toEqual(["Faculty", "Department Head"]);
    expect(positionCategoryError("Teaching", "Faculty")).toBeNull();
    expect(positionCategoryError("Teaching", "department head")).toBeNull();
    expect(positionCategoryError("Teaching", "Librarian")).toMatch(/Faculty or Department Head/);
  });

  it("Non-Teaching keeps its list without the teaching positions and without Employee", () => {
    const all = ["Accountant", "Employee", "Faculty", "Department Head", "Guidance Counselor", "HR Officer", "Librarian", "Maintenance", "Registrar Staff", "Staff", "Teacher"];
    expect(positionsForCategory("Non-Teaching", all)).toEqual(["Accountant", "Guidance Counselor", "HR Officer", "Librarian", "Maintenance", "Registrar Staff", "Staff"]);
    expect(positionCategoryError("Non-Teaching", "Faculty")).toMatch(/Teaching positions/);
    expect(positionCategoryError("Non-Teaching", "Employee")).toMatch(/not a position/);
  });

  it("the server refuses a mismatch on every employee save (HR add, HR edit, CSV)", () => {
    const record = normalizeEmployeeFields(employeeBody({ position: "Employee" }));
    expect(validateEmployeeRecord(record, { creating: true })).toMatch(/not a position/);
    const teacherAsClerk = normalizeEmployeeFields(employeeBody({ position: "Registrar Staff" }));
    expect(validateEmployeeRecord(teacherAsClerk, { creating: true })).toMatch(/Faculty or Department Head/);
  });

  it("the HR form no longer defaults to Employee", () => {
    const form = readFileSync("src/app/hr/employee-form-dialog.jsx", "utf8");
    expect(form).not.toContain('position: "Employee"');
    expect(form).toContain("positionsForCategory(values.employee_type, positions)");
  });
});

describe("4. probation", () => {
  const teacher = (start) => ({ employee_type: "Teaching", employment_status: "Probationary", probation_start: start });

  it("teachers: Year 1, 2, 3 and Regular on the 3rd anniversary", () => {
    expect(probationInfo(teacher("2026-08-03"), "2026-12-04")).toEqual({ year: 1, ends_on: "2029-08-03", renewal_on: "2027-08-03" });
    expect(probationInfo(teacher("2025-01-10"), "2026-12-04")).toMatchObject({ year: 2, renewal_on: "2027-01-10" });
    expect(probationInfo(teacher("2024-02-01"), "2026-12-04")).toMatchObject({ year: 3, renewal_on: null });
    // Hired 3 years ago today: the probation ends today (the nightly job makes them Regular today).
    expect(probationInfo(teacher("2023-12-04"), "2026-12-04").ends_on).toBe("2026-12-04");
    expect(statusLabel(teacher("2025-01-10"), "2026-12-04")).toBe("Probationary: Year 2");
    expect(statusLabel({ employee_type: "Teaching", employment_status: "Regular" }, "2026-12-04")).toBe("Regular");
  });

  it("non-teaching staff use the probation setting (default 6 months)", () => {
    const staff = { employee_type: "Non-Teaching", employment_status: "Probationary", probation_start: "2026-06-04" };
    expect(probationInfo(staff, "2026-12-04")).toEqual({ ends_on: "2026-12-04" });
    expect(probationInfo(staff, "2026-12-04", 8)).toEqual({ ends_on: "2027-02-04" });
    expect(statusLabel(staff, "2026-12-04")).toBe("Probationary");
    expect(HR_SETTINGS.probation_months.fallback).toBe(6);
  });

  it("the nightly job is scheduled and logs the change by System", () => {
    const sql = readFileSync("supabase/migrations/20261204010000_panel_revisions.sql", "utf8");
    expect(sql).toContain("cron.schedule('employee-probation-regularize', '5 16 * * *'");
    expect(sql).toMatch(/make_interval\(years => 3\)/);
    expect(sql).toContain("'System');");
  });
});

describe("5. leave credits follow the status", () => {
  const rules = [
    { leave_type: "Leave Credits", employee_type: "Teaching", employment_status: "Regular", employment_type: "Full-time", days_per_year: 5, effective_from: "2026-01-01" },
    { leave_type: "Leave Credits", employee_type: "Teaching", employment_status: "Probationary", employment_type: "Full-time", days_per_year: 3, effective_from: "2026-01-01" },
  ];

  it("Probationary 3 a year, with no early Regular credits after 12 months", () => {
    const e = leaveEntitlement({ rules, current: { employee_type: "Teaching", employment_status: "Probationary" }, year: 2026, dateHired: "2024-06-01" });
    expect(e["Leave Credits"].days).toBe(3);
  });

  it("becoming Regular switches 3 to 5 from that date, pro-rated", () => {
    const changes = [{ field: "employment_status", old_value: "Probationary", new_value: "Regular", effective_on: "2026-07-02", created_at: "2026-07-02" }];
    const e = leaveEntitlement({ rules, current: { employee_type: "Teaching", employment_status: "Regular" }, changes, year: 2026, dateHired: "2023-07-02" });
    // Jan 1 - Jul 1 (182 days) at 3 + Jul 2 - Dec 31 (183 days) at 5 = 4.0, rounded down to the half day.
    expect(e["Leave Credits"].days).toBe(4);
    expect(e["Leave Credits"].override).toBeNull();
  });

  it("an override is ignored and can no longer be written", () => {
    const e = leaveEntitlement({ rules, overrides: [{ leave_type: "Leave Credits", year: 2026, days: 30 }], current: { employee_type: "Teaching", employment_status: "Regular" }, year: 2026 });
    expect(e["Leave Credits"].days).toBe(5);
    const route = readFileSync("src/app/api/hr/employee-classification/route.js", "utf8");
    expect(route).not.toContain('from("leave_credit_overrides").insert');
    expect(route).toContain("status: 410");
    const rulesRoute = readFileSync("src/app/api/hr/classification-rules/route.js", "utf8");
    expect(rulesRoute).not.toContain('from("leave_credit_rules").upsert');
  });

  it("Status & Leave Rules shows the credits read-only", () => {
    const page = readFileSync("src/app/hr/classification-rules-page.jsx", "utf8");
    expect(page).toContain("school policy");
    expect(page).not.toContain("Save leave credits");
  });
});

describe("6. proof documents and the sick leave window", () => {
  it("one or more PDF / PNG / JPEG files, each under 2 MB, at most 5", () => {
    expect(checkProofs([])).toMatchObject({ ok: false, error: expect.stringMatching(/proof document/) });
    expect(checkProofs([PDF_URL])).toMatchObject({ ok: true });
    expect(checkProofs([PDF_URL, PNG_URL]).files).toHaveLength(2);
    expect(checkProofs(Array(6).fill(PDF_URL)).error).toMatch(/at most 5/);
    expect(checkProofs([dataUrl("image/svg+xml", "<svg/>")]).ok).toBe(false);
    expect(checkProofs([dataUrl("application/pdf", "<html>")]).ok).toBe(false);
    expect(checkProofs([dataUrl("application/pdf", Buffer.concat([PDF, Buffer.alloc(PROOF_MAX_BYTES)]))]).error).toMatch(/2MB/);
    expect(checkProofs([], { required: false })).toMatchObject({ ok: true, files: [] });
  });

  it("the older single field still counts as one file", () => {
    expect(proofsFromBody({ proof_url: PDF_URL })).toEqual([PDF_URL]);
    expect(proofsFromBody({ attachment: PDF_URL }, "attachment")).toEqual([PDF_URL]);
    expect(proofsFromBody({ proofs: [PDF_URL, PNG_URL] })).toHaveLength(2);
    expect(proofPathsOf({ proof_paths: ["a", "b"], proof_path: "a" })).toEqual(["a", "b"]);
    expect(proofPathsOf({ attachment_path: "x" })).toEqual(["x"]);
  });

  it("the form checks files the same way, and says what to attach per type", () => {
    const file = (name, type, size = 100) => ({ name, type, size });
    expect(proofFilesError([])).toMatch(/at least one/);
    expect(proofFilesError([file("a.pdf", "application/pdf")])).toBe("");
    expect(proofFilesError([file("a.docx", "application/msword")])).toMatch(/only PDF, PNG or JPEG/);
    expect(proofFilesError([file("a.pdf", "application/pdf", PROOF_MAX_BYTES + 1)])).toMatch(/under 2 MB/);
    expect(proofHint("leave", "Sick Leave")).toMatch(/medical certificate/);
    expect(proofHint("leave", "Bereavement Leave")).toMatch(/death certificate/);
    expect(proofHint("overtime")).toMatch(/task or approval note/);
    expect(proofHint("correction")).toMatch(/logbook/);
  });

  it("sick leave may start up to 3 days back; other leave keeps 7 days ahead", () => {
    expect(earliestStartFor(SICK_LEAVE, "2026-12-04")).toBe("2026-12-01");
    expect(earliestStartFor("Vacation Leave", "2026-12-04")).toBe("2026-12-11");
    expect(earliestLeaveStart("2026-12-04")).toBe("2026-12-11");
  });

  it("the New request dialog has no Attendance correction type", () => {
    const page = readFileSync("src/app/employee/leave-page.jsx", "utf8");
    expect(page).toContain('const NEW_REQUEST_TYPES = ["leave", "half", "overtime"];');
    expect(page).toContain("NEW_REQUEST_TYPES.map((t)");
    expect(page).not.toContain("AttendanceCorrectionByDate");
    expect(page).toContain("(required)");
  });

  it("the AWOL notice reply keeps an optional attachment", () => {
    const awol = readFileSync("src/app/api/me/awol-notices/route.js", "utf8");
    expect(awol).not.toContain("checkProofs(");
  });
});

describe("7. emergency contact relationship", () => {
  it("Spouse, Parent, Child, Sibling, Guardian, Others", () => {
    expect(EMERGENCY_RELATIONSHIP_OPTIONS).toEqual(["Spouse", "Parent", "Child", "Sibling", "Guardian", "Others"]);
  });

  it("Others opens a text: stored as 'Others: <who>'", () => {
    expect(normalizeEmergencyContact({ emergency_contact_relationship: "Others", emergency_contact_relationship_other: " Cousin " }).emergency_contact_relationship).toBe("Others: Cousin");
    expect(normalizeEmergencyContact({ emergency_contact_relationship: "Others: Godmother" }).emergency_contact_relationship).toBe("Others: Godmother");
    expect(normalizeEmergencyContact({ emergency_contact_relationship: "spouse" }).emergency_contact_relationship).toBe("Spouse");
    expect(relationshipOtherError("Others")).toMatch(/Specify/);
    expect(relationshipOtherError("Others: Cousin")).toBeNull();
    const contact = { emergency_contact_name: "Maria Cruz", emergency_contact_relationship: "Others", emergency_contact_address: "12 Rizal St", emergency_contact_number: "09181234567" };
    expect(validateEmergencyContact(normalizeEmergencyContact(contact), "09171234567")).toMatch(/Specify the relationship/);
  });

  it("the retired words become Others with the old word kept", () => {
    for (const word of ["Relative", "Partner", "Friend"]) {
      expect(splitRelationship(word)).toEqual({ relationship: "Others", other: word });
      expect(normalizeEmergencyContact({ emergency_contact_relationship: word }).emergency_contact_relationship).toBe(`Others: ${word}`);
    }
    const sql = readFileSync("supabase/migrations/20261204010000_panel_revisions.sql", "utf8");
    expect(sql).toContain("WHERE emergency_contact_relationship IN ('Relative', 'Partner', 'Friend', 'Other');");
  });
});

// ─── Routes: each request type refused without proof, accepted with it ────────
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const ANA = "33333333-0000-4000-8000-0000000000a1";
const BEN = "33333333-0000-4000-8000-0000000000b2";
const HR = "22222222-0000-4000-8000-000000000001";
const ADMIN = "11111111-0000-4000-8000-0000000000a1";
const SA = "00000000-0000-4000-8000-0000000000aa";
const ACCT = "22222222-0000-4000-8000-0000000000c1";
const LOG = "44444444-0000-4000-8000-000000000001";
const manila = (days) => new Date(Date.now() + 8 * 3600e3 + days * 864e5).toISOString().slice(0, 10);
const who = {
  ana: { user_id: ANA, role: "employee", branch_id: A, full_name: "Ana Reyes" },
  ben: { user_id: BEN, role: "employee", branch_id: A, full_name: "Ben Cruz" },
  hr: { user_id: HR, role: "hr", branch_id: null, full_name: "Hana HR" },
  admin: { user_id: ADMIN, role: "admin", branch_id: A, full_name: "Ado Admin" },
  sa: { user_id: SA, role: "super_admin", branch_id: null, full_name: "Sam Super" },
  acct: { user_id: ACCT, role: "accountant", branch_id: A, full_name: "Acel Accountant" },
};
let createSessionToken;
let SESSION_COOKIE;
function req(as, path, method = "GET", body = null) {
  const token = createSessionToken({ ...as, email: `${as.user_id}@sacs.test`, session_id: `s-${as.user_id}` });
  const request = new Request(`https://sacs.test${path}`, {
    method, headers: { "Content-Type": "application/json", cookie: `${SESSION_COOKIE}=${token}` }, body: body ? JSON.stringify(body) : undefined,
  });
  request.nextUrl = new URL(request.url);
  return request;
}
const json = async (p) => { const r = await p; return { status: r.status, body: await r.json().catch(() => ({})) }; };

describe("routes: proof required, private, and the sick leave window", () => {
  beforeEach(async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.SESSION_SECRET = "test-secret-panel-revisions";
    resetDb();
    table("branches").push({ id: A, name: "Main", status: "active" });
    table("profiles").push(
      { id: ANA, role: "employee", branch_id: A, full_name: "Ana Reyes", employee_id: "SACS-001", archived: false, position: "Faculty" },
      { id: BEN, role: "employee", branch_id: A, full_name: "Ben Cruz", employee_id: "SACS-002", archived: false, position: "Faculty" },
      { id: HR, role: "hr", branch_id: null, full_name: "Hana HR", archived: false },
      { id: ADMIN, role: "admin", branch_id: A, full_name: "Ado Admin", archived: false },
      { id: SA, role: "super_admin", branch_id: null, full_name: "Sam Super", archived: false },
      { id: ACCT, role: "accountant", branch_id: A, full_name: "Acel Accountant", archived: false },
    );
    users.push(
      { id: ANA, email: "ana@sacs.test", user_metadata: { role: "employee", full_name: "Ana Reyes", branch_id: A } },
      { id: HR, email: "hr@sacs.test", user_metadata: { role: "hr", full_name: "Hana HR" } },
    );
    ({ createSessionToken, SESSION_COOKIE } = await import("@/lib/rbac/session"));
  });

  const leave = (over = {}) => ({ leave_type: "Vacation Leave", start_date: manila(10), end_date: manila(10), reason: "Family event", pay_status: "with_pay", ...over });

  it("leave: refused without proof, accepted with one or more files (stored privately in the filer's folder)", async () => {
    const { POST } = await import("@/app/api/employee/leave-requests/route");
    const none = await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", leave())));
    expect(none.status).toBe(400);
    expect(none.body).toMatchObject({ code: "proof_required", error: expect.stringMatching(/proof document/) });
    expect(table("leave_requests")).toHaveLength(0);

    const two = await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", leave({ proofs: [PDF_URL, PNG_URL] }))));
    expect(two.status).toBe(201);
    const row = table("leave_requests")[0];
    expect(row.proof_paths).toHaveLength(2);
    expect(row.proof_path).toBe(row.proof_paths[0]);
    row.proof_paths.forEach((p) => expect(p).toMatch(new RegExp(`^${ANA}/[0-9a-f-]{36}\\.(pdf|png)$`)));
    expect([...storage.keys()].sort()).toEqual(row.proof_paths.map((p) => `leave-proofs/${p}`).sort());
  });

  it("leave: a wrong file type or a file over 2 MB is refused, nothing stored", async () => {
    const { POST } = await import("@/app/api/employee/leave-requests/route");
    const svg = await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", leave({ proofs: [dataUrl("image/svg+xml", "<svg/>")] }))));
    expect(svg.status).toBe(400);
    const big = await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", leave({ proofs: [dataUrl("application/pdf", Buffer.concat([PDF, Buffer.alloc(PROOF_MAX_BYTES)]))] }))));
    expect(big.status).toBe(400);
    expect(storage.size).toBe(0);
    expect(table("leave_requests")).toHaveLength(0);
  });

  it("half day: refused without proof, accepted with it", async () => {
    const { POST } = await import("@/app/api/employee/leave-requests/route");
    const body = leave({ start_date: manila(3), end_date: manila(3), half_day: "AM", pay_status: "without_pay" });
    expect((await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", body)))).status).toBe(400);
    expect((await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", { ...body, proofs: [PDF_URL] })))).status).toBe(201);
  });

  it("maternity / bereavement and any other leave type also need proof", async () => {
    const { POST } = await import("@/app/api/employee/leave-requests/route");
    const bereavement = leave({ leave_type: "Bereavement Leave", start_date: manila(0), end_date: manila(1), event_relationship: "parent", event_date: manila(-1) });
    const refused = await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", bereavement)));
    expect(refused.body.code).toBe("proof_required");
  });

  it("sick leave: up to 3 days after the sick day, never earlier; other leave keeps 7 days ahead", async () => {
    const { POST } = await import("@/app/api/employee/leave-requests/route");
    const sick = (start) => leave({ leave_type: "Sick Leave", start_date: start, end_date: start, proofs: [PDF_URL] });
    expect((await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", sick(manila(-3)))))).status).toBe(201);
    const tooLate = await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", sick(manila(-4)))));
    expect(tooLate.status).toBe(400);
    expect(tooLate.body.code).toBe("sick_leave_window");
    const vacation = await json(POST(req(who.ana, "/api/employee/leave-requests", "POST", leave({ start_date: manila(2), end_date: manila(2), proofs: [PDF_URL] }))));
    expect(vacation.body.code).toBe("leave_advance_notice");
  });

  it("HR filing leave for an employee needs proof too", async () => {
    const { POST } = await import("@/app/api/employee/leave-requests/route");
    const forAna = leave({ employee_id: ANA, employee_name: "Ana Reyes" });
    expect((await json(POST(req(who.hr, "/api/employee/leave-requests", "POST", forAna)))).body.code).toBe("proof_required");
  });

  it("overtime: refused without proof, accepted with it", async () => {
    const { POST } = await import("@/app/api/employee/overtime-requests/route");
    const body = { request_date: manila(3), planned_start: "17:00", planned_end: "19:00", reason: "Grading" };
    const none = await json(POST(req(who.ana, "/api/me/overtime-requests", "POST", body)));
    expect(none.status).toBe(400);
    expect(none.body.code).toBe("proof_required");
    const ok = await json(POST(req(who.ana, "/api/me/overtime-requests", "POST", { ...body, proofs: [PNG_URL] })));
    expect(ok.status).toBe(201);
    expect(table("overtime_requests")[0].proof_paths).toHaveLength(1);
  });

  it("attendance correction: refused without proof, accepted with it; the old proof-less request is refused", async () => {
    table("attendance_logs").push({ id: LOG, employee_id: ANA, branch_id: A, log_date: manila(-1), status: "Incomplete", time_in: `${manila(-1)}T00:00:00.000Z`, time_out: null });
    table("attendance_corrections").push({ id: "corr-1", employee_id: ANA });
    rpc.results.attendance_request_correction_v2 = () => ({ data: { id: "corr-1", employee_name: "Ana Reyes" }, error: null });
    const { POST } = await import("@/app/api/attendance/corrections/route");
    const body = { log_id: LOG, fix_type: "missing_out", time_out: "17:00", reason_code: "forgot_out" };
    const none = await json(POST(req(who.ana, "/api/attendance/corrections", "POST", body)));
    expect(none.status).toBe(400);
    expect(none.body.code).toBe("proof_required");
    const ok = await json(POST(req(who.ana, "/api/attendance/corrections", "POST", { ...body, proofs: [PDF_URL] })));
    expect(ok.status).toBe(200);
    expect(table("attendance_corrections").find((c) => c.id === "corr-1").proof_paths).toHaveLength(1);
    const legacy = await json(POST(req(who.ana, "/api/attendance/corrections", "POST", { log_id: LOG, corrected_time: "17:00", reason: "Forgot to tap" })));
    expect(legacy.status).toBe(400);
  });

  it("proof files: HR, the Super Admin and the filer only", async () => {
    const path = `${ANA}/0b7c6a1e-1f2d-4c3b-9a8e-123456789abc.pdf`;
    storage.set(`leave-proofs/${path}`, { bytes: PDF, contentType: "application/pdf" });
    const id = "55555555-0000-4000-8000-000000000001";
    table("leave_requests").push({ id, employee_id: ANA, employee_name: "Ana Reyes", branch_id: A, leave_type: "Sick Leave", status: "pending_admin", proof_path: path, proof_paths: [path] });
    const { GET } = await import("@/app/api/hr/leave-requests/proof/route");
    const as = (w) => json(GET(req(w, `/api/hr/leave-requests/proof?id=${id}`)));
    for (const w of [who.hr, who.sa, who.ana]) {
      const r = await as(w);
      expect(r.status, w.role).toBe(200);
      expect(r.body).toMatchObject({ count: 1, index: 0, proof_url: expect.stringMatching(/^data:application\/pdf;base64,/) });
    }
    for (const w of [who.admin, who.acct, who.ben]) expect((await as(w)).status, w.full_name).toBe(403);
  });
});
