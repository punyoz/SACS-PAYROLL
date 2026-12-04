"use client";

import * as React from "react";
import { ArchiveIcon, ArchiveRestoreIcon, Loader2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/portal/confirm-dialog";
import { DatePicker } from "@/components/portal/date-picker";
import { LicenseSection } from "@/components/portal/license-section";
import { SeparateEmployeeDialog } from "./separate-employee-dialog";
import { ClassificationDialog } from "./classification-dialog";
import { SearchableSelect } from "@/components/portal/searchable-select";
import { RelationshipField } from "@/components/portal/relationship-field";
import { relationshipOtherError } from "@/lib/employees/emergency-contact";
import { positionCategoryError, positionsForCategory } from "@/lib/hr/positions";
import { usePortalSession } from "@/components/portal/session";
import { apiFetch, jsonBody } from "@/lib/portal/api";
import { digitsOnly, formatDigitField } from "@/lib/portal/format";
import { cleanNameInput, NAME_TYPING_HINT, PERSON_NAME_PATTERN, PERSON_NAME_RULE } from "@/lib/person-name";
import { cn } from "@/lib/utils";
import { EMAIL_MAX, SALARY_MAX, TIN_RULE, isTinLength, pesoLimit } from "@/lib/input-limits";

/*
 * Add Employee / Edit Employee Information (openHrAddEmployeeModal,
 * openHrEditEmployeeModal, collectHrEmployeeForm, toggleArchiveHrEmployee,
 * public/legacy/js/hr.js). The rules mirror src/lib/employees/record.js and
 * emergency-contact.js so problems show before submitting; the server
 * applies the same rules and has the final say.
 *   Add:  POST  /api/admin/employees
 *   Edit: PATCH /api/hr/employees
 *   Archive / restore: PATCH /api/admin/employees { id, action }
 */

const MIN_WORKING_AGE = 15;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// The shared rule for a person's name (src/lib/person-name.js): no digits.
const NAME = PERSON_NAME_PATTERN;

const SUFFIXES = ["Jr.", "Sr.", "II", "III", "IV", "V"];
const SEXES = ["Male", "Female"];
const CIVIL = ["Single", "Married", "Widowed", "Legally Separated", "Annulled"];
const TYPES = ["Teaching", "Non-Teaching"];
const EMPLOYMENT_TYPES = ["Full-time"]; // no part-time employees (2026-11-23); not shown
// Panel revision 2026-12-04: Regular or Probationary only.
const EMPLOYMENT_STATUSES = ["Regular", "Probationary"];
const NONE = "__none__";

const DIGIT_SPEC = {
  cp_number: "cp_number",
  emergency_contact_number: "emergency_contact_number",
  sss_number: "sss_number",
  philhealth_number: "philhealth_number",
  pagibig_number: "pagibig_number",
  tin_number: "tin_number",
};

const LABELS = {
  first_name: "First name", middle_initial: "Middle name", last_name: "Last name", suffix: "Suffix", email: "Email",
  role: "Role", employee_status: "Account status", branch_id: "Branch", date_of_birth: "Date of birth", sex: "Sex",
  civil_status: "Civil status", employee_type: "Category", position: "Position", employment_type: "Employment type",
  employment_status: "Employment status", date_hired: "Date hired", basic_salary: "Basic salary", address: "Home address",
  cp_number: "Contact number", emergency_contact_name: "Contact person", emergency_contact_relationship: "Relationship",
  emergency_contact_number: "Emergency contact number", emergency_contact_address: "Emergency contact address",
  sss_number: "SSS number", philhealth_number: "PhilHealth number", pagibig_number: "Pag-IBIG number", tin_number: "TIN",
  contract_end_date: "Contract end date",
};

const REQUIRED_COMMON = [
  // Employment type is not asked (everyone is Full-time; the server sets it): never required here (2026-12-04 fix).
  "first_name", "last_name", "email", "employee_status", "date_of_birth", "sex", "civil_status", "employee_type", "position",
  "employment_status", "date_hired", "address", "cp_number", "sss_number", "philhealth_number",
  "pagibig_number", "tin_number",
];
const REQUIRED_CREATE = [
  ...REQUIRED_COMMON, "role", "branch_id", "basic_salary",
  "emergency_contact_name", "emergency_contact_relationship", "emergency_contact_number", "emergency_contact_address",
];

// "Employee" is not a position (2026-12-04): only an Accountant gets a default.
const positionForRole = (role) => (String(role || "").toLowerCase() === "accountant" ? "Accountant" : "");

function parseDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === value ? date : null;
}

function yearsBetween(earlier, later) {
  let years = later.getUTCFullYear() - earlier.getUTCFullYear();
  if (later.getUTCMonth() < earlier.getUTCMonth() || (later.getUTCMonth() === earlier.getUTCMonth() && later.getUTCDate() < earlier.getUTCDate())) years -= 1;
  return years;
}

/** Pick an option case-insensitively (setHrSelectValue). */
function pick(options, value) {
  const wanted = String(value || "").toLowerCase();
  return options.find((o) => o.toLowerCase() === wanted) || "";
}

function emptyValues() {
  return {
    first_name: "", middle_initial: "", last_name: "", suffix: "", email: "", role: "employee", employee_status: "Active", branch_id: "",
    date_of_birth: "", sex: "", civil_status: "", employee_type: "", position: "", employment_type: "", employment_status: "",
    date_hired: "", basic_salary: "", address: "", cp_number: "", emergency_contact_name: "", emergency_contact_relationship: "",
    emergency_contact_number: "", emergency_contact_address: "", sss_number: "", philhealth_number: "", pagibig_number: "",
    tin_number: "", contract_end_date: "",
  };
}

function valuesFromEmployee(e) {
  const values = emptyValues();
  Object.assign(values, {
    first_name: e.first_name || "",
    middle_initial: e.middle_name || "",
    last_name: e.last_name || "",
    suffix: pick(SUFFIXES, e.suffix),
    email: e.email || "",
    date_of_birth: e.date_of_birth || "",
    sex: pick(SEXES, e.sex),
    civil_status: pick(CIVIL, e.civil_status),
    employee_type: pick(TYPES, e.employee_type),
    position: e.position || positionForRole(e.role),
    employment_type: pick(EMPLOYMENT_TYPES, e.employment_type),
    employment_status: pick(EMPLOYMENT_STATUSES, e.employment_status),
    employee_status: pick(["Active", "Pending", "On Leave", "Inactive", "AWOL", "Separated"], e.employee_status || "Active") || "Active",
    date_hired: e.date_hired || "",
    address: e.address || "",
    emergency_contact_name: e.emergency_contact_name || "",
    // As stored ("Spouse", "Others: Cousin"); a retired word shows as Others with the word kept.
    emergency_contact_relationship: e.emergency_contact_relationship || "",
    emergency_contact_address: e.emergency_contact_address || "",
  });
  // A record from before the name parts were stored: best-effort split of full_name.
  if (!e.first_name && !e.last_name && e.full_name) {
    const parts = String(e.full_name).trim().split(/\s+/);
    values.first_name = parts[0] || "";
    values.last_name = parts.length > 1 ? parts[parts.length - 1] : "";
    values.middle_initial = parts.length > 2 ? parts.slice(1, -1).join(" ") : "";
  }
  Object.entries(DIGIT_SPEC).forEach(([key, spec]) => { values[key] = formatDigitField(e[key], spec); });
  return values;
}

/** Field errors and a summary line (collectHrEmployeeForm). Returns { errors, summary, payload }. */
function validate(values, { creating, ecOnFile }) {
  const errors = {};
  const required = creating ? REQUIRED_CREATE : REQUIRED_COMMON;
  const missing = required.filter((key) => !String(values[key] ?? "").trim());
  missing.forEach((key) => { errors[key] = "This field is required."; });
  if (missing.length) {
    return { errors, summary: `Please complete the required field${missing.length > 1 ? "s" : ""}: ${missing.map((k) => LABELS[k]).join(", ")}.` };
  }

  const v = (key) => String(values[key] ?? "").trim();
  const fail = (key, message) => ({ errors: { [key]: message }, summary: message });

  const positionMismatch = positionCategoryError(v("employee_type"), v("position"));
  if (positionMismatch) return fail("position", positionMismatch);
  if (!NAME.test(v("first_name"))) return fail("first_name", `First name may contain ${PERSON_NAME_RULE}.`);
  if (v("middle_initial") && !NAME.test(v("middle_initial"))) return fail("middle_initial", `Middle name may contain ${PERSON_NAME_RULE}.`);
  if (!NAME.test(v("last_name"))) return fail("last_name", `Last name may contain ${PERSON_NAME_RULE}.`);
  if (!EMAIL.test(v("email"))) return fail("email", "Enter a valid email address.");

  const now = new Date();
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const birth = parseDate(v("date_of_birth"));
  if (!birth) return fail("date_of_birth", "Date of birth is not a valid date.");
  if (birth >= today) return fail("date_of_birth", "Date of birth must be in the past.");
  if (yearsBetween(birth, today) < MIN_WORKING_AGE) return fail("date_of_birth", `The employee must be at least ${MIN_WORKING_AGE} years old.`);
  const hired = parseDate(v("date_hired"));
  if (!hired) return fail("date_hired", "Date hired is not a valid date.");
  if (yearsBetween(birth, hired) < MIN_WORKING_AGE) return fail("date_hired", `Date hired must be on or after the employee's ${MIN_WORKING_AGE}th birthday.`);

  let basicSalary;
  if (creating) {
    basicSalary = Number(v("basic_salary"));
    if (!(basicSalary > 0) || basicSalary > SALARY_MAX) return fail("basic_salary", `Basic salary must be greater than 0 and at most ${pesoLimit(SALARY_MAX)}.`);
  }
  if (v("address").length < 5) return fail("address", "Enter the complete home address.");

  const cp = digitsOnly(v("cp_number"));
  if (!/^09\d{9}$/.test(cp)) return fail("cp_number", "Contact number must be an 11-digit PH mobile number starting with 09.");
  const sss = digitsOnly(v("sss_number"));
  if (sss.length !== 10) return fail("sss_number", "SSS number must be exactly 10 digits.");
  const philhealth = digitsOnly(v("philhealth_number"));
  if (philhealth.length !== 12) return fail("philhealth_number", "PhilHealth number must be exactly 12 digits.");
  const pagibig = digitsOnly(v("pagibig_number"));
  if (pagibig.length !== 12) return fail("pagibig_number", "Pag-IBIG number must be exactly 12 digits.");
  const tin = digitsOnly(v("tin_number"));
  if (!isTinLength(tin)) return fail("tin_number", TIN_RULE);

  // Required on Add. On Edit a record with none on file may stay blank, but
  // once any field is filled, or one is already on file, all four must be valid.
  const ecNumber = digitsOnly(v("emergency_contact_number"));
  const ecTouched = ["emergency_contact_name", "emergency_contact_relationship", "emergency_contact_address"].some((k) => v(k)) || Boolean(ecNumber);
  if (creating || ecTouched || ecOnFile) {
    if (!v("emergency_contact_name")) return fail("emergency_contact_name", "Emergency contact person is required.");
    if (!NAME.test(v("emergency_contact_name"))) return fail("emergency_contact_name", `Emergency contact name may contain ${PERSON_NAME_RULE}.`);
    if (!v("emergency_contact_relationship")) return fail("emergency_contact_relationship", "Select the emergency contact's relationship.");
    const relationshipError = relationshipOtherError(v("emergency_contact_relationship"));
    if (relationshipError) return fail("emergency_contact_relationship", relationshipError);
    if (v("emergency_contact_address").length < 5) return fail("emergency_contact_address", "Enter the emergency contact's complete address.");
    if (!/^09\d{9}$/.test(ecNumber)) return fail("emergency_contact_number", "Emergency contact number must be an 11-digit PH mobile number starting with 09.");
    if (ecNumber === cp) return fail("emergency_contact_number", "Emergency contact number must be different from the employee's own number.");
  }

  const payload = {
    first_name: v("first_name"), middle_initial: v("middle_initial"), last_name: v("last_name"), suffix: v("suffix"), email: v("email"),
    date_of_birth: v("date_of_birth"), sex: v("sex"), civil_status: v("civil_status"), employee_type: v("employee_type"),
    position: v("position"), employment_status: v("employment_status"),
    employee_status: v("employee_status"), date_hired: v("date_hired"), address: v("address"), cp_number: cp,
    sss_number: sss, philhealth_number: philhealth, pagibig_number: pagibig, tin_number: tin,
  };
  if (creating) {
    payload.role = v("role");
    payload.branch_id = v("branch_id");
    payload.basic_salary = basicSalary;
  }
  payload.emergency_contact_name = v("emergency_contact_name");
  payload.emergency_contact_relationship = v("emergency_contact_relationship");
  payload.emergency_contact_address = v("emergency_contact_address");
  payload.emergency_contact_number = ecNumber;
  return { errors: {}, summary: "", payload };
}

function Section({ children }) {
  return (
    <div className="pt-2 sm:col-span-2">
      <Separator className="mb-3" />
      <p className="text-xs font-semibold tracking-wide text-gold-text uppercase">{children}</p>
    </div>
  );
}

export function EmployeeFormDialog({ mode, employee, branches, defaultBranch, branchName, open, onOpenChange, onSaved }) {
  const { notify } = usePortalSession();
  const creating = mode === "add";
  const [values, setValues] = React.useState(emptyValues);
  const [errors, setErrors] = React.useState({});
  const [hints, setHints] = React.useState({});
  const [feedback, setFeedback] = React.useState({ text: "", tone: "" });
  const [busy, setBusy] = React.useState(false);
  const [archiving, setArchiving] = React.useState(false);
  // Separate (resigned, end of contract, …): src/app/hr/separate-employee-dialog.jsx.
  const [separating, setSeparating] = React.useState(false);
  // Category / status / type change with a date and a reason (Part A): classification-dialog.jsx.
  const [classifying, setClassifying] = React.useState(false);
  const classLocked = !creating && Boolean(employee?.employee_type && employee?.employment_status);
  const [confirmDialog, confirm] = useConfirm();
  // Positions HR picks from and adds to (alpha test B3, /api/hr/positions).
  const [positions, setPositions] = React.useState([]);
  const [newPosition, setNewPosition] = React.useState({ open: false, name: "", error: "", busy: false });
  // Each opening is its own session: the close after a save never closes a form opened since (2026-12-04:
  // HR closed it, opened Add employee again, and the timer closed the new form with what was typed).
  const session = React.useRef(0);
  React.useEffect(() => { if (open) session.current += 1; }, [open]);
  const closeAfterSave = (ms) => {
    const mine = session.current;
    setTimeout(() => { onSaved(); if (session.current === mine) onOpenChange(false); }, ms);
  };
  React.useEffect(() => {
    if (!open) return;
    setNewPosition({ open: false, name: "", error: "", busy: false });
    apiFetch("/api/hr/positions").then((r) => (r.ok ? r.json() : { positions: [] })).then((d) => setPositions(d.positions || [])).catch(() => {});
  }, [open]);
  async function addPosition() {
    const name = newPosition.name.trim().replace(/\s+/g, " ");
    if (name.length < 2) { setNewPosition((c) => ({ ...c, error: "Type the position (2 to 80 characters)." })); return; }
    const existing = positions.find((p) => p.toLowerCase() === name.toLowerCase());
    if (existing) {
      setValues((c) => ({ ...c, position: existing }));
      setNewPosition({ open: false, name: "", error: "", busy: false });
      notify("Position Already Listed", `"${existing}" is already in the list and was chosen.`, "info");
      return;
    }
    setNewPosition((c) => ({ ...c, busy: true, error: "" }));
    try {
      const response = await apiFetch("/api/hr/positions", jsonBody("POST", { name }));
      const data = await response.json().catch(() => ({}));
      if (!response.ok && data.code !== "duplicate") throw new Error(data.error || "The position could not be added.");
      const saved = data.name || name;
      setPositions((list) => [...new Set([...list, saved])].sort((a, b) => a.localeCompare(b)));
      setValues((c) => ({ ...c, position: saved }));
      setNewPosition({ open: false, name: "", error: "", busy: false });
      notify(data.code === "duplicate" ? "Position Already Listed" : "Position Added", data.code === "duplicate" ? `"${saved}" is already in the list and was chosen.` : `"${saved}" was added to the list.`, data.code === "duplicate" ? "info" : "success");
    } catch (error) {
      setNewPosition((c) => ({ ...c, busy: false, error: error.message }));
    }
  }
  const activeBranches = (branches || []).filter((b) => String(b.status || "Active").toLowerCase() === "active");

  React.useEffect(() => {
    if (!open) return;
    setErrors({});
    setHints({});
    setBusy(false);
    setArchiving(false);
    if (creating) {
      const next = emptyValues();
      if (defaultBranch && activeBranches.some((b) => b.id === defaultBranch)) next.branch_id = defaultBranch;
      setValues(next);
      setFeedback({ text: "", tone: "" });
    } else if (employee) {
      const next = valuesFromEmployee(employee);
      setValues(next);
      const missing = REQUIRED_COMMON.filter((key) => !String(next[key] ?? "").trim());
      setFeedback(missing.length
        ? { text: `This record is incomplete: ${missing.map((k) => LABELS[k]).join(", ")}. Fill these in to save.`, tone: "info" }
        : { text: "", tone: "" });
    }
    // Reset only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, employee, creating]);

  const set = (key, value) => {
    setValues((current) => {
      const next = { ...current, [key]: value };
      // A role change moves only a default position (Accountant).
      if (key === "role" && ["", "employee", "accountant"].includes(String(current.position || "").toLowerCase())) next.position = positionForRole(value);
      // A category change clears a position that does not fit it (Teaching: Faculty or Department Head only).
      if (key === "employee_type" && positionCategoryError(value, next.position)) next.position = "";
      return next;
    });
    if (errors[key] && String(value || "").trim()) setErrors((current) => ({ ...current, [key]: "" }));
  };

  const setName = (key, raw) => {
    const { value: cleaned, removed } = cleanNameInput(raw);
    setHints((current) => ({ ...current, [key]: removed ? NAME_TYPING_HINT : "" }));
    set(key, cleaned);
  };

  async function submit(event) {
    event.preventDefault();
    const result = validate(creating ? values : { ...values, position: values.position }, {
      creating,
      ecOnFile: !creating && Boolean(employee?.emergency_contact_name),
    });
    setErrors(result.errors);
    if (!result.payload) {
      setFeedback({ text: result.summary, tone: "error" });
      const first = Object.keys(result.errors)[0];
      document.getElementById(`emp-form-${first}`)?.focus();
      return;
    }
    setBusy(true);
    setFeedback({ text: creating ? "Creating employee…" : "Saving…", tone: "info" });
    try {
      let response = creating
        ? await apiFetch("/api/admin/employees", jsonBody("POST", result.payload))
        : await apiFetch("/api/hr/employees", jsonBody("PATCH", { ...result.payload, id: employee.id, expected_updated_at: employee.updated_at || undefined }));
      let data = await response.json().catch(() => ({}));
      // Same name and birthday as someone on file: HR confirms it is another person.
      if (creating && response.status === 409 && data.code === "possible_duplicate") {
        const ok = await confirm({ title: "Possible duplicate employee", description: data.error, confirmLabel: "Create anyway" });
        if (!ok) { setFeedback({ text: "Not created.", tone: "info" }); return; }
        response = await apiFetch("/api/admin/employees", jsonBody("POST", { ...result.payload, confirm_duplicate: true }));
        data = await response.json().catch(() => ({}));
      }
      if (!response.ok) throw new Error(data.error || (creating ? "Failed to create employee." : "Update failed."));
      if (creating) {
        const created = data.employee || {};
        setFeedback({ text: `${created.full_name || "Employee"} created (${created.employee_id || "ID pending"}). They will be asked to change their default password on first sign-in.`, tone: "success" });
        notify("Employee Created", `${created.full_name || "New employee"} has been added.`, "success");
        closeAfterSave(1200);
      } else {
        setFeedback({ text: "Employee updated successfully.", tone: "success" });
        notify("Employee Updated", `${result.payload.first_name} ${result.payload.last_name}'s record was saved.`, "success");
        closeAfterSave(700);
      }
    } catch (error) {
      setFeedback({ text: error.message, tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function toggleArchive() {
    if (!employee) return;
    const action = employee.archived ? "restore" : "archive";
    const name = employee.full_name || "this employee";
    const ok = await confirm(action === "archive"
      ? { title: "Archive this employee?", description: `${name} will be signed out, will not be able to sign in or tap RFID, and will move to the Archived list. Payroll and attendance history is kept.`, confirmLabel: "Archive", destructive: true }
      : { title: "Restore this employee?", description: `${name} will be able to sign in and tap RFID again.`, confirmLabel: "Restore" });
    if (!ok) return;
    setArchiving(true);
    try {
      const response = await apiFetch("/api/admin/employees", jsonBody("PATCH", { id: employee.id, action }));
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Failed to ${action} employee.`);
      notify(action === "archive" ? "Employee Archived" : "Employee Restored", action === "archive" ? `${name} was moved to Archived.` : `${name} is active again.`, action === "archive" ? "info" : "success");
      onOpenChange(false);
      onSaved();
    } catch (error) {
      setFeedback({ text: error.message, tone: "error" });
      setArchiving(false);
    }
  }

  const field = (key, children, { wide = false, required = false, hint } = {}) => (
    <div className={cn("space-y-2", wide && "sm:col-span-2")}>
      <Label htmlFor={`emp-form-${key}`}>{LABELS[key]}{required ? <span className="text-destructive" aria-hidden="true"> *</span> : null}</Label>
      {children}
      {errors[key] ? <p id={`emp-form-${key}-error`} className="text-sm text-destructive">{errors[key]}</p>
        : hints[key] ? <p className="text-xs text-warning">{hints[key]}</p>
          : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );

  const aria = (key) => ({ id: `emp-form-${key}`, "aria-invalid": errors[key] ? true : undefined, "aria-describedby": errors[key] ? `emp-form-${key}-error` : undefined });

  const text = (key, props = {}) => <Input {...aria(key)} value={values[key]} onChange={(e) => set(key, e.target.value)} {...props} />;
  const name = (key, props = {}) => <Input {...aria(key)} value={values[key]} onChange={(e) => setName(key, e.target.value)} maxLength={50} autoComplete="off" {...props} />;
  const digits = (key, props = {}) => <Input {...aria(key)} inputMode="numeric" value={values[key]} onChange={(e) => set(key, formatDigitField(e.target.value, DIGIT_SPEC[key]))} {...props} />;
  const readOnly = (key, value) => <Input id={`emp-form-${key}`} value={value} readOnly tabIndex={-1} className="bg-muted text-muted-foreground" />;
  const select = (key, options, placeholder, { allowNone = false } = {}) => (
    <Select value={values[key] || (allowNone ? NONE : "")} onValueChange={(value) => set(key, value === NONE ? "" : value)}>
      <SelectTrigger {...aria(key)} className="w-full"><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>
        {allowNone ? <SelectItem value={NONE}>{placeholder}</SelectItem> : null}
        {options.map((option) => (typeof option === "string"
          ? <SelectItem key={option} value={option}>{option}</SelectItem>
          : <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>))}
      </SelectContent>
    </Select>
  );
  const date = (key) => <DatePicker {...aria(key)} value={values[key]} onChange={(value) => set(key, value)} />;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{creating ? "Add employee" : "Edit employee information"}</DialogTitle>
            <DialogDescription>
              {creating
                ? "Creates an Employee or Accountant account and their 201 record. Fields marked * are required."
                : "Update this employee's 201 record. Fields marked * are required."}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={submit} noValidate className="grid items-start gap-4 sm:grid-cols-2">
            <p className="text-xs font-semibold tracking-wide text-gold-text uppercase sm:col-span-2">Account</p>
            {field("first_name", name("first_name", { placeholder: "e.g. Juan" }), { required: true })}
            {field("middle_initial", name("middle_initial", { placeholder: "e.g. Santos" }))}
            {field("last_name", name("last_name", { placeholder: "e.g. Dela Cruz" }), { required: true })}
            {field("suffix", select("suffix", SUFFIXES, "None", { allowNone: true }))}
            {field("email", text("email", { type: "email", maxLength: EMAIL_MAX, placeholder: "e.g. juan.delacruz@example.com", autoComplete: "off" }), { wide: true, required: true })}
            {creating ? (
              <>
                {field("role", select("role", [{ value: "employee", label: "Employee" }, { value: "accountant", label: "Accountant" }], "Select role"), { required: true })}
                {field("employee_status", select("employee_status", ["Active", "Pending"], "Select status"), { required: true })}
                {field("branch_id", select("branch_id", activeBranches.map((b) => ({ value: b.id, label: b.name })), activeBranches.length ? "Select branch" : "No active branches — ask the Super Admin to add one"), { wide: true, required: true })}
              </>
            ) : (
              <>
                <div className="space-y-2"><Label htmlFor="emp-form-employee_id">Employee ID</Label>{readOnly("employee_id", employee?.employee_id || "—")}</div>
                <div className="space-y-2"><Label htmlFor="emp-form-role_label">Role</Label>{readOnly("role_label", employee?.role === "accountant" ? "Accountant" : "Employee")}</div>
                <div className="space-y-2 sm:col-span-2"><Label htmlFor="emp-form-branch_label">Branch</Label>{readOnly("branch_label", branchName(employee?.branch_id) || "Unassigned")}</div>
              </>
            )}

            <Section>Personal information</Section>
            {field("date_of_birth", date("date_of_birth"), { required: true })}
            {field("sex", select("sex", SEXES, "Select sex"), { required: true })}
            {field("civil_status", select("civil_status", CIVIL, "Select civil status"), { wide: true, required: true })}

            <Section>Employment</Section>
            {field("employee_type", classLocked ? readOnly("employee_type", values.employee_type) : select("employee_type", TYPES, "Select type"), { required: true })}
            {/* Maintenance is a position, chosen below (2026-11-24): no Group field. */}
            {field("position", (
              <div className="space-y-2">
                <SearchableSelect id="emp-form-position" label="Position" value={values.position || ""} onValueChange={(v) => set("position", v)}
                  placeholder="Select position" searchPlaceholder="Search positions…"
                  options={[...new Set([...(values.position && !positionCategoryError(values.employee_type, values.position) ? [values.position] : []), ...positionsForCategory(values.employee_type, positions)])]
                    .sort((a, b) => a.localeCompare(b)).map((p) => ({ value: p, label: p }))}
                  aria-invalid={errors.position ? true : undefined} aria-describedby={errors.position ? "emp-form-position-error" : undefined} />
                {values.employee_type === "Teaching" ? null : newPosition.open ? (
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input id="emp-form-new-position" aria-label="New position" maxLength={80} autoFocus placeholder="e.g. Teacher I" value={newPosition.name}
                      onChange={(e) => setNewPosition((c) => ({ ...c, name: e.target.value, error: "" }))}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addPosition(); } }} />
                    <div className="flex gap-2">
                      <Button type="button" size="sm" onClick={addPosition} disabled={newPosition.busy}>{newPosition.busy ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null}Add</Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => setNewPosition({ open: false, name: "", error: "", busy: false })}>Cancel</Button>
                    </div>
                  </div>
                ) : (
                  <Button type="button" variant="link" size="sm" className="h-auto px-0" onClick={() => setNewPosition({ open: true, name: "", error: "", busy: false })}>+ Add a position</Button>
                )}
                {newPosition.error ? <p className="text-sm text-destructive" role="alert">{newPosition.error}</p> : null}
              </div>
            ), { required: true, hint: values.employee_type === "Teaching"
              ? "Teaching staff: Faculty or Department Head."
              : "Pick from the list, or add one. The list never repeats a position, whatever the capitals." })}
            {field("employment_status", classLocked ? readOnly("employment_status", values.employment_status) : select("employment_status", EMPLOYMENT_STATUSES, "Select employment status"), { required: true })}
            {classLocked ? (
              <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setClassifying(true)}>Change status…</Button>
                {employee?.classification_unconfirmed ? <span className="text-xs font-medium text-warning">Needs HR confirmation</span> : null}
                <span className="text-xs text-muted-foreground">Changes take effect on a date you choose, with a reason; the history is kept.</span>
              </div>
            ) : null}
            {field("date_hired", date("date_hired"), { required: true })}
            {creating
              ? field("basic_salary", text("basic_salary", { type: "number", min: "0.01", max: String(SALARY_MAX), step: "0.01", inputMode: "decimal", placeholder: "e.g. 18500" }), { required: true, hint: "Monthly, in pesos." })
              : ["AWOL", "Separated"].includes(values.employee_status)
                // Set by the AWOL case flow only (HR → AWOL Cases).
                ? field("employee_status", readOnly("employee_status", values.employee_status), { required: true, hint: "Changed only through the AWOL case." })
                : field("employee_status", select("employee_status", ["Active", "Pending", "On Leave", "Inactive"], "Select status"), { required: true })}
            {values.employee_type === "Teaching" ? (creating
              ? <p className="text-xs text-muted-foreground sm:col-span-2">Licensed teacher: save the employee first, then turn it on here. HR verifies the PRC license before the subsidy starts.</p>
              : employee?.id ? <LicenseSection employeeId={employee.id} /> : null) : null}

            <Section>Address &amp; contact</Section>
            {field("address", <Textarea {...aria("address")} rows={2} maxLength={200} placeholder="House no., street, barangay, city/municipality, province" value={values.address} onChange={(e) => set("address", e.target.value)} />, { wide: true, required: true })}
            {field("cp_number", digits("cp_number", { type: "tel", placeholder: "e.g. 0917 123 4567" }), { wide: true, required: true })}

            <Section>Emergency contact</Section>
            {!creating && !employee?.emergency_contact_name ? (
              <p className="-mt-2 text-xs text-muted-foreground sm:col-span-2">No emergency contact on file for this employee yet. Fill in all four fields to add one.</p>
            ) : null}
            {field("emergency_contact_name", name("emergency_contact_name", { maxLength: 100, placeholder: "e.g. Maria Dela Cruz" }), { required: creating })}
            {field("emergency_contact_relationship", (
              <RelationshipField id="emp-form-emergency_contact_relationship" value={values.emergency_contact_relationship} onChange={(v) => set("emergency_contact_relationship", v)}
                allowNone={!creating} invalid={Boolean(errors.emergency_contact_relationship)} describedBy={aria("emergency_contact_relationship")["aria-describedby"]} />
            ), { required: creating })}
            {field("emergency_contact_number", digits("emergency_contact_number", { type: "tel", placeholder: "e.g. 0918 765 4321" }), { wide: true, required: creating })}
            {field("emergency_contact_address", <Textarea {...aria("emergency_contact_address")} rows={2} maxLength={200} placeholder="House no., street, barangay, city/municipality, province" value={values.emergency_contact_address} onChange={(e) => set("emergency_contact_address", e.target.value)} />, { wide: true, required: creating })}

            <Section>Government ID numbers</Section>
            {field("sss_number", digits("sss_number", { placeholder: "e.g. 12-3456789-0" }), { required: true })}
            {field("philhealth_number", digits("philhealth_number", { placeholder: "e.g. 12-345678901-2" }), { required: true })}
            {field("pagibig_number", digits("pagibig_number", { placeholder: "e.g. 1234-5678-9012" }), { required: true })}
            {field("tin_number", digits("tin_number", { placeholder: "e.g. 123-456-789-000" }), { required: true })}

            {feedback.text ? (
              <Alert variant={feedback.tone === "error" ? "destructive" : "default"} className={cn("sm:col-span-2", feedback.tone === "success" && "border-success/40 text-success")}>
                <AlertDescription className={cn(feedback.tone === "success" && "text-success")}>{feedback.text}</AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter className="gap-2 sm:col-span-2 sm:gap-2">
              {!creating && employee ? (
                <Button type="button" variant={employee.archived ? "secondary" : "destructive"} className="sm:mr-auto" onClick={toggleArchive} disabled={archiving || busy}>
                  {archiving ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : employee.archived ? <ArchiveRestoreIcon aria-hidden="true" /> : <ArchiveIcon aria-hidden="true" />}
                  {employee.archived ? "Restore employee" : "Archive employee"}
                </Button>
              ) : null}
              {!creating && employee && !employee.archived && employee.employee_status !== "Separated" ? (
                <Button type="button" variant="outline" onClick={() => setSeparating(true)} disabled={archiving || busy}>Separate…</Button>
              ) : null}
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={busy || archiving}>
                {busy ? <><Loader2Icon className="animate-spin" aria-hidden="true" />{creating ? "Creating…" : "Saving…"}</> : creating ? "Create employee" : "Save changes"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {employee ? <ClassificationDialog employee={employee} open={classifying} onOpenChange={setClassifying} onSaved={onSaved} /> : null}
      <SeparateEmployeeDialog employee={separating ? employee : null} onClose={() => setSeparating(false)} onDone={() => { onOpenChange(false); onSaved(); }} />
      {confirmDialog}
    </>
  );
}
