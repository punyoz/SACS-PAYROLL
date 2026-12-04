import { computeSubstitutionPay, lateSubstitutions, readSubstitutionSettings, weekOf } from "@/lib/substitutions/pay";
import { NextResponse } from "next/server";
import { sanitizeError } from "@/lib/api-error";
import { floorNetPay } from "@/lib/payroll/net-pay";
import crypto from "node:crypto";
import { normalizeText } from "@/lib/auth/normalize";
import { appendAuditLog } from "@/lib/audit/store";
import { correctionsDue, loadFlagTaxRows } from "@/lib/payroll/run-service";
import { hrAccountIds, notify } from "@/lib/branch-requests-server";
import { readLeaveRequestsWithoutProof } from "@/lib/leave-requests/store";
import { listUsersCached } from "@/lib/auth/users-cache";
import { collapseDailyTaps } from "@/lib/attendance/taps";
import { requirePermission } from "@/lib/rbac/guard";
import { SCOPE_ALL } from "@/lib/rbac/permissions";
import { formatDateKey, generationWindow, loadPayCalendar } from "@/lib/payroll/generation-window";
import { loadPayslipSchedule } from "@/lib/payroll/schedule";
import { loadLoanContext, scheduleLoans } from "@/lib/payroll/loans";
import { DEFAULT_BENEFITS_CEILING, loadSubsidyContext, subsidyForPayslip } from "@/lib/payroll/teacher-subsidy";
import { buildAttendanceSummary, buildDeductionBasis, money } from "@/lib/payroll/payslip-summary";
import { readRequestSettings } from "@/lib/overtime-requests/rules";
import { buildPayslipPdf, payslipFileName } from "@/lib/payroll/payslip-pdf";
import { withLeaveBalance } from "@/lib/payroll/payslip-leave";
import { loadOrgName } from "@/lib/org-name";
import { buildPayslipDetails, loadPayslipYtd, loadTaxBracketRows, payslipSeal, withBranchName } from "@/lib/payroll/payslip-details";
import {
  SEMI_MONTHLY_RULE,
  SEMI_MONTHLY_RULES_EFFECTIVE,
  PER_CUTOFF_RULE,
  computeFirstHalf,
  computeSecondHalf,
  firstHalfWindow,
  halfOf,
  secondHalfWindow,
  usesCutoffAttendance,
  hireProration,
  monthInfo,
  lockDateKey,
  monthKeyOf,
  monthlyWindow,
  overloadPayFor,
  payrollMonthFor,
  resolveTaxTableRows,
  shiftMonth,
  taxTableFromRows,
  usesSemiMonthlyRules,
} from "@/lib/payroll/semi-monthly";
import { basicEarnedFromPayroll, compute13thMonthFromEntries } from "@/lib/payroll/thirteenth-month";
import {
  isUnresolvedStatus,
  normalizeAttendanceStatus as normalizeEngineStatus,
} from "@/lib/attendance/status";
import { computeAttendancePay, peso } from "@/lib/payroll/attendance-pay";
import { buildProtection } from "@/lib/payroll/tenure-protection";
import { loadTenureProtection } from "@/lib/payroll/tenure-protection-store";
import { DEFAULT_RATES, loadRateConfigs, rateValues, resolveRate, resolveRates } from "@/lib/payroll/rates";
import { periodFromLabel, manilaDateKey } from "@/lib/payroll/periods";
import { loadSssMscRows, mscTableOn } from "@/lib/payroll/sss-msc";
import { loadSalaryChanges, salaryOn } from "@/lib/employees/salary-history";
import { approvalFields, filedAtOf, isApproved } from "@/lib/payroll/adjustment-approvals";
import {
  SEMI_MONTHLY_TAX_TABLE,
  contributionLabel,
  employerContributions,
  monthlyContributions,
  periodContributions,
  taxableCompensation,
  usesLegalRules,
  withholdingTax as computeWithholdingTax,
  withholdingTaxLabel,
} from "@/lib/payroll/statutory";
import { roundPeso } from "@/lib/payroll/money";
import {
  contributionsForHalf,
  halfOfPeriod,
  monthlyContributionsFor,
  periodDaysFor,
  sheetFigures,
  sheetRowFromEntry,
  sheetTotals,
  usesPerHalfRule,
  workingDaysIn,
} from "@/lib/payroll/school-sheet";
import {
  CASH_ADVANCE_STATUSES,
  advanceBalance,
  repaidByAdvance,
  scheduleCashAdvances,
  validateCashAdvanceInput,
} from "@/lib/payroll/cash-advance";
import { fetchAllIn, fetchAllRows, forEachInChunk } from "@/lib/supabase/fetch-all";
import { attendanceChangesAfterFinal } from "@/lib/payroll/final-payslips";
import { holidayPayLines } from "@/lib/payroll/holiday-lines";
import { holidayAppliesTo } from "@/lib/attendance/holidays";
import { loadDutyForPeriod } from "@/lib/attendance/holiday-duty";
import { getServiceClient as getAdminClient } from "@/lib/supabase/admin";
import { EARLY_BIRD_LABEL, earlyBirdLine, resolveEarlyBirdWinner } from "@/lib/payroll/early-bird";
import { isYearEndPeriod, leaveConversionFor, loadLeaveConversion } from "@/lib/payroll/leave-conversion";
import { leaveBalances as loadLeaveBalances } from "@/lib/employees/classification-server";
import { expectedInRun, firstHalfBasis, firstHalfChange, firstHalfLabelOf } from "@/lib/payroll/run-roster";
import { loadPayrollStaff } from "@/lib/payroll/staff";
import { governingRunFor, governingRunMessage, isLockedRun, loadRunsFor, lockedForNewPayslip, lockedRunMessage, requiresApproval, shapeRun } from "@/lib/payroll/runs";
import { payslipFigures } from "@/lib/payroll/bir-2316";
import { loadYearEndTaxContext } from "@/lib/payroll/bir-forms";
import { applyYearEndTax, yearEndAdjustment, yearEndCutoffLine } from "@/lib/payroll/year-end-tax";
import { CONTRIBUTION_MAX, DAYS_MAX, INCENTIVE_MAX, PERIOD_MINUTES_MAX, PESO_MAX, REASON_MAX, pesoLimit } from "@/lib/input-limits";
import { attendanceOverrideState, attendanceOverrides } from "@/lib/payroll/override-window";
import { applyWindowEnforcement, loadWindowEnforcement } from "@/lib/payroll/window-enforcement";
import { loadDemoIds, notDemo } from "@/lib/demo";
import { tableQuery } from "@/lib/export/table-query";
import { RECORD_SORTS, recordSearchFields, recordStatusLabel } from "@/lib/payroll/records-table";
import { reportResponse, wantsFile } from "@/lib/export/report-file";
import { activeAccountantIds } from "@/lib/rbac/routing";
import { isOnPayroll } from "@/lib/payroll/on-payroll";
import { eligibilityRefusal } from "@/lib/employees/classification-server";
import { loadClassificationContext } from "@/lib/employees/classification-server";
import { classificationOn } from "@/lib/employees/classification";
import { cutoffClosed, gateRuleIncentives, loadIncentiveGate, recommendationsFor, ruleIncentiveRecompute, syncIncentiveRecommendations } from "@/lib/payroll/incentive-recommendations";
import { splitNegativeIncentives } from "@/lib/payroll/negative-items";
import { extraDayLines } from "@/lib/attendance/special-days";
import { NEW_ITEM_KINDS, withPayTypeNames } from "@/lib/payroll/pay-types";

const DUPLICATE_SUBMISSION_MESSAGE = "Payroll for this employee and period has already been processed.";

/**
 * Nobody adjusts or adds to their own pay. Accountants are on the payroll
 * they run, so without this an Accountant could finalize their own payslip
 * with a raised basic salary, or file incentives and overload hours for
 * themselves.
 *
 * Their own payslip is still processed (2026-10-20: the Super Admin no longer
 * processes payroll, and a run is submitted only once every payslip is in
 * it): by Generate or Process payroll for all, on the system-computed path
 * only (attendance, rates and the HR-kept salary; no typed values), marked
 * payroll.own_payslip, and flagged for HR, who approves it with the run.
 */
const OWN_PAYROLL_MESSAGE = "You cannot change your own payroll by hand. Your own payslip is computed by the system only (Generate or Process payroll for all), and HR approves it with the branch's run.";

/** HR's bell: a self-processed Accountant payslip waits in the branch's run (generic, no amounts). */
async function notifySelfProcessed(supabase, guard, periodLabel) {
  try {
    await notify(supabase, await hrAccountIds(supabase), {
      kind: "self_processed_payslip",
      title: "Self-processed payslip to review",
      body: `${normalizeText(guard.session?.full_name, "The Accountant")} generated their own payslip for ${periodLabel} (the branch's only Accountant). Review it with the branch's run.`,
      link_page: "hr-payroll-approval",
    });
  } catch { /* never fails the payroll */ }
}

const SELF_PROCESSING_MESSAGE = "Another Accountant of your branch processes your payslip. Self-processing is only for a branch with one Accountant.";

/** The mark a payslip processed after its generation window closed carries (HR's flag). */
function lateMark(genWindow, guard) {
  return {
    after: genWindow.closes_on || genWindow.pay_date || null,
    at: new Date().toISOString(),
    by: guard?.userId || null,
    by_name: normalizeText(guard?.session?.full_name, guard?.session?.email) || null,
  };
}

/** The mark an Accountant's own, system-computed payslip carries (the audit trail and HR's flag). */
function ownPayslipMark(guard) {
  return {
    processed_by_self: true,
    by: guard?.userId || null,
    by_name: normalizeText(guard?.session?.full_name, guard?.session?.email) || null,
    at: new Date().toISOString(),
    rule: "System-computed only (no manual changes); HR reviews and approves it with the branch's run.",
    // The HR approval queue and the audit log show it as "Self-processed".
    label: "Self-processed",
  };
}

function isOwnPayroll(guard, employeeId) {
  return guard?.scope !== SCOPE_ALL && Boolean(guard?.userId) && String(employeeId || "") === String(guard.userId);
}

function refuseOwnPayroll(guard, employeeId) {
  if (!isOwnPayroll(guard, employeeId)) return null;
  return NextResponse.json({ error: OWN_PAYROLL_MESSAGE, code: "own_payroll" }, { status: 403 });
}

function parseEmployeeIdNumber(employeeId) {
  const match = /^SACS-(\d+)$/i.exec(String(employeeId || "").trim());
  if (!match) return null;
  return Number(match[1]);
}

// Today's calendar date in Asia/Manila, as a local-midnight Date so the
// getFullYear()/getMonth()/getDate() calls below read Manila's date whatever
// timezone the server runs in. new Date() alone is the server's clock — UTC on
// Vercel — so from midnight to 8 AM Manila on the 1st and the 16th, "today's"
// pay period (and the period dropdown's current month) was the previous one.
function manilaToday() {
  const [year, month, day] = manilaDateKey().split("-").map(Number);
  return new Date(year, month - 1, day);
}

// Payroll runs twice a month — cutoff on the 15th and on the last day of the
// month — so every date maps to one of two semi-monthly pay periods.
function getPayPeriodRange(dateInput = manilaToday()) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const safeDate = Number.isNaN(date.getTime()) ? manilaToday() : date;

  const year = safeDate.getFullYear();
  const month = safeDate.getMonth();
  const lastDayOfMonth = new Date(year, month + 1, 0).getDate();
  const isFirstHalf = safeDate.getDate() <= 15;

  const startDay = isFirstHalf ? 1 : 16;
  const endDay = isFirstHalf ? 15 : lastDayOfMonth;
  const pad = (n) => String(n).padStart(2, "0");

  const monthName = new Intl.DateTimeFormat("en-PH", { month: "long" }).format(safeDate);

  return {
    start_key: `${year}-${pad(month + 1)}-${pad(startDay)}`,
    end_key: `${year}-${pad(month + 1)}-${pad(endDay)}`,
    is_first_half: isFirstHalf,
    label: `${monthName} ${startDay}-${endDay}, ${year}`,
  };
}

function formatPeriodLabel(dateInput) {
  return getPayPeriodRange(dateInput).label;
}

function toAmount(value) {
  return roundPeso(value);
}

function normalizePositionForRole(positionInput, roleInput) {
  const role = String(roleInput || "").trim().toLowerCase();
  const position = normalizeText(positionInput).toLowerCase();

  if (role === "accountant" || position === "accountant" || position.includes("account")) {
    return "Accountant";
  }

  return "Employee";
}

function isDuplicateKeyError(error) {
  const code = String(error?.code || "").toLowerCase();
  const message = String(error?.message || "").toLowerCase();
  return code === "23505" || message.includes("duplicate key");
}

function isInternalDbSchemaError(errorMessage) {
  const message = String(errorMessage || "").toLowerCase();
  return message.includes("has no field \"updated_at\"")
    || message.includes("relation")
    || message.includes("constraint")
    || message.includes("column");
}

function shapeEmployee(user, profile, index) {
  const metadata = user.user_metadata || {};
  const role = String(metadata.role || "employee").toLowerCase();

  return {
    id: user.id,
    role,
    full_name: normalizeText(profile?.full_name, normalizeText(metadata.full_name, user.email)),
    email: normalizeText(profile?.email, user.email),
    employee_id: normalizeText(metadata.employee_id, `SACS-${String(index + 1).padStart(3, "0")}`),
    employee_type: normalizeText(metadata.employee_type, "Teaching"),
    // Part A (20261121010000): shown and filtered in the batch table.
    employment_status: normalizeText(metadata.employment_status),
    employment_type: normalizeText(metadata.employment_type),
    position: normalizePositionForRole(metadata.position, role),
    basic_salary: Number(metadata.basic_salary || 0),
    archived: Boolean(metadata.archived),
    // Printed on the payslip.
    position_title: normalizeText(metadata.position),
    // For position-scoped payroll rates (src/lib/payroll/rates.js):
    // profiles.position, which only the server writes. user_metadata.position
    // is editable by the account holder, who could otherwise take on another
    // position's rates.
    rate_position: normalizeText(profile?.position),
    branch_id: profile?.branch_id || metadata.branch_id || null,
    // New hires are paid by the day from this date (hireProration, §7.6).
    date_hired: profile?.date_hired || null,
  };
}

/**
 * Employees whose pay is held (AWOL / Separated, 20261009010000): id ->
 * reason. Their payslips are not generated; a Separated employee is paid
 * only through final pay. Empty until the migration adds the column.
 */
async function readPayrollHolds(supabase, userIds) {
  const held = new Map();
  if (!userIds.length) return held;
  const result = await fetchAllIn(() => supabase
    .from("profiles")
    .select("id,payroll_hold,payroll_hold_reason")
    .eq("payroll_hold", true)
    .order("id", { ascending: true }), "id", userIds);
  if (result.error) {
    if (isInternalDbSchemaError(result.error.message)) return held;
    throw new Error(`Failed to read payroll holds: ${result.error.message}`);
  }
  (result.data || []).forEach((row) => held.set(row.id, row.payroll_hold_reason || "Pay on hold"));
  return held;
}

const PAYROLL_HOLD_CODE = "payroll_hold";

function payrollHoldMessage(employee) {
  return `${employee.full_name}'s pay is on hold (${employee.payroll_hold_reason}). No payslip is generated until HR closes the case; a separated employee is paid through final pay.`;
}

function refusePayrollHold(employee) {
  if (!employee?.payroll_hold) return null;
  return NextResponse.json({ error: payrollHoldMessage(employee), code: PAYROLL_HOLD_CODE }, { status: 409 });
}

/**
 * ₱0 salary is never processed (2026-11-22): the basic salary in force on the
 * period's first day (HR's salary history) must be above zero. `history` is
 * loadSalaryChanges() when the caller already has it (the batch).
 */
const ZERO_SALARY_CODE = "zero_salary";
async function zeroSalaryMessage(supabase, employee, payPeriodLabel, history = null) {
  const start = periodFromLabel(payPeriodLabel || "")?.start_key || null;
  let salary = Number(employee?.basic_salary) || 0;
  if (start) {
    const rows = history ? history.rows : (await loadSalaryChanges(supabase, [employee.id])).rows;
    salary = Number(salaryOn(rows || [], employee.id, start, employee.basic_salary)) || 0;
  }
  if (salary > 0) return null;
  return `${employee.full_name} has no basic salary (₱0)${start ? ` on ${payPeriodLabel}` : ""}. HR sets the salary first (Employees → Salary); payroll never makes a payslip with ₱0 pay.`;
}

async function refuseZeroSalary(supabase, employee, payPeriodLabel) {
  const message = await zeroSalaryMessage(supabase, employee, payPeriodLabel);
  return message ? NextResponse.json({ error: message, code: ZERO_SALARY_CODE }, { status: 409 }) : null;
}

async function fetchEmployees(supabase, guard = null) {
  const usersResult = await listUsersCached(supabase);
  if (usersResult.error) {
    throw new Error(`Failed to list users: ${usersResult.error.message}`);
  }

  const employeeUsers = (usersResult.data.users || []).filter((user) => {
    const role = String(user.user_metadata?.role || "employee").toLowerCase();
    // HR is on payroll too (decision 2026-11-09): its home-branch Accountant processes it.
    return (role === "employee" || role === "accountant" || role === "hr") && isOnPayroll(user);
  });

  const userIds = employeeUsers.map((user) => user.id);
  const profileMap = new Map();

  if (userIds.length) {
    const profileResult = await fetchAllIn(() => supabase
      .from("profiles")
      .select("id,email,full_name,branch_id,position,date_hired")
      .order("id", { ascending: true }), "id", userIds);

    if (profileResult.error) {
      throw new Error(`Failed to fetch profiles: ${profileResult.error.message}`);
    }

    (profileResult.data || []).forEach((profile) => {
      profileMap.set(profile.id, profile);
    });
  }

  const held = await readPayrollHolds(supabase, userIds);

  return employeeUsers
    .map((user, index) => ({
      ...shapeEmployee(user, profileMap.get(user.id), index),
      payroll_hold: held.has(user.id),
      payroll_hold_reason: held.get(user.id) || null,
    }))
    .filter((employee) => !employee.archived)
    .filter((employee) => {
      if (!guard || guard.branchExempt) return true;
      const branchId = profileMap.get(employee.id)?.branch_id || null;
      return String(branchId || "") === String(guard.branchId || "");
    })
    .sort((a, b) => {
      const idA = parseEmployeeIdNumber(a.employee_id) ?? Number.MAX_SAFE_INTEGER;
      const idB = parseEmployeeIdNumber(b.employee_id) ?? Number.MAX_SAFE_INTEGER;
      if (idA !== idB) return idA - idB;
      return a.full_name.localeCompare(b.full_name);
    });
}

function normalizePayrollEntry(row) {
  let payrollObj = row.payroll;
  if (typeof payrollObj === "string") {
    try { payrollObj = JSON.parse(payrollObj); } catch { payrollObj = null; }
  }

  return {
    id: normalizeText(row.id, crypto.randomUUID()),
    employee_id: normalizeText(row.employee_id),
    employee_name: normalizeText(row.employee_name, "Unknown Employee"),
    employee_code: normalizeText(row.employee_code),
    employee_type: normalizeText(row.employee_type, "Teaching"),
    position: normalizePositionForRole(row.position, row.role),
    pay_period: normalizeText(row.pay_period, formatPeriodLabel(manilaToday())),
    status: normalizeText(row.status, "draft").toLowerCase(),
    approval_id: normalizeText(row.approval_id),
    // Stamped by trigger; ties the entry to its branch's payroll run.
    branch_id: row.branch_id || null,
    // The run it was submitted in (a period can also have a supplemental run).
    run_id: row.run_id || null,
    payslip_no: normalizeText(row.payslip_no) || null,
    submitted_at: row.submitted_at || null,
    // When HR approved the run: the payslip's pay date (display only).
    approved_at: row.approved_at || null,
    created_at: row.created_at || new Date().toISOString(),
    updated_at: row.updated_at || row.created_at || new Date().toISOString(),
    payroll: {
      basic_salary: toAmount(payrollObj?.basic_salary ?? row.basic_salary),
      allowances: {
        transportation: 0,
        rice: 0,
        overtime: toAmount(payrollObj?.allowances?.overtime ?? 0),
        holiday_pay: toAmount(payrollObj?.allowances?.holiday_pay ?? 0),
        bonus: 0,
      },
      deductions: {
        sss: toAmount(payrollObj?.deductions?.sss ?? row.sss),
        philhealth: toAmount(payrollObj?.deductions?.philhealth ?? row.philhealth),
        pagibig: toAmount(payrollObj?.deductions?.pagibig ?? row.pagibig),
        withholding_tax: toAmount(payrollObj?.deductions?.withholding_tax ?? row.withholding_tax),
        absences_days: toAmount(payrollObj?.deductions?.absences_days ?? row.absences_days),
        late_days: toAmount(payrollObj?.deductions?.late_days ?? 0),
        late_minutes: toAmount(payrollObj?.deductions?.late_minutes ?? 0),
        undertime_minutes: toAmount(payrollObj?.deductions?.undertime_minutes ?? 0),
        half_days: toAmount(payrollObj?.deductions?.half_days ?? 0),
        leave_with_pay_days: toAmount(payrollObj?.deductions?.leave_with_pay_days),
        // The paid leave by type, as stored (display only): the same "Paid leave (2 days: Vacation 2)" as HR and the employee.
        ...(payrollObj?.deductions?.leave_with_pay_by_type && typeof payrollObj.deductions.leave_with_pay_by_type === "object"
          ? { leave_with_pay_by_type: payrollObj.deductions.leave_with_pay_by_type } : {}),
        leave_without_pay_days: toAmount(payrollObj?.deductions?.leave_without_pay_days),
        cash_advance: toAmount(payrollObj?.deductions?.cash_advance ?? 0),
      },
      incentives: {
        early_bird_days: toAmount(payrollObj?.incentives?.early_bird_days ?? 0),
        perfect_attendance: payrollObj?.incentives?.perfect_attendance === true,
      },
      totals: {
        cash_advance_deduction: toAmount(payrollObj?.totals?.cash_advance_deduction ?? 0),
        absence_deduction: toAmount(payrollObj?.totals?.absence_deduction ?? row.absence_deduction),
        late_deduction: toAmount(payrollObj?.totals?.late_deduction ?? 0),
        undertime_deduction: toAmount(payrollObj?.totals?.undertime_deduction ?? 0),
        half_day_deduction: toAmount(payrollObj?.totals?.half_day_deduction ?? 0),
        leave_without_pay_deduction: toAmount(payrollObj?.totals?.leave_without_pay_deduction),
        // The retired per-day Early Bird bonus, as an old payslip paid it
        // (read back for display only; new payslips never have it).
        early_bird_incentive: toAmount(payrollObj?.totals?.early_bird_incentive ?? 0),
        // The period's one Early Bird winner (src/lib/payroll/early-bird.js).
        early_bird_winner_incentive: toAmount(payrollObj?.totals?.early_bird_winner_incentive ?? 0),
        perfect_attendance_incentive: toAmount(payrollObj?.totals?.perfect_attendance_incentive ?? 0),
        other_incentive: toAmount(payrollObj?.totals?.other_incentive ?? 0),
        overload_pay: toAmount(payrollObj?.totals?.overload_pay ?? 0),
        carry_over_deduction: toAmount(payrollObj?.totals?.carry_over_deduction ?? 0),
        total_incentives: toAmount(payrollObj?.totals?.total_incentives ?? 0),
        overtime_pay: toAmount(payrollObj?.totals?.overtime_pay ?? 0),
        holiday_pay: toAmount(payrollObj?.totals?.holiday_pay ?? 0),
        gross_pay: toAmount(payrollObj?.totals?.gross_pay ?? row.gross_pay),
        total_deductions: toAmount(payrollObj?.totals?.total_deductions ?? row.total_deductions),
        net_pay: floorNetPay(payrollObj?.totals?.net_pay ?? row.net_pay),
      },
      // Rates, attendance lines and manual deviations behind this entry.
      audit: payrollObj?.audit && typeof payrollObj.audit === "object" ? payrollObj.audit : null,
      // Payslip generation (Generate / Regenerate): Draft or Final, attendance
      // counted up to, who and when, and the attendance snapshot used.
      generation: payrollObj?.generation && typeof payrollObj.generation === "object" ? payrollObj.generation : null,
      // Branch and position printed on a batch-processed payslip (Process
      // payroll for all keeps no generation record).
      payslip_meta: payrollObj?.payslip_meta && typeof payrollObj.payslip_meta === "object" ? payrollObj.payslip_meta : null,
      // Semi-monthly payroll (src/lib/payroll/semi-monthly.js): the month's
      // computation behind a 1st / 2nd half payslip, and the basic pay it
      // earned for the 13th month.
      monthly: payrollObj?.monthly && typeof payrollObj.monthly === "object" ? payrollObj.monthly : null,
      // Kept for Needs recompute (2026-12-04: dropped here, the list missed what the run card flagged).
      rule_incentives: payrollObj?.rule_incentives && typeof payrollObj.rule_incentives === "object" ? payrollObj.rule_incentives : null,
      basic_earned: payrollObj?.basic_earned ?? null,
      // The school's payroll sheet (src/lib/payroll/school-sheet.js): the
      // sheet's columns for this payslip, and the cash advance installments
      // it repaid (src/lib/payroll/cash-advance.js reads these back).
      sheet: payrollObj?.sheet && typeof payrollObj.sheet === "object" ? payrollObj.sheet : null,
      cash_advances: Array.isArray(payrollObj?.cash_advances) ? payrollObj.cash_advances : [],
      // Loan repayments taken by the payslip (the payslip breakdown lists each).
      loans: Array.isArray(payrollObj?.loans) ? payrollObj.loans : [],
      // The Early Bird winner this payslip pays (null when not the winner).
      early_bird: payrollObj?.early_bird && typeof payrollObj.early_bird === "object" ? payrollObj.early_bird : null,
    },
  };
}

function computeTotals(payroll) {
  const basicSalary = toAmount(payroll.basic_salary);
  // The rate versions in force on the pay period's first day
  // (src/lib/payroll/rates.js); the defaults only apply when none were given.
  const rates = { ...DEFAULT_RATES, ...(payroll.rates || {}) };

  const sss = toAmount(payroll.deductions?.sss);
  const philhealth = toAmount(payroll.deductions?.philhealth);
  const pagibig = toAmount(payroll.deductions?.pagibig);
  const withholdingTax = toAmount(payroll.deductions?.withholding_tax);
  const absencesDays = Math.max(0, toAmount(payroll.deductions?.absences_days));
  const lateDays = Math.max(0, toAmount(payroll.deductions?.late_days));
  const lateMinutes = Math.max(0, toAmount(payroll.deductions?.late_minutes));
  const undertimeMinutes = Math.max(0, toAmount(payroll.deductions?.undertime_minutes));
  const halfDays = Math.max(0, toAmount(payroll.deductions?.half_days));
  const leaveWithPayDays = Math.max(0, toAmount(payroll.deductions?.leave_with_pay_days));
  // Paid leave by type (2026-11-25): kept through the totals, or the payslip lost "(Vacation 1, Sick 1)".
  const byType = payroll.deductions?.leave_with_pay_by_type;
  const leaveWithPayByType = byType && typeof byType === "object" && !Array.isArray(byType)
    ? Object.fromEntries(Object.entries(byType).filter(([k, v]) => k && Number(v) > 0).map(([k, v]) => [String(k), Math.max(0, toAmount(v))]))
    : null;
  const leaveWithoutPayDays = Math.max(0, toAmount(payroll.deductions?.leave_without_pay_days));
  const perfectAttendance = payroll.incentives?.perfect_attendance === true;

  // When the attendance lines were computed (buildEmployeePayroll), their
  // sums are used as they are, so a payslip's totals always equal the sum of
  // its traceable lines. Otherwise the quantities are priced here.
  const amounts = payroll.attendance_amounts || null;
  const daily = Number(rates.daily) || 0;
  const hourly = Number(rates.hourly) || 0;

  // Absent: absent_pct of the (branch's) daily rate. Late: see below.
  // Undertime: minutes ÷ 60 × hourly rate. Half Day: half_day_pct of the
  // daily rate.
  const absentDayAmount = peso(daily * (Number(rates.absent_pct) || 0) / 100);
  const absenceDeduction = amounts
    ? toAmount(amounts.absent)
    : toAmount(absencesDays * absentDayAmount);
  // Late: every late_days_per_absent days = 1 absence, plus the optional
  // per-minute charge (both Super Admin settings).
  const lateDaysPerAbsent = Math.max(0, Math.floor(Number(rates.late_days_per_absent) || 0));
  const lateDeduction = amounts
    ? toAmount(amounts.late)
    : toAmount(
      (lateDaysPerAbsent > 0 ? Math.floor(lateDays / lateDaysPerAbsent) * absentDayAmount : 0)
      + (lateMinutes / 60) * hourly * (Number(rates.late_minute_charge_pct) || 0) / 100,
    );
  const undertimeDeduction = amounts ? toAmount(amounts.undertime) : toAmount((undertimeMinutes / 60) * hourly);
  const halfDayDeduction = amounts
    ? toAmount(amounts.half_day)
    : toAmount(halfDays * peso(daily * (Number(rates.half_day_pct) || 0) / 100));
  // Leave Without Pay deducts one daily rate per day.
  const leaveWithoutPayDeduction = toAmount(leaveWithoutPayDays * daily);
  // Cash advance installments (src/lib/payroll/cash-advance.js).
  const cashAdvance = Math.max(0, toAmount(payroll.deductions?.cash_advance));
  // Loan amortizations, 2nd half only (src/lib/payroll/loans.js).
  const loanDeduction = Math.max(0, toAmount(payroll.deductions?.loan));

  // The per-day Early Bird bonus is retired (Oct 13, 2026): a new payslip
  // never computes it. Old payslips keep the amount they were paid
  // (totals.early_bird_incentive, read back by normalizePayrollEntry).
  const perfectAttendanceIncentive = amounts
    ? toAmount(amounts.perfect_attendance)
    : (perfectAttendance ? toAmount(rates.perfect_attendance_bonus) : 0);
  // Semi-monthly 2nd half: incentives and overload pay filed for the month
  // (payroll_monthly_incentives).
  // May be below 0: a minus Adjustment (2026-11-23).
  const otherIncentive = toAmount(payroll.extra?.incentive);
  const overloadPay = Math.max(0, toAmount(payroll.extra?.overload));
  // Licensed-teacher subsidy payout + approved adjustments (2nd half).
  const subsidyPay = Math.max(0, toAmount(payroll.extra?.subsidy));
  // The period's Early Bird winner (one employee per pay period).
  const earlyBirdWinnerPay = Math.max(0, toAmount(payroll.extra?.early_bird_winner));
  // Substitute teaching (Part C): approved, confirmed by the substitute's taps.
  const substitutionPay = Math.max(0, toAmount(payroll.extra?.substitution));
  // Extra working days (2026-11-23): daily rate × premium, only when tapped in.
  const specialDayPay = Math.max(0, toAmount(payroll.extra?.special_day));
  // Leave conversion (Dec 16–31, 2026-11-26).
  const leaveConversionPay = Math.max(0, toAmount(payroll.extra?.leave_conversion));

  // Gross Pay = Basic Salary + approved overtime + holiday pay.
  const overtimePay = Math.max(0, toAmount(payroll.earnings?.overtime));
  const holidayPay = Math.max(0, toAmount(payroll.earnings?.holiday_pay));
  const grossPay = toAmount(basicSalary + overtimePay + holidayPay);
  const totalDeductions = toAmount(
    sss + philhealth + pagibig + withholdingTax
    + absenceDeduction + lateDeduction + undertimeDeduction + halfDayDeduction
    + leaveWithoutPayDeduction + cashAdvance + loanDeduction,
  );
  const totalIncentives = toAmount(perfectAttendanceIncentive + otherIncentive + overloadPay + subsidyPay + earlyBirdWinnerPay + substitutionPay + specialDayPay + leaveConversionPay);
  // Net Pay = Gross - SSS - PhilHealth - Pag-IBIG - Withholding Tax - Absences
  // - Late - Undertime - Half Day - Leave w/o Pay + Incentives.
  // Floored at zero: deductions can exceed the basic salary (absences, Leave
  // Without Pay), and a negative net pay is not a payment. total_deductions
  // stays truthful, so a clamped payslip shows gross - deductions != net by
  // design - see src/lib/payroll/net-pay.js.
  const netPay = floorNetPay(grossPay - totalDeductions + totalIncentives);

  return {
    basic_salary: basicSalary,
    allowances: {
      transportation: 0,
      rice: 0,
      overtime: overtimePay,
      holiday_pay: holidayPay,
      bonus: 0,
    },
    deductions: {
      sss,
      philhealth,
      pagibig,
      withholding_tax: withholdingTax,
      absences_days: absencesDays,
      late_days: lateDays,
      late_minutes: lateMinutes,
      undertime_minutes: undertimeMinutes,
      half_days: halfDays,
      leave_with_pay_days: leaveWithPayDays,
      ...(leaveWithPayByType && Object.keys(leaveWithPayByType).length ? { leave_with_pay_by_type: leaveWithPayByType } : {}),
      leave_without_pay_days: leaveWithoutPayDays,
      cash_advance: cashAdvance,
      loan: loanDeduction,
    },
    incentives: {
      perfect_attendance: perfectAttendance,
    },
    totals: {
      cash_advance_deduction: cashAdvance,
      loan_deduction: loanDeduction,
      subsidy_pay: subsidyPay,
      leave_conversion_pay: leaveConversionPay,
      absence_deduction: absenceDeduction,
      late_deduction: lateDeduction,
      undertime_deduction: undertimeDeduction,
      half_day_deduction: halfDayDeduction,
      leave_without_pay_deduction: leaveWithoutPayDeduction,
      early_bird_winner_incentive: earlyBirdWinnerPay,
      perfect_attendance_incentive: perfectAttendanceIncentive,
      other_incentive: otherIncentive,
      overload_pay: overloadPay,
      substitution_pay: substitutionPay,
      special_day_pay: specialDayPay,
      total_incentives: totalIncentives,
      overtime_pay: overtimePay,
      holiday_pay: holidayPay,
      gross_pay: grossPay,
      total_deductions: totalDeductions,
      net_pay: netPay,
    },
  };
}

// History rows carry these, not the whole payroll object (~9 KB each): the
// list pages and reports read only the totals and the deduction lines.
const LIGHT_ENTRY_COLUMNS = "id,employee_id,employee_name,employee_code,employee_type,position,pay_period,status,approval_id,"
  + "payslip_no,branch_id,run_id,submitted_at,created_at,updated_at,basic_salary,sss,philhealth,pagibig,withholding_tax,gross_pay,"
  + "total_deductions,net_pay,totals:payroll->totals,deductions:payroll->deductions,incentives:payroll->incentives,"
  + "monthly_cutoff:payroll->monthly->cutoff";

// Small parts of the payroll object some views read on top of the light
// columns: alias -> [JSON path, where it goes in the payroll object].
const ENTRY_EXTRAS = {
  cash_advances: ["payroll->cash_advances", ["cash_advances"]],
  incentive_lines: ["payroll->audit->lines->incentives", ["audit", "lines", "incentives"]],
  basic_earned: ["payroll->basic_earned", ["basic_earned"]],
};

function lightRowToEntry(row, extras = []) {
  const { totals, deductions, incentives, monthly_cutoff: cutoff, ...rest } = row;
  const payroll = { totals: totals || {}, deductions: deductions || {}, incentives: incentives || {}, monthly: cutoff ? { cutoff } : null, light: true };
  extras.forEach((alias) => {
    const value = rest[alias];
    delete rest[alias];
    if (value === null || value === undefined) return;
    const path = ENTRY_EXTRAS[alias][1];
    let node = payroll;
    path.slice(0, -1).forEach((key) => { node[key] = node[key] || {}; node = node[key]; });
    node[path[path.length - 1]] = value;
  });
  return normalizePayrollEntry({ ...rest, payroll });
}

/**
 * The payroll entries a request needs. Every entry ever made (5 years:
 * ~140k rows of ~9 KB) used to be read on every call, which ran the server
 * out of memory (scale test 2026-10-22). A scope is now given:
 *   employeeIds  only these employees (in chunks; a long list made the URL too long)
 *   labels       only these pay periods
 *   ids          only these entries
 *   status       only this status
 *   light        history columns only (lightRowToEntry), never the payroll object
 *   extras       with light: small parts of the payroll object too (ENTRY_EXTRAS)
 *   withJson     only entries whose payroll object has this key
 * With no scope it still reads everything, paged.
 */
async function readPayrollEntries(supabase, { employeeIds = null, labels = null, ids = null, status = null, light = false, extras = [], withJson = null } = {}) {
  const columns = light ? [LIGHT_ENTRY_COLUMNS, ...extras.map((alias) => `${alias}:${ENTRY_EXTRAS[alias][0]}`)].join(",") : "*";
  const build = () => {
    let query = supabase.from("payroll_entries").select(columns);
    if (labels) query = query.in("pay_period", labels.length ? labels : ["__none__"]);
    if (status) query = query.eq("status", status);
    // Only entries whose payroll object has this part (e.g. "cash_advances").
    if (withJson) query = query.not(`payroll->${withJson}`, "is", null);
    return query.order("updated_at", { ascending: false }).order("id", { ascending: true });
  };
  let result;
  if (ids) result = await fetchAllIn(build, "id", ids);
  else if (employeeIds) result = await fetchAllIn(build, "employee_id", employeeIds);
  else result = await fetchAllRows(build);

  if (result.error) {
    throw new Error(result.error.message);
  }
  const rows = Array.isArray(result.data) ? result.data : [];
  if (ids || employeeIds) rows.sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")) || String(a.id).localeCompare(String(b.id)));
  return { entries: rows.map((row) => (light ? lightRowToEntry(row, extras) : normalizePayrollEntry(row))) };
}

/** Every semi-monthly period label from `fromKey` to `toKey` ("YYYY-MM-DD"), newest first. */
function periodLabelsBetween(fromKey, toKey) {
  const labels = [];
  const [fy, fm] = fromKey.split("-").map(Number);
  let [y, m] = toKey.split("-").map(Number);
  while (y > fy || (y === fy && m >= fm)) {
    labels.push(getPayPeriodRange(new Date(y, m - 1, 16)).label, getPayPeriodRange(new Date(y, m - 1, 1)).label);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return labels;
}

/**
 * The pay periods a history request covers: "recent" (default) = the last
 * 12 months up to next month; "YYYY" = that calendar year. Older years stay
 * one click away (history_years), never loaded all at once.
 */
function historyLabels(param) {
  const year = /^\d{4}$/.test(String(param || "")) ? Number(param) : null;
  if (year) return periodLabelsBetween(`${year}-01-01`, `${year}-12-01`);
  const today = manilaDateKey();
  const [y, m] = today.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const from = `${y - 1}-${String(m).padStart(2, "0")}-01`;
  return periodLabelsBetween(from, next);
}

/** The years that have payroll runs (for the history year filter), newest first. */
async function historyYears(supabase, guard) {
  let query = supabase.from("payroll_runs").select("period_start,id");
  if (!guard.branchExempt && guard.branchId) query = query.eq("branch_id", guard.branchId);
  const result = await fetchAllRows(() => query.order("id", { ascending: true }));
  const years = new Set([Number(manilaDateKey().slice(0, 4))]);
  (result.data || []).forEach((row) => years.add(Number(String(row.period_start).slice(0, 4))));
  return [...years].filter(Boolean).sort((a, b) => b - a);
}

async function syncPayrollEntryToDb(supabase, entry) {
  if (!supabase || !entry?.id) {
    return { success: false, error: "Missing supabase client or entry id." };
  }

  const payload = {
    id: entry.id,
    employee_id: entry.employee_id,
    employee_name: entry.employee_name,
    employee_code: entry.employee_code || null,
    employee_type: entry.employee_type || null,
    position: entry.position || null,
    pay_period: entry.pay_period,
    status: entry.status,
    approval_id: entry.approval_id || null,
    payslip_no: entry.payslip_no || null,
    payroll: entry.payroll,
    submitted_at: entry.submitted_at || null,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
  };

  try {
    // A single atomic upsert keyed on the real UNIQUE(employee_id, pay_period)
    // constraint (see 20260917030000_payroll_entries_unique_period.sql). Two
    // concurrent submits for the same employee+period now serialize on this
    // one write instead of racing between a delete and an insert — the loser
    // updates the row the winner just created rather than creating a second
    // one. Callers are expected to have looked up any existing row for this
    // employee+period first and reused its id (see POST/handleBatchSubmit),
    // so this never tries to change an existing row's primary key.
    const result = await supabase
      .from("payroll_entries")
      .upsert(payload, { onConflict: "employee_id,pay_period" });

    if (result.error) {
      console.error("[payroll_entries] upsert failed:", result.error.message);
      return { success: false, error: result.error.message, code: result.error.code };
    }

    return { success: true };
  } catch (err) {
    const message = err?.message || String(err);
    console.error("[payroll_entries] sync threw:", message);
    return { success: false, error: message };
  }
}

async function deletePayrollEntryFromDb(supabase, entryId) {
  if (!supabase || !entryId) return;
  const result = await supabase.from("payroll_entries").delete().eq("id", entryId);
  if (result.error) {
    throw new Error(result.error.message);
  }
}

/** The payroll_records row for a processed entry (payslip_no is added by the database). */
function buildRecordPayload(entry) {
  return {
    employee_id: entry.employee_id,
    employee_name: entry.employee_name,
    employee_type: entry.employee_type,
    gross_pay: toAmount(entry.payroll.totals.gross_pay),
    total_deductions: toAmount(entry.payroll.totals.total_deductions),
    // Floored: payroll_records feeds the dashboards and branch reports.
    net_pay: floorNetPay(entry.payroll.totals.net_pay),
    period_label: entry.pay_period,
    processed_at: entry.submitted_at || new Date().toISOString(),
    ...recordAuditColumns(entry),
  };
}

/** The payroll_entries row for a processed entry (payslip_no is added by the database). */
function buildEntryPayload(entry) {
  return {
    id: entry.id,
    employee_id: entry.employee_id,
    employee_name: entry.employee_name,
    employee_code: entry.employee_code || null,
    employee_type: entry.employee_type || null,
    position: entry.position || null,
    pay_period: entry.pay_period,
    status: entry.status,
    approval_id: entry.approval_id || null,
    payroll: entry.payroll,
    submitted_at: entry.submitted_at || null,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
  };
}

/**
 * Process payslips, all-or-nothing per employee.
 *
 * public.payroll_commit_entries (20260926090000_payroll_legal_rules_and_atomic_commit.sql)
 * writes each employee's payroll_records row, payslip number, payroll_entries
 * row and deduction / incentive lines in one transaction, and takes payslip
 * numbers under a lock. An employee whose write fails leaves nothing behind,
 * so processing them again is always safe; the others are unaffected.
 *
 * @returns {Promise<Array<{ employee_id: string, ok: boolean, record_id?: string,
 *   entry_id?: string, payslip_no?: string, code?: string, error?: string }>>}
 *   one result per entry, in order.
 */
function commitItemFor(entry) {
  const lines = buildPayrollLineRows(entry);
  return {
    record: buildRecordPayload(entry),
    entry: buildEntryPayload(entry),
    deductions: lines.deductions,
    incentives: lines.incentives,
    // 20261009020000: written in the same transaction; a regenerated
    // payslip reverses its earlier repayments first.
    loan_payments: [
      ...(entry.payroll?.loans || [])
        .filter((line) => Number(line.amount) > 0)
        .map((line) => ({ loan_id: line.loan_id, kind: "payroll", amount: line.amount, amount_due: line.due })),
      ...(entry.payroll?.subsidy_loan_payments || []),
    ],
    ...(entry.payroll?.subsidy_settlement ? { subsidy: entry.payroll.subsidy_settlement } : {}),
    ...(entry.payroll?.subsidy_adjustment_ids?.length ? { subsidy_adjustments: entry.payroll.subsidy_adjustment_ids } : {}),
  };
}

async function commitPayrollEntries(supabase, entries) {
  const items = entries.map(commitItemFor);

  const { data, error } = await supabase.rpc("payroll_commit_entries", { p_items: items });
  if (error) throw new Error(error.message);

  const results = Array.isArray(data) ? data : [];
  // Part E step 6: the computed rule-based incentives go to HR as recommendations.
  await syncIncentiveRecommendations(supabase, entries.filter((entry, index) => results[index]?.ok));
  return entries.map((entry, index) => results[index] || {
    employee_id: entry.employee_id,
    ok: false,
    error: "The database returned no result for this employee.",
  });
}

/** A failed commit result as a message for the accountant. */
function describeCommitFailure(result) {
  if (String(result?.code || "") === "23505") return DUPLICATE_SUBMISSION_MESSAGE;
  return `Payroll was not saved: ${sanitizeError(result?.error, "the database refused the payslip.")}`;
}

function resolveEntryStatus(entry) {
  return entry.status || "draft";
}

// Buckets the engine's statuses (src/lib/attendance/status.js) for the
// present / late / absent day counts: every attended status is "present",
// Incomplete and Pending Correction are "unresolved" (neither worked nor
// unworked until someone resolves them). On Leave is "leave": the leave
// summary accounts for it, so it is neither present nor absent here.
function normalizeAttendanceStatus(value) {
  const status = normalizeEngineStatus(value, "Absent");
  if (status === "Late") return "late";
  if (status === "Absent") return "absent";
  if (status === "On Leave") return "leave";
  if (status === "Holiday") return "holiday";
  if (isUnresolvedStatus(status)) return "unresolved";
  return "present";
}

/**
 * Substitute teaching (Part C, 2026-11-22): the period's approved
 * substitutions per substitute, and from each substitute's attendance rows
 * (the whole weeks around the period) their shift and taps by day and their
 * scheduled hours by week. Empty when the table is not there yet.
 */

async function loadSubstitutionContext(supabase, employeeIds, from, to) {
  const empty = { byEmployee: new Map(), shiftOf: () => null, tapsOf: () => null, weekHours: () => 0, overtimeOf: () => [], settings: await readSubstitutionSettings(supabase) };
  if (!employeeIds?.length) return empty;
  // Back to 62 days before the period: an approval after its own cutoff was processed is paid on the
  // next payslip as an adjustment (Part C), listed in the Accountant's Action needed.
  const lookBack = new Date(Date.parse(`${from}T00:00:00Z`) - 62 * 864e5).toISOString().slice(0, 10);
  const subs = await fetchAllIn(() => supabase.from("substitutions").select("id,sub_date,start_time,end_time,periods,class_section,subject,absent_employee_id,substitute_id")
    .eq("status", "approved").gte("sub_date", lookBack).lte("sub_date", to), "substitute_id", employeeIds);
  if (subs.error || !(subs.data || []).length) return empty;
  const earlier = (subs.data || []).filter((r) => String(r.sub_date).slice(0, 10) < from);
  let late = new Set();
  if (earlier.length) {
    const entries = await fetchAllIn(() => supabase.from("payroll_entries").select("id,employee_id,status,pay_period,payroll")
      .neq("status", "draft").gte("created_at", `${lookBack}T00:00:00Z`), "employee_id", [...new Set(earlier.map((r) => r.substitute_id))]);
    late = lateSubstitutions(earlier, entries.data || []);
  }
  const rows = (subs.data || []).filter((r) => String(r.sub_date).slice(0, 10) >= from || late.has(r.id))
    .map((r) => (late.has(r.id) ? { ...r, late: true } : r));
  if (!rows.length) return empty;
  const subIds = [...new Set(rows.map((r) => r.substitute_id))];
  const absentIds = [...new Set(rows.map((r) => r.absent_employee_id))];
  const firstDate = rows.reduce((min, r) => (String(r.sub_date).slice(0, 10) < min ? String(r.sub_date).slice(0, 10) : min), from);
  const weekStart = weekOf(firstDate);
  const weekEnd = new Date(Date.parse(`${weekOf(to)}T00:00:00Z`) + 6 * 864e5).toISOString().slice(0, 10);
  const [names, logs, overtime] = await Promise.all([
    fetchAllIn(() => supabase.from("profiles").select("id,full_name"), "id", absentIds),
    fetchAllIn(() => supabase.from("attendance_logs").select("employee_id,log_date,time_in,time_out,status,shift_start_minutes,shift_end_minutes")
      .gte("log_date", weekStart).lte("log_date", weekEnd).eq("archived_duplicate", false), "employee_id", subIds),
    // Approved overtime requests of the substitutes (never paid twice, 2026-11-26).
    fetchAllIn(() => supabase.from("overtime_requests").select("employee_id,request_date,planned_start,planned_end")
      .eq("status", "approved").gte("request_date", weekStart).lte("request_date", weekEnd), "employee_id", subIds),
  ]);
  const otOf = new Map();
  for (const o of overtime.data || []) {
    const key = `${o.employee_id}|${String(o.request_date).slice(0, 10)}`;
    const toMin = (t) => { const [h, m] = String(t || "").split(":").map(Number); return Number.isFinite(h) ? h * 60 + (m || 0) : null; };
    const s0 = toMin(o.planned_start), e0 = toMin(o.planned_end);
    if (s0 === null || e0 === null) continue;
    otOf.set(key, [...(otOf.get(key) || []), [s0, e0]]);
  }
  const nameOf = new Map((names.data || []).map((p) => [p.id, p.full_name]));
  const byEmployee = new Map();
  for (const r of rows) {
    const list = byEmployee.get(r.substitute_id) || [];
    list.push({ ...r, sub_date: String(r.sub_date).slice(0, 10), absent_name: `${nameOf.get(r.absent_employee_id) || "a teacher"}${r.late ? "; approved after its cutoff" : ""}` });
    byEmployee.set(r.substitute_id, list);
  }
  const minutes = (iso) => { if (!iso) return null; const d = new Date(new Date(iso).getTime() + 8 * 3600e3); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
  const logOf = new Map((logs.data || []).map((l) => [`${l.employee_id}|${String(l.log_date).slice(0, 10)}`, l]));
  // shortcut: scheduled hours of a week = the shift lengths on that week's attendance rows (a day with no row yet is not counted); upgrade to the schedule table if loads need future days.
  const weekHours = new Map();
  for (const l of logs.data || []) {
    if (l.status === "Holiday" || l.shift_start_minutes === null || l.shift_end_minutes === null) continue;
    const key = `${l.employee_id}|${weekOf(String(l.log_date).slice(0, 10))}`;
    weekHours.set(key, (weekHours.get(key) || 0) + Math.max(0, l.shift_end_minutes - l.shift_start_minutes) / 60);
  }
  return {
    byEmployee,
    settings: empty.settings,
    shiftOf: (id, date) => { const l = logOf.get(`${id}|${date}`); return l && l.shift_start_minutes !== null && l.shift_end_minutes !== null && l.status !== "Holiday" ? { start: l.shift_start_minutes, end: l.shift_end_minutes } : null; },
    tapsOf: (id, date) => { const l = logOf.get(`${id}|${date}`); return l ? { in: minutes(l.time_in), out: minutes(l.time_out) } : null; },
    weekHours: (id, week) => weekHours.get(`${id}|${week}`) || 0,
    overtimeOf: (id, date) => otOf.get(`${id}|${date}`) || [],
  };
}

// Every calendar-day key (YYYY-MM-DD) an approved leave request covers,
// clamped to [periodStart, periodEnd]. Used to reconcile attendance against
// leave so an approved-leave day is never also counted as an unexplained
// absence — with-pay leave must not be deducted at all, and without-pay leave
// must be deducted exactly once (via leave_without_pay_days), not twice by
// also landing in the attendance "absent" bucket.
function expandDateRange(startKey, endKey) {
  const days = [];
  // Parsed and read back in UTC. Parsing as local midnight and then reading
  // toISOString() (UTC) shifted every key a day early on any server east of
  // UTC — a Manila machine turned "2026-09-01" into "2026-08-31".
  let cursor = new Date(`${startKey}T00:00:00Z`);
  const end = new Date(`${endKey}T00:00:00Z`);
  while (cursor <= end) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor = new Date(cursor.getTime() + 86400000);
  }
  return days;
}

// Sums each employee's approved Leave With Pay / Without Pay days that fall in
// the given semi-monthly pay period, and separately indexes every individual
// day an approved leave covers so fetchAttendanceSummary() can reconcile
// against it. Days are clamped to the period window so a leave request
// spanning a cutoff only counts toward the half it actually falls in.
//
// Only working days count as leave days -- the same days that become On Leave
// in attendance (20260928010000_leave_attendance_sync.sql): Saturday, Sunday
// and holidays are skipped, so a Friday-to-Monday leave is 2 days, paid (With
// Pay) or deducted at the daily rate (Without Pay). The dates themselves are
// returned too, so the accountant sees which days each figure is.
function isLeaveWorkingDay(dayKey, holidays) {
  const weekday = new Date(`${dayKey}T00:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidays?.has?.(dayKey);
}

// includeDay(day, request), when given, keeps only the leave days this payroll
// counts (semi-monthly: the lock day decides the month); a day it leaves out
// is still "covered", so it is never deducted as an absence either.
async function buildLeaveContext(employees, periodStart, periodEnd, holidays = new Map(), includeDay = null) {
  // Payroll only ever needs approved requests — filtering server-side avoids
  // transferring every leave request ever filed (pending, rejected, from
  // years ago) on every payroll page load.
  // Only leave touching the period (every row of it, paged).
  const approved = await readLeaveRequestsWithoutProof({ status: "approved", overlapFrom: periodStart, overlapTo: periodEnd });

  const summaries = [];
  const leaveDaysByEmployee = new Map();
  // A half-day leave (2026-11-22) covers only half its day: 0.5 day of leave,
  // and the day's own record still counts for the worked half.
  const halfLeaveDaysByEmployee = new Map();

  employees.forEach((employee) => {
    // leave_requests.employee_id holds either form: requests filed before the
    // 0904e12 self-scoping fix carry the SACS-XXX code the portal sent, and
    // every request since carries the auth user UUID the session pins it to.
    // Matching the code alone silently dropped all newer approved leave —
    // no With/Without Pay days auto-filled, and those days were deducted as
    // absences. The summary is keyed by employee.id (UUID) to match
    // attendance_rows' convention.
    const requestsForEmployee = approved.filter(
      (r) => r.employee_id === employee.id || r.employee_id === employee.employee_id,
    );

    const withPayDates = [];
    const withoutPayDates = [];
    const coveredDays = new Set();
    const halfDays = new Set();
    let withPayDays = 0;
    let withoutPayDays = 0;
    // Paid leave by type (2026-11-26): the payslip's "Leave with pay: 2 days (Vacation 1, Sick 1)".
    const withPayByType = {};

    requestsForEmployee.forEach((request) => {
      const requestStart = String(request.start_date || "");
      const requestEnd = String(request.end_date || requestStart);
      if (!requestStart || !requestEnd) return;
      if (requestEnd < periodStart || requestStart > periodEnd) return;

      const overlapStart = requestStart > periodStart ? requestStart : periodStart;
      const overlapEnd = requestEnd < periodEnd ? requestEnd : periodEnd;
      if (overlapStart > overlapEnd) return;

      const share = request.half_day ? 0.5 : 1;
      expandDateRange(overlapStart, overlapEnd).forEach((day) => {
        (share < 1 ? halfDays : coveredDays).add(day);
        if (!isLeaveWorkingDay(day, holidays)) return;
        if (includeDay && !includeDay(day, request, employee)) return;
        if (request.pay_status === "without_pay") { withoutPayDates.push(day); withoutPayDays += share; } else {
          withPayDates.push(day); withPayDays += share;
          const type = String(request.leave_type || "Leave");
          withPayByType[type] = (withPayByType[type] || 0) + share;
        }
      });
    });

    withPayDates.sort();
    withoutPayDates.sort();
    summaries.push({
      employee_id: employee.id,
      with_pay_days: withPayDays,
      with_pay_by_type: withPayByType,
      without_pay_days: withoutPayDays,
      with_pay_dates: withPayDates,
      without_pay_dates: withoutPayDates,
    });
    leaveDaysByEmployee.set(employee.id, coveredDays);
    halfLeaveDaysByEmployee.set(employee.id, halfDays);
  });

  return { summaries, leaveDaysByEmployee, halfLeaveDaysByEmployee };
}

async function fetchAttendanceSummary(supabase, employees, periodStart, periodEnd, leaveDaysByEmployee, prefetchedRows = null, spanFor = null, halfLeaveDaysByEmployee = null) {
  // Filtering by log_date server-side (indexed — attendance_logs_log_date_idx)
  // means the query only ever transfers rows this period could possibly use,
  // instead of pulling the 5000 globally-most-recent rows and filtering them
  // out in JS below — which, once daily volume grew past that cap, could
  // silently return zero/partial rows for an older period being reviewed.
  const rows = prefetchedRows
    ?? (await readPeriodAttendance(supabase, periodStart, periodEnd)).rows;

  const activeEmployeeIds = new Set(employees.map((employee) => employee.id));
  const grouped = new Map();

  employees.forEach((employee) => {
    grouped.set(employee.id, {
      employee_id: employee.id,
      employee_name: employee.full_name,
      employee_type: employee.employee_type,
      present_days: 0,
      late_days: 0,
      absent_days: 0,
      deduction_days: 0,
      unresolved_days: 0,
    });
  });

  // One record per employee per day (the first tap decides the status), so a
  // repeated RFID tap never counts as an extra present, late or absent day.
  const dayKey = (row) => normalizeText(row.log_date, normalizeText(row.time_in, row.created_at)).slice(0, 10);
  collapseDailyTaps(rows || [], { dateKey: dayKey }).forEach((row) => {
    const employeeId = normalizeText(row.employee_id);
    if (!activeEmployeeIds.has(employeeId)) return;

    const key = dayKey(row);
    if (key < periodStart || key > periodEnd) return;
    // Per-cutoff 2nd half: each employee's own window (spanFor, below).
    const own = spanFor ? spanFor(employeeId) : null;
    if (own && (key < own.start_key || key > own.end_key)) return;

    const summary = grouped.get(employeeId);
    if (!summary) return;

    const status = normalizeAttendanceStatus(row.status);
    if (status === "present") summary.present_days += 1;
    if (status === "late") {
      summary.late_days += 1;
      summary.present_days += 1;
    }
    // Incomplete / Pending Correction: neither worked nor unworked until
    // resolved, so counted apart and never as present or absent.
    if (status === "unresolved") summary.unresolved_days += 1;
    if (status === "absent") {
      // An approved leave request (with or without pay) already accounts for
      // this day in leave_summary — counting it here too would let the
      // accountant double-deduct a Leave Without Pay day, or deduct a Leave
      // With Pay day that should cost the employee nothing.
      if (leaveDaysByEmployee?.get(employeeId)?.has(key)) return;
      // Absent on a half-day leave day: only the worked half was missed.
      const share = halfLeaveDaysByEmployee?.get(employeeId)?.has(key) ? 0.5 : 1;
      summary.absent_days += share;
      summary.deduction_days += share;
    }
  });

  return Array.from(grouped.values()).sort((a, b) => a.employee_name.localeCompare(b.employee_name));
}

const ENGINE_ATTENDANCE_COLUMNS = "id,employee_id,branch_id,status,log_date,time_in,time_out,created_at,late_minutes,undertime_minutes,is_half_day,is_early_bird";

/**
 * The period's attendance rows. Closes the period's finished days first
 * (public.attendance_close_days: Incomplete flags and Absent rows -- the same
 * idempotent step the nightly job runs), so the figures never depend on
 * whether the job ran.
 *
 * engineReady is false when the status-engine migration
 * (20260926010000_attendance_status_engine.sql) has not been applied; the
 * rows are then read the old way and payroll refuses to process.
 */
async function readPeriodAttendance(supabase, periodStart, periodEnd, employeeIds = null) {
  const closed = await supabase.rpc("attendance_close_days", { p_from: periodStart, p_to: periodEnd });

  // Paged: PostgREST returns at most max-rows (1000 by default) per request,
  // and a period for 200 employees is ~2,200 rows. A dropped row is an
  // absence or late day payroll never charges. id breaks created_at ties
  // (the nightly close writes many rows in one statement) so pages are stable.
  const buildQuery = () => {
    let query = supabase
      .from("attendance_logs")
      .select(ENGINE_ATTENDANCE_COLUMNS)
      .gte("log_date", periodStart)
      .lte("log_date", periodEnd)
      .eq("archived_duplicate", false);
    return query.order("created_at", { ascending: false }).order("id", { ascending: true });
  };
  // The caller's employees, in chunks (a long id list made the URL too long);
  // the whole school's rows when no list is given.
  const engine = employeeIds && employeeIds.length
    ? await fetchAllIn(buildQuery, "employee_id", employeeIds)
    : await fetchAllRows(buildQuery);
  if (!engine.error && employeeIds && employeeIds.length) {
    // One order across the chunks: newest first, id breaking ties.
    engine.data.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")) || String(a.id).localeCompare(String(b.id)));
  }

  if (!engine.error) return { rows: engine.data || [], engineReady: !closed?.error };

  const legacy = await supabase
    .from("attendance_logs")
    .select("employee_id,status,log_date,time_in,created_at")
    .gte("log_date", periodStart)
    .lte("log_date", periodEnd)
    .order("created_at", { ascending: false })
    .limit(5000);
  if (legacy.error) {
    throw new Error(`Failed to fetch attendance summary: ${legacy.error.message}`);
  }
  return { rows: legacy.data || [], engineReady: false };
}

/**
 * Approved overtime minutes for the period, by attendance log id
 * (public.attendance_overtime_approvals). Only minutes from an approved
 * overtime request count (Part B, 2026-11-22: overtime is paid only from
 * approved requests; overtime_request_sync writes them with the note
 * "Overtime request <id>"). Older direct approvals stay readable in history. `available` is false when the table
 * does not exist yet -- payroll then refuses to process, like it does without
 * the attendance engine, rather than silently paying no overtime.
 */
async function readApprovedOvertime(supabase, periodStart, periodEnd) {
  // Paged for the same reason as readPeriodAttendance: a dropped row is
  // approved overtime that never gets paid.
  const result = await fetchAllRows(() => supabase
    .from("attendance_overtime_approvals")
    .select("log_id,approved_minutes,status")
    .gte("log_date", periodStart)
    .lte("log_date", periodEnd)
    .eq("status", "approved")
    .like("note", "Overtime request %")
    .order("log_id", { ascending: true }));
  if (result.error) return { minutes: new Map(), available: false };
  return {
    minutes: new Map((result.data || []).map((row) => [String(row.log_id), Number(row.approved_minutes) || 0])),
    available: true,
  };
}

/**
 * Days off in the period: date key -> "holiday" (regular) | "special" |
 * "suspension" (a whole-day class / work suspension: no premium). Only days
 * nobody works are in the map, so has() means "not a working day".
 *
 * Two companions ride on the map:
 *   .names        date key -> the holiday's name (payslip lines, reports)
 *   .partialDays  morning / afternoon suspensions: still working days, but
 *                 an Absent on one missed only half a day.
 *   .types        date key -> "holiday" | "special" | "suspension" for every
 *                 calendar day, partial ones too (Tenure Pay Protection).
 *   .forBranch(id) the same map for one employee's branch (20261102010000):
 *                 a branch-only day applies to that branch alone.
 *
 * The map itself holds the nationwide days only (leave days and a period's
 * working days are counted school-wide). A special working day is never in
 * it: it is an ordinary working day.
 */
function holidayMapOf(rows, branchId, scoped) {
  const map = new Map();
  map.names = new Map();
  map.partialDays = new Set();
  map.types = new Map();
  rows.forEach((row) => {
    if (row.type === "special_working") return;
    const limited = Array.isArray(row.branch_ids) && row.branch_ids.length > 0;
    if (limited && (!scoped || !holidayAppliesTo(row, branchId))) return;
    const key = String(row.holiday_date).slice(0, 10);
    const type = row.type === "special" ? "special" : row.type === "suspension" ? "suspension" : "holiday";
    map.names.set(key, String(row.name || "Holiday"));
    map.types.set(key, type);
    if (row.day_part && row.day_part !== "whole") {
      map.partialDays.add(key);
      return;
    }
    map.set(key, type);
  });
  return map;
}

async function readHolidays(supabase, periodStart, periodEnd) {
  const result = await supabase
    .from("attendance_holidays")
    .select("holiday_date,type,name,day_part,branch_ids")
    .gte("holiday_date", periodStart)
    .lte("holiday_date", periodEnd);
  const rows = result.error ? [] : result.data || [];
  const map = holidayMapOf(rows, null, false);
  const byBranch = new Map();
  map.forBranch = (branchId) => {
    const key = String(branchId || "");
    if (!byBranch.has(key)) byBranch.set(key, holidayMapOf(rows, branchId || null, true));
    return byBranch.get(key);
  };
  return map;
}

/**
 * The employee's rest days among the holidays they worked: a holiday on a
 * rest day pays the rest-day rate (src/lib/payroll/attendance-pay.js). Read
 * from the employee's own schedule for that day (attendance_schedule_for).
 */
/**
 * The employee's own rest days among the days that need it: a worked holiday (holiday rate on a
 * rest day) and a worked day with approved overtime (rest-day premium, 130 % / 169 %). 2026-11-25:
 * only holidays were looked up, so overtime on a plain rest day (a Sunday) was paid at 125 %.
 */
async function restDaysFor(supabase, employee, logs, holidays, overtimeMinutes) {
  const days = [...new Set(logs
    .filter((row) => row.time_in && row.time_out && (holidays.has(row.log_date) || (Number(overtimeMinutes?.get?.(String(row.id))) || 0) > 0))
    .map((row) => row.log_date))];
  const rest = new Set();
  await Promise.all(days.map(async (day) => {
    const result = await supabase.rpc("attendance_schedule_for", { p_employee: employee.id, p_branch: employee.branch_id || null, p_day: day });
    const workingDays = result.error ? null : (Array.isArray(result.data) ? result.data[0] : result.data)?.working_days;
    const isoDay = ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const off = Array.isArray(workingDays) && workingDays.length ? !workingDays.map(Number).includes(isoDay) : isoDay >= 6;
    if (off) rest.add(day);
  }));
  return rest;
}

const PAYROLL_NOT_READY_MESSAGE = "Payroll cannot be processed yet: apply the attendance and payroll-rate database migrations (supabase/migrations/20260926010000_attendance_status_engine.sql, 20260926020000_payroll_rate_configs.sql, 20260926090000_payroll_legal_rules_and_atomic_commit.sql, 20261003010000_semi_monthly_payroll.sql and 20261006010000_school_payroll_sheet.sql) first.";

/** A new hire's paid days on the payslip (docs/payroll-schedule-loans-awol.md §7.6). */
function newHireNote(hire) {
  return {
    hired_on: hire.hired_on,
    days: hire.days,
    daily_rate: hire.daily_rate,
    amount: hire.amount,
    text: `Hired ${formatDateKey(hire.hired_on)}: ${hire.days} day${hire.days === 1 ? "" : "s"} × ${money(hire.daily_rate)}`,
  };
}

/** Why a new hire has no payslip for a period that ended before the hire date. */
function notHiredRefusal(hire, periodLabel) {
  return `Hired ${formatDateKey(hire.hired_on)}, after ${periodLabel}: there is no payslip for this period.`;
}

/** Zero amounts for a 1st half with no Final payslip. */
const NO_FIRST_HALF = Object.freeze({ gross_pay: 0, total_deductions: 0, total_incentives: 0, net_pay: 0, basic_earned: 0 });

/**
 * Semi-monthly payroll (src/lib/payroll/semi-monthly.js), for a period from
 * SEMI_MONTHLY_RULES_EFFECTIVE: which half it is and, for the 2nd half, the
 * month's attendance window (lock day), the monthly tax table, and per
 * employee what the month settles against: the 1st half already paid, a
 * balance carried from last month, incentives and overload hours filed for
 * the month, and fixed contribution amounts.
 *
 * `ready` is false when the 2nd half cannot be computed (migration not
 * applied, or no tax table); payroll then refuses to process.
 */
/**
 * The year-end leave conversion per employee (src/lib/payroll/leave-conversion.js), only for the Dec 16–31 half
 * and only when it is on: the pool's unused days as the payslip is processed (approved leave only) × the
 * daily rate of the salary then. Never throws: nothing is converted when it cannot be read.
 */
async function loadYearEndLeaveConversion(supabase, employees, period) {
  const out = new Map();
  if (!isYearEndPeriod(period?.start_key) || !(employees || []).length) return out;
  try {
    const setting = await loadLeaveConversion(supabase);
    if (!setting.enabled) return out;
    const year = Number(String(period.start_key).slice(0, 4));
    const balances = await loadLeaveBalances(supabase, employees.map((e) => e.id), year);
    for (const e of employees) {
      const b = balances[e.id];
      if (!b) continue;
      const remaining = b.pool ? b.pool.remaining : b.with_pay_remaining;
      out.set(e.id, leaveConversionFor({ setting, remaining, monthlySalary: e.basic_salary, status: e.employment_status }));
    }
  } catch { /* nothing converted */ }
  return out;
}

async function loadSemiMonthlyContext(supabase, employees, period, configs) {
  const half = halfOf(period.start_key);
  const month = monthInfo(monthKeyOf(period.start_key));
  const previous = monthInfo(shiftMonth(month.month_key, -1));
  // The lock day in force for a month's 2nd half (the payslip schedule's
  // attendance cut-off, or the attendance_lock_day rate before it exists),
  // and the day the 1st cutoff reads attendance to.
  const { lockDayFor, firstCutoffFor } = await resolveCutoffs(supabase, configs);
  // Off (the school): days after the lock day are never deducted, so the
  // month reads only its own 1st to the lock day.
  const carryOver = Number(resolveRate(configs, "carry_after_lock", {}, `${month.month_key}-16`).value) !== 0;
  const window = monthlyWindow(month.month_key, lockDayFor, { carryOver });
  // Per-cutoff attendance (semi-monthly.js): each half deducts its own days.
  const perCutoff = usesCutoffAttendance(period.start_key);
  const firstWindow = firstHalfWindow(month.month_key, lockDayFor, firstCutoffFor(month.month_key), { carryOver });
  const secondWindow = secondHalfWindow(month.month_key, lockDayFor, firstWindow);
  const base = {
    half,
    month_key: month.month_key,
    month_label: month.label,
    first_half_label: month.first_half_label,
    second_half_label: month.second_half_label,
    window,
    lock_day: lockDayFor(month.month_key),
    carry_over: carryOver,
    lockDayFor,
    per_cutoff: perCutoff,
    first_window: firstWindow,
    second_window: secondWindow,
    // The half's own attendance days (the Early Bird window too).
    cutoff_window: perCutoff ? (half === "first" ? firstWindow : secondWindow) : window,
  };

  // These employees' entries of the three periods, every row: one unpaged
  // read stopped at PostgREST's 1,000 rows, so past ~330 employees a 1st-half
  // payslip looked missing to the 2nd half (scale test 2026-10-22).
  const { entries } = await readPayrollEntries(supabase, {
    employeeIds: employees.map((employee) => employee.id),
    labels: [month.first_half_label, month.second_half_label, previous.second_half_label],
  });
  const find = (employeeId, label) => entries.find((entry) => entry.employee_id === employeeId && entry.pay_period === label) || null;

  const byEmployee = new Map();
  if (half === "first") {
    employees.forEach((employee) => {
      byEmployee.set(employee.id, {
        ...base,
        second_half_final: find(employee.id, month.second_half_label)?.status === "paid",
        // A Final 1st half may still be reprocessed (e.g. HR rejected its run)
        // after the 2nd half is Final: the 2nd half then needs recompute (2026-11-15).
        first_half_final: find(employee.id, month.first_half_label)?.status === "paid",
        attendance_window: perCutoff ? firstWindow : null,
      });
    });
    return { ...base, ready: true, tax_table: [], byEmployee };
  }

  const [taxResult, contributionResult, itemResult, cash] = await Promise.all([
    supabase.from("payroll_tax_brackets")
      .select("id,version_id,effective_date,bracket_over,base_tax,rate_pct,created_at")
      .lte("effective_date", period.start_key),
    supabase.from("payroll_contribution_amounts")
      .select("employee_id,effective_date,sss,philhealth,pagibig,created_at")
      .lte("effective_date", period.start_key),
    fetchAllRows(() => supabase.from("payroll_monthly_incentives")
      .select("id,employee_id,item_date,kind,description,amount,hours,created_at,approval_status,decided_at,reason,non_taxable,pay_type_id")
      .eq("archived", false)
      .gte("item_date", SEMI_MONTHLY_RULES_EFFECTIVE)
      .lte("item_date", window.end_key)
      .order("item_date", { ascending: true })
      .order("id", { ascending: true })),
    // Cash advance installments: deducted on the 2nd half with everything else.
    loadCashAdvanceContext(supabase, employees.map((employee) => employee.id), period),
  ]);
  // Loans (payroll_loans): amortized on the 2nd half (src/lib/payroll/loans.js).
  const loanContext = await loadLoanContext(supabase, employees.map((employee) => employee.id), period);
  // Licensed-teacher subsidy (src/lib/payroll/teacher-subsidy.js) and the
  // exempt ceiling it shares with the 13th month (a Payroll Rate).
  const subsidyContext = await loadSubsidyContext(supabase, employees.map((employee) => employee.id), period);
  // Year-end tax annualizations the Accountant scheduled onto this 2nd cutoff
  // (src/lib/payroll/year-end-tax.js, 20261029010000).
  const yearEndTax = await loadYearEndTaxContext(supabase, employees.map((employee) => employee.id), period);
  // Leave conversion on the Dec 16–31 payslip (2026-11-26): unused days of the pool × the daily rate.
  const leaveConversion = await loadYearEndLeaveConversion(supabase, employees, period);
  const ceilingRate = resolveRate(configs, "benefits_exempt_ceiling", {}, period.start_key);
  const benefitsCeiling = ceilingRate.source === "config" ? Number(ceilingRate.value) : DEFAULT_BENEFITS_CEILING;
  // A custom Additional Pay type: its name on the payslip line (2026-11-26).
  if (itemResult.data) itemResult.data = await withPayTypeNames(supabase, itemResult.data);
  const failed = taxResult.error || contributionResult.error || itemResult.error || !cash.ready || !loanContext.ready || !subsidyContext.ready
    || !yearEndTax.ready;
  const taxTable = failed ? [] : taxTableFromRows(resolveTaxTableRows(taxResult.data, period.start_key));
  if (failed || !taxTable.length) {
    return { ...base, ready: false, tax_table: [], byEmployee };
  }

  employees.forEach((employee) => {
    const first = find(employee.id, month.first_half_label);
    const firstPaid = first?.status === "paid";
    const totals = first?.payroll?.totals || {};
    // A 1st cutoff that deducted its own attendance: this half reads only the
    // days after its window. Otherwise (a 1st half paid in full before the
    // per-cutoff rule, or not processed) this half settles the whole month.
    // A Draft counts as an estimate (decision 2026-11-14): its figures, never
    // ₱0; processing still waits for it to be Final (first_half_block).
    const firstMonthly = first?.payroll?.monthly || {};
    const firstPerCutoff = first && firstMonthly.rule === PER_CUTOFF_RULE && firstMonthly.window?.end_key;
    const attendanceWindow = firstPerCutoff
      ? { start_key: addDayKey(firstMonthly.window.end_key, 1), end_key: window.end_key }
      : window;
    const previousSecond = find(employee.id, previous.second_half_label);
    const carryIn = previousSecond?.status === "paid" ? toAmount(previousSecond.payroll?.monthly?.carry_over_out || 0) : 0;

    // Fixed amounts set for this employee (Super Admin → Contribution Amounts);
    // a blank one stays computed from the legal table.
    const fixed = (contributionResult.data || [])
      .filter((row) => row.employee_id === employee.id)
      .sort((a, b) => (String(b.effective_date).localeCompare(String(a.effective_date)) || String(b.created_at || "").localeCompare(String(a.created_at || ""))))[0] || null;
    const contributionAmounts = {};
    ["sss", "philhealth", "pagibig"].forEach((type) => {
      if (fixed && fixed[type] !== null && fixed[type] !== undefined) contributionAmounts[type] = toAmount(fixed[type]);
    });

    // Filed after the lock: counted next month.
    const items = (itemResult.data || []).filter((item) => item.employee_id === employee.id
      && isApproved(item)
      && payrollMonthFor(String(item.item_date).slice(0, 10), manilaDateKey(new Date(filedAtOf(item) || Date.now())), lockDayFor) === month.month_key);

    byEmployee.set(employee.id, {
      ...base,
      first_half: firstPaid || firstPerCutoff
        ? {
          status: firstPaid ? "final" : "draft",
          estimate: !firstPaid,
          payslip_no: first.payslip_no || null,
          // What the 2nd half stores of this 1st half (Needs recompute, 2026-11-15).
          basis: firstPaid ? firstHalfBasis(first) : null,
          gross_pay: toAmount(totals.gross_pay),
          total_deductions: toAmount(totals.total_deductions),
          total_incentives: toAmount(totals.total_incentives),
          net_pay: floorNetPay(totals.net_pay),
          basic_earned: basicEarnedFromPayroll(first.payroll),
          // Per-cutoff 1st half: its Rate, the attendance it deducted and what
          // it paid beyond the Rate (the month's tax sees both).
          per_cutoff: Boolean(firstPerCutoff),
          basic_salary: toAmount(first.payroll?.basic_salary),
          window: firstPerCutoff ? firstMonthly.window : null,
          attendance_deductions: firstPerCutoff ? toAmount(firstMonthly.attendance_deductions) : 0,
          extra_earnings: firstPerCutoff ? toAmount(firstMonthly.extra_earnings) : 0,
          // Its Early Bird / Perfect Attendance bonuses: "other benefits"
          // under the exempt ceiling with this half's (2026-10-26).
          bonuses: toAmount(toAmount(totals.early_bird_winner_incentive) + toAmount(totals.perfect_attendance_incentive)),
        }
        : { status: first ? "draft" : "not_processed", payslip_no: null, ...NO_FIRST_HALF },
      attendance_window: attendanceWindow,
      carry_in: carryIn,
      carry_from: carryIn ? previous.label : null,
      contribution_amounts: contributionAmounts,
      items,
      tax_table: taxTable,
      advances: cash.advances.filter((row) => row.employee_id === employee.id),
      repaid: cash.repaid,
      loans: loanContext.byEmployee.get(employee.id) || [],
      subsidy: subsidyContext.byEmployee.get(employee.id) || null,
      benefits_ceiling: benefitsCeiling,
      // 13th month, subsidy and bonuses already paid this tax year.
      benefits_ytd: subsidyContext.benefitsYtd?.get(employee.id) || 0,
      working_days: workingDaysIn(period.start_key, period.end_key),
      year_end_tax: yearEndTax.byEmployee.get(employee.id) || null,
      leave_conversion: leaveConversion.get(employee.id) || null,
    });
  });

  return { ...base, ready: true, tax_table: taxTable, byEmployee };
}

/**
 * Each half paid on its own attendance (payroll_per_half, the school's payroll
 * sheet: src/lib/payroll/school-sheet.js). Per employee: the contribution
 * amounts set for them, the incentives and overload hours counted in the
 * month (paid on the 2nd half, by the lock day, as in the semi-monthly rule),
 * and their active cash advances with what Final payslips of other periods
 * already repaid.
 *
 * `ready` is false when a table it needs is missing (migrations
 * 20261003010000_semi_monthly_payroll.sql / 20261006010000_school_payroll_sheet.sql
 * not applied); payroll then refuses to process.
 */
async function loadPerHalfContext(supabase, employees, period, configs, holidays) {
  const half = halfOfPeriod(period.start_key);
  const month = monthInfo(monthKeyOf(period.start_key));
  const lockDayFor = await resolveLockDayFor(supabase, configs);
  const employeeIds = employees.map((employee) => employee.id);
  const none = { data: [], error: null };

  const [contributionResult, itemResult, cash] = await Promise.all([
    supabase.from("payroll_contribution_amounts")
      .select("employee_id,effective_date,sss,philhealth,pagibig,created_at")
      .lte("effective_date", period.start_key),
    half === "second"
      ? fetchAllRows(() => supabase.from("payroll_monthly_incentives")
        .select("id,employee_id,item_date,kind,description,amount,hours,created_at,approval_status,decided_at,reason,non_taxable,pay_type_id")
        .eq("archived", false)
        .gte("item_date", SEMI_MONTHLY_RULES_EFFECTIVE)
        .lte("item_date", month.end_key)
        .order("item_date", { ascending: true })
        .order("id", { ascending: true }))
      : none,
    loadCashAdvanceContext(supabase, employeeIds, period),
  ]);
  // A custom Additional Pay type: its name on the payslip line (2026-11-26).
  if (itemResult.data) itemResult.data = await withPayTypeNames(supabase, itemResult.data);
  const failed = contributionResult.error || itemResult.error || !cash.ready;
  const { advances, repaid } = cash;

  const workingDays = workingDaysIn(period.start_key, period.end_key, holidays);
  const byEmployee = new Map();
  employees.forEach((employee) => {
    const fixed = (contributionResult.data || [])
      .filter((row) => row.employee_id === employee.id)
      .sort((a, b) => (String(b.effective_date).localeCompare(String(a.effective_date)) || String(b.created_at || "").localeCompare(String(a.created_at || ""))))[0] || null;
    const contributionAmounts = {};
    ["sss", "philhealth", "pagibig"].forEach((type) => {
      if (fixed && fixed[type] !== null && fixed[type] !== undefined) contributionAmounts[type] = toAmount(fixed[type]);
    });
    const items = (itemResult.data || []).filter((item) => item.employee_id === employee.id
      && isApproved(item)
      && payrollMonthFor(String(item.item_date).slice(0, 10), manilaDateKey(new Date(filedAtOf(item) || Date.now())), lockDayFor) === month.month_key);
    byEmployee.set(employee.id, {
      half,
      month_key: month.month_key,
      working_days: workingDays,
      contribution_amounts: contributionAmounts,
      items,
      advances: advances.filter((row) => row.employee_id === employee.id),
      repaid,
    });
  });

  return { ready: !failed, half, working_days: workingDays, byEmployee };
}

/**
 * Active cash advances of these employees that a period may deduct, and what
 * Final payslips of OTHER periods already repaid (src/lib/payroll/cash-advance.js).
 * `ready` is false when the table is missing (20261006010000_school_payroll_sheet.sql).
 */
async function loadCashAdvanceContext(supabase, employeeIds, period) {
  const advanceResult = await fetchAllRows(() => supabase.from("payroll_cash_advances")
    .select("id,employee_id,date_granted,principal,installment_amount,deduct_on,start_date,status,description,created_at")
    .eq("status", "active")
    .lte("start_date", period.start_key)
    .order("date_granted", { ascending: true })
    .order("id", { ascending: true }));
  if (advanceResult.error) return { ready: false, advances: [], repaid: new Map() };

  const advances = (advanceResult.data || []).filter((row) => employeeIds.includes(row.employee_id));
  const borrowers = [...new Set(advances.map((row) => row.employee_id))];
  const paidResult = borrowers.length
    ? await fetchAllIn(() => supabase.from("payroll_entries")
      .select("id,employee_id,pay_period,status,payroll")
      .eq("status", "paid")
      .order("id", { ascending: true }), "employee_id", borrowers)
    : { data: [], error: null };
  return {
    ready: !paidResult.error,
    advances,
    repaid: repaidByAdvance(paidResult.data || [], { excludePeriod: period.label }),
  };
}

/**
 * Everything payroll needs for one period, per employee: the rate versions in
 * force on the period's first day, the attendance lines computed from the
 * logs, and the approved leave.
 *
 * `through` (a date inside the period) counts attendance and leave only up to
 * that day, for a payslip generated before the period ends: days that have
 * not happened yet are never absences or leave deductions.
 */
async function loadPeriodPayContext(supabase, employees, period, { through = null, actor = null } = {}) {
  const employeeIds = employees.map((employee) => employee.id);
  const rateResult = await loadRateConfigs(supabase);
  // The SSS salary credit table in force on the period's first day; null
  // (the ₱500-step formula) until 20261026020000 is applied.
  const mscTable = mscTableOn((await loadSssMscRows(supabase)).rows, period.start_key);
  // The basic salary in force on the period's first day (HR's salary changes,
  // 20261027010000): a raise from a later month leaves this period on the old
  // salary. Before the migration there is no history and nothing changes.
  const salaryHistory = await loadSalaryChanges(supabase);
  employees.forEach((employee) => {
    employee.basic_salary = salaryOn(salaryHistory.rows, employee.id, period.start_key, employee.basic_salary);
  });
  // The school's payroll sheet: each half paid on its own attendance
  // (payroll_per_half), so neither half settles the month.
  const perHalf = usesPerHalfRule(rateResult.configs, period.start_key);
  // Semi-monthly payroll: the 2nd half counts the month's attendance window
  // (from the day after last month's lock day to this month's), and leave
  // filed after the lock is counted next month.
  const semi = usesSemiMonthlyRules(period.start_key) && !perHalf
    ? await loadSemiMonthlyContext(supabase, employees, period, rateResult.configs)
    : null;
  const settling = semi?.half === "second";
  // Per-cutoff 1st half: its own window (Oct 1-15 generated on the 15th:
  // Oct 1-14). A 2nd half reads the month's window and each employee keeps
  // the part their own 1st half did not already deduct (semi.byEmployee).
  const firstCutoff = semi?.half === "first" && semi.per_cutoff;
  const span = settling ? semi.window : firstCutoff ? semi.first_window : period;
  const lastDay = through && through >= span.start_key && through < span.end_key ? through : span.end_key;
  const ownSpan = (employeeId) => {
    const own = settling ? semi.byEmployee.get(employeeId)?.attendance_window : null;
    if (!own) return { start_key: span.start_key, end_key: lastDay };
    return { start_key: own.start_key, end_key: own.end_key < lastDay ? own.end_key : lastDay };
  };
  // Without carry-over only leave days inside the window count; a leave day
  // after the lock day is never deducted, like an absence.
  const leaveFrom = settling && semi.carry_over ? SEMI_MONTHLY_RULES_EFFECTIVE : span.start_key;
  const inMonth = settling && semi.carry_over
    ? (day, request) => payrollMonthFor(day, manilaDateKey(new Date(request.submitted_at || Date.now())), semi.lockDayFor) === semi.month_key
    : null;
  // A leave day inside the window an employee's per-cutoff 1st half already
  // paid (or deducted) is not counted again.
  const includeLeaveDay = settling
    ? (day, request, employee) => {
      const firstWindow = semi.byEmployee.get(employee?.id)?.first_half?.window;
      if (firstWindow && day >= firstWindow.start_key && day <= firstWindow.end_key) return false;
      return inMonth ? inMonth(day, request) : true;
    }
    : null;
  // Holidays first: leave days are counted on working days only.
  const holidays = await readHolidays(supabase, leaveFrom < span.start_key ? leaveFrom : span.start_key, period.end_key);
  const [leaveContext, attendance, overtimeResult, school, tenure, requestSettings, substitutionContext] = await Promise.all([
    buildLeaveContext(employees, leaveFrom, lastDay, holidays, includeLeaveDay),
    readPeriodAttendance(supabase, span.start_key, lastDay, employeeIds),
    readApprovedOvertime(supabase, span.start_key, lastDay),
    perHalf ? loadPerHalfContext(supabase, employees, period, rateResult.configs, holidays) : null,
    // Tenure Pay Protection (20261015010000); none until the migration is applied.
    loadTenureProtection(supabase, { employeeIds }),
    // Overtime on a regular working day: the requests setting (Part B, 125%).
    readRequestSettings(supabase),
    // Substitute teaching (Part C): approved substitutions, with the substitutes' shifts and taps.
    loadSubstitutionContext(supabase, employeeIds, span.start_key, lastDay),
  ]);
  const { summaries: leaveSummary, leaveDaysByEmployee, halfLeaveDaysByEmployee } = leaveContext;

  const attendanceRows = await fetchAttendanceSummary(
    supabase,
    employees,
    span.start_key,
    lastDay,
    leaveDaysByEmployee,
    attendance.rows,
    settling ? ownSpan : null,
    halfLeaveDaysByEmployee,
  );

  // The period's one Early Bird winner, from the half's own attendance days
  // (src/lib/payroll/early-bird.js). Only for per-cutoff periods; a read or
  // write problem never stops payroll, it only leaves the incentive out.
  let earlyBird = { enabled: false, available: false, winner: null, window: null, error: null };
  if (semi?.per_cutoff || (perHalf && usesCutoffAttendance(period.start_key))) {
    const window = semi ? semi.cutoff_window : { start_key: period.start_key, end_key: period.end_key };
    const ebWindow = { start_key: window.start_key, end_key: through && through < window.end_key && through >= window.start_key ? through : window.end_key };
    try {
      earlyBird = { ...(await resolveEarlyBirdWinner(supabase, { period, window: ebWindow, actor })), window: ebWindow, error: null };
    } catch (error) {
      earlyBird = { enabled: true, available: false, winner: null, window: ebWindow, error: sanitizeError(error) };
    }
  }

  // Part E step 6: Perfect Attendance / Early Bird are paid only once HR approves (from the setting's period).
  const incentiveGate = await loadIncentiveGate(supabase, period);
  // Special working days in the period (20261124130000); none before it is applied.
  const specialDays = await supabase.from("special_working_days").select("*").is("cancelled_at", null).eq("pay_type", "extra")
    // From a month before: a settling payslip's own span can start before its period; extraDayLines keeps its own span.
    .gte("work_date", new Date(Date.parse(`${period.start_key}T00:00:00Z`) - 31 * 864e5).toISOString().slice(0, 10)).lte("work_date", period.end_key).then((r) => (r.error ? [] : r.data || []), () => []);

  const dayKey = (row) => normalizeText(row.log_date, normalizeText(row.time_in, row.created_at)).slice(0, 10);
  const logsByEmployee = new Map();
  collapseDailyTaps(attendance.rows, { dateKey: dayKey }).forEach((row) => {
    const employeeId = normalizeText(row.employee_id);
    if (!logsByEmployee.has(employeeId)) logsByEmployee.set(employeeId, []);
    logsByEmployee.get(employeeId).push({ ...row, log_date: dayKey(row) });
  });

  // Days worked in each branch (a transfer mid-period: one payslip in the
  // branch at processing, the days per branch listed on it; decision
  // 2026-10-22, scenario EM-07). Each tapped day keeps the branch it was
  // recorded at.
  const branchNames = new Map(((await supabase.from("branches").select("id,name")).data || []).map((b) => [b.id, b.name]));
  const branchDaysFor = (employeeId, own) => {
    const counts = new Map();
    (logsByEmployee.get(employeeId) || [])
      .filter((row) => row.time_in && row.branch_id && row.log_date >= own.start_key && row.log_date <= own.end_key)
      .forEach((row) => counts.set(row.branch_id, (counts.get(row.branch_id) || 0) + 1));
    if (counts.size < 2) return null;
    return [...counts.entries()].map(([branchId, days]) => ({ branch_id: branchId, branch_name: branchNames.get(branchId) || "—", days }))
      .sort((a, b) => b.days - a.days);
  };

  // Holiday duty (20261102010000): a worked holiday is paid only when HR
  // assigned the day or approved the work; a holiday on the employee's rest
  // day pays the rest-day rate. Read before the (synchronous) loop below.
  const duty = await loadDutyForPeriod(supabase, span.start_key, lastDay);
  const restDaysByEmployee = new Map(await Promise.all(employees.map(async (employee) => {
    const own = ownSpan(employee.id);
    const logs = (logsByEmployee.get(employee.id) || []).filter((row) => row.log_date >= own.start_key && row.log_date <= own.end_key);
    return [employee.id, await restDaysFor(supabase, employee, logs, holidays.forBranch(employee.branch_id), overtimeResult.minutes)];
  })));

  // Pay basis per category / status / type (Part A, 20261121010000). Unknown = monthly.
  const classification = await loadClassificationContext(supabase, employees.map((e) => e.id)).catch(() => null);
  // The category / status / type in effect on the period's first day.
  const classificationOf = (employeeId) => {
    const profile = classification?.profiles.get(employeeId);
    if (!profile) return null;
    const c = classificationOn(profile, classification.changes.get(employeeId) || [], period.start_key);
    return { employee_type: c.employee_type, employment_status: c.employment_status, employment_type: c.employment_type };
  };

  const byEmployee = new Map();
  employees.forEach((employee) => {
    const resolved = resolveRates(
      rateResult.configs,
      {
        employeeId: employee.id,
        branchId: employee.branch_id,
        position: employee.rate_position,
        // From LEGAL_RULES_EFFECTIVE the daily rate is the employee's own salary.
        monthlySalary: employee.basic_salary,
      },
      period.start_key,
    );
    const own = ownSpan(employee.id);
    const auto = computeAttendancePay({
      logs: (logsByEmployee.get(employee.id) || []).filter((row) => row.log_date >= own.start_key && row.log_date <= own.end_key),
      leaveDays: leaveDaysByEmployee.get(employee.id),
      halfLeaveDays: halfLeaveDaysByEmployee.get(employee.id),
      rates: resolved,
      periodStart: own.start_key,
      periodEnd: own.end_key,
      overtime: overtimeResult.minutes,
      overtimeRegularPct: requestSettings.overtime_regular_pct,
      // The employee's branch: a branch-only closure counts for its people.
      holidays: holidays.forBranch(employee.branch_id),
      restDays: restDaysByEmployee.get(employee.id),
      holidayPremiumAllowed: duty.available
        ? (key) => Boolean(duty.byEmployee.get(String(employee.id))?.assigned.has(key) || duty.byEmployee.get(String(employee.id))?.approved.has(key))
        : undefined,
      // Granted Tenure Pay Protection waives the covered deductions.
      protection: tenure.available
        ? buildProtection({
          employee,
          policies: tenure.policies,
          grants: tenure.grants,
          breaks: tenure.breaks,
          holidayTypeOn: (key) => holidays.forBranch(employee.branch_id).types?.get(key) || null,
        }) || undefined
        : undefined,
    });
    const leave = leaveSummary.find((row) => row.employee_id === employee.id) || null;
    // Part C: this payslip's approved substitutions, paid only when the substitute's taps cover them.
    const mySubs = (substitutionContext.byEmployee.get(employee.id) || []).filter((r) => (r.sub_date >= own.start_key || r.late) && r.sub_date <= own.end_key);
    // 2026-11-26: paid as overtime (regular day 125%; holiday rates from the table; rest day 130%, past 8 h 169%).
    const substitution = mySubs.length ? computeSubstitutionPay({
      subs: mySubs,
      tapsOf: (date) => substitutionContext.tapsOf(employee.id, date),
      dayKindOf: (date) => {
        const type = holidays.forBranch(employee.branch_id).types?.get(date);
        if (type === "holiday") return "holiday";
        if (type === "special") return "special";
        return substitutionContext.shiftOf(employee.id, date) ? "regular" : "rest_day";
      },
      overtimeOf: (date) => substitutionContext.overtimeOf(employee.id, date),
      // One daily total on a rest day: the overtime already paid that day counts toward the 8 h first.
      restDayOvertimeMinutesOf: (date) => (auto.earnings || []).filter((e) => e.type === "overtime" && e.rest_day && e.log_date === date)
        .reduce((sum, e) => sum + (Number(e.quantity) || 0), 0),
      rates: { ...rateValues(resolved), overtime_regular_pct: requestSettings.overtime_regular_pct },
      settings: substitutionContext.settings,
    }) : null;
    byEmployee.set(employee.id, {
      resolved,
      auto,
      substitution,
      leave,
      semi: semi?.byEmployee.get(employee.id) || null,
      school: school?.byEmployee.get(employee.id) || null,
      // The attendance days this payslip deducts.
      attendance_span: own,
      early_bird: earlyBird,
      incentive_gate: incentiveGate,
      special_extra: extraDayLines({ days: specialDays, person: employee, logs: logsByEmployee.get(employee.id) || [],
        dailyRate: rateValues(resolved).daily, spanStart: own.start_key, spanEnd: own.end_key }),
      branch_days: branchDaysFor(employee.id, own),
      msc_table: mscTable,
      classification: classificationOf(employee.id),
    });
  });

  // What the batch table and the Single Entry form show and pre-fill.
  const enrichedRows = attendanceRows.map((row) => {
    const context = byEmployee.get(row.employee_id);
    const employee = employees.find((e) => e.id === row.employee_id);
    if (!context || !employee) return row;
    const values = rateValues(context.resolved);
    const basic = toAmount(Number(employee.basic_salary || 0) / 2);
    // The very computation processing runs, with nothing overridden, so the
    // pre-filled defaults can never differ from what the server would use.
    const preview = buildEmployeePayroll({ employee, context, input: {}, period, actor: null });
    return {
      ...row,
      late_days: context.auto.counts.late_days,
      late_minutes: context.auto.counts.late_minutes,
      undertime_minutes: context.auto.counts.undertime_minutes,
      half_days: context.auto.counts.half_days,
      perfect_attendance: context.auto.perfect_attendance,
      // Part E step 6: held for HR / on track so far (the form's preview pays what the server pays).
      rule_incentives: preview.payroll?.rule_incentives || null,
      pay: {
        counts: context.auto.counts,
        amounts: context.auto.amounts,
        unit_amounts: context.auto.unit_amounts,
        perfect_attendance: context.auto.perfect_attendance,
        blocking: context.auto.blocking,
        ...(context.auto.protected ? { tenure_protection: context.auto.protected, tenure_protection_amount: context.auto.protected_amount } : {}),
      },
      rates: values,
      rate_versions: Object.fromEntries(Object.entries(context.resolved).map(([type, rate]) => [
        type,
        { effective_date: rate.effective_date, scope: rate.scope, source: rate.source },
      ])),
      defaults: {
        basic_salary: basic,
        ...preview.defaults,
      },
    };
  });

  return {
    period,
    through: lastDay,
    engineReady: attendance.engineReady && overtimeResult.available,
    ratesReady: rateResult.available && (!semi || semi.ready) && (!school || school.ready),
    semi,
    school,
    leaveSummary,
    attendanceRows: enrichedRows,
    byEmployee,
    earlyBird,
  };
}

/**
 * The employer's share of the month's contributions and what the school
 * remits to each agency (2026-10-26). Kept at payroll.employer_contributions,
 * outside payroll.monthly and the totals: it never changes gross, taxable
 * income or net pay, and the employee's payslip never shows it.
 *
 * No employer share for a type the employee is exempt from (an amount of 0
 * set for them), nor in a month with no earnings (no contributions at all).
 */
function employerShare({ salary, rates, mscTable, used, source = {}, noEarnings = false, half = null, contributionHalf = 2 }) {
  const monthly = noEarnings ? { sss: 0, sss_ec: 0, philhealth: 0, pagibig: 0 } : employerContributions(salary, rates, { mscTable });
  const exempt = (type) => source?.[type] === "employee" && !(toAmount(used[type]) > 0);
  let er = {
    sss: exempt("sss") ? 0 : monthly.sss,
    sss_ec: exempt("sss") ? 0 : monthly.sss_ec,
    philhealth: exempt("philhealth") ? 0 : monthly.philhealth,
    pagibig: exempt("pagibig") ? 0 : monthly.pagibig,
  };
  // The school's per-half sheet: the employer's share on the same payslip(s)
  // as the employee's (contribution_half).
  if (half) {
    const split = contributionsForHalf({ sss: er.sss, philhealth: er.philhealth, pagibig: er.pagibig }, half, contributionHalf);
    const ec = contributionsForHalf({ sss: er.sss_ec, philhealth: 0, pagibig: 0 }, half, contributionHalf).sss;
    er = { ...split, sss_ec: ec };
  }
  const ee = { sss: toAmount(used.sss), philhealth: toAmount(used.philhealth), pagibig: toAmount(used.pagibig) };
  const remit = {
    sss: toAmount(ee.sss + er.sss + er.sss_ec),
    philhealth: toAmount(ee.philhealth + er.philhealth),
    pagibig: toAmount(ee.pagibig + er.pagibig),
  };
  return {
    employee: ee,
    employer: { ...er, total: toAmount(er.sss + er.sss_ec + er.philhealth + er.pagibig) },
    remit: { ...remit, total: toAmount(remit.sss + remit.philhealth + remit.pagibig) },
    rates: {
      sss_er_pct: Number(rates.sss_er_pct) || 0, philhealth_er_pct: Number(rates.philhealth_er_pct) || 0, pagibig_er_pct: Number(rates.pagibig_er_pct) || 0,
      sss_msc: monthly.sss_msc || null,
    },
  };
}

const DEVIATION_TOLERANCE = 0.005;

function differs(a, b) {
  return Math.abs(toAmount(a) - toAmount(b)) > DEVIATION_TOLERANCE;
}

// Every override is a salary, contribution, tax, day count or minute count,
// none of which can be negative; a negative one would raise net pay (e.g. SSS
// -5,000 adds 5,000). The form has min="0" but the API is reachable directly,
// so the floor is enforced here too.
/**
 * The basic salary is the one in force on the period's first day, from the
 * employee's record and HR's salary changes (2026-10-26): never typed while
 * processing payroll. A different value sent is refused (code salary_locked).
 */
const SALARY_LOCKED = "The basic salary comes from the employee's record (HR changes it, with the month it starts) and cannot be changed while processing payroll.";

function basicTyped(input, computed) {
  return input !== undefined && input !== null && input !== "" && differs(input, computed);
}

/**
 * An attendance figure the form overrides must be a number from 0 to what
 * the period can hold (its days; undertime: its minutes), never letters
 * (which pickAmount would read as 0). Returns an error message, or null.
 */
function attendanceInputError(deductions, period) {
  const days = period?.start_key && period?.end_key
    ? Math.round((Date.parse(`${period.end_key}T00:00:00Z`) - Date.parse(`${period.start_key}T00:00:00Z`)) / 86400000) + 1
    : 31;
  const limits = [
    ["absences_days", "Absent days", days],
    ["late_days", "Late days", days],
    ["half_days", "Half days", days],
    ["leave_without_pay_days", "Leave without pay days", days],
    ["undertime_minutes", "Undertime minutes", days * 24 * 60],
  ];
  for (const [field, label, max] of limits) {
    const raw = deductions?.[field];
    if (raw === undefined || raw === null || raw === "") continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > max) return `${label} must be a number from 0 to ${max} for this period.`;
  }
  // Amounts sent with the payslip: a number within its limit, never letters.
  const amounts = [
    ["sss", "SSS", CONTRIBUTION_MAX],
    ["philhealth", "PhilHealth", CONTRIBUTION_MAX],
    ["pagibig", "Pag-IBIG", CONTRIBUTION_MAX],
    ["withholding_tax", "Withholding tax", PESO_MAX],
  ];
  for (const [field, label, max] of amounts) {
    const raw = deductions?.[field];
    if (raw === undefined || raw === null || raw === "") continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > max) return `${label} must be an amount from ₱0 to ${pesoLimit(max)}.`;
  }
  return null;
}

/** An attendance override reason longer than REASON_MAX, as a message. */
function overrideReasonError(reason) {
  return normalizeText(reason).length > REASON_MAX ? `The override reason can be at most ${REASON_MAX} characters.` : null;
}

function pickAmount(value, fallback) {
  if (value === undefined || value === null || value === "") return Math.max(0, toAmount(fallback));
  return Math.max(0, toAmount(value));
}

function rateSnapshot(resolved) {
  return Object.fromEntries(Object.entries(resolved || {}).map(([type, rate]) => [type, {
    value: Number(rate.value) || 0,
    config_id: rate.config_id,
    effective_date: rate.effective_date,
    scope: rate.scope,
    scope_ref: rate.scope_ref,
    source: rate.source,
  }]));
}

/**
 * Semi-monthly 1st half: Monthly Salary / 2, no deductions at all.
 * Attendance, leave, incentives, contributions and tax are all settled in
 * the 2nd half. Basic salary may still be overridden, with a reason.
 */
function buildFirstHalfPayroll({ employee, context, input = {}, period, actor }) {
  const { resolved, auto } = context;
  const semi = context.semi;
  const rates = rateValues(resolved);
  const reason = normalizeText(input.override_reason).slice(0, REASON_MAX);
  const halfPay = computeFirstHalf({ monthlySalary: employee.basic_salary }).semi_monthly_pay;
  // A new hire is paid by the day from the hire date (§7.6), not the full Rate.
  const hire = hireProration({
    dateHired: employee.date_hired,
    startKey: period.start_key,
    endKey: period.end_key,
    dailyRate: rates.daily,
    cap: halfPay,
    divisor: rates.working_days_per_year,
  });
  const defaultBasic = hire ? hire.amount : halfPay;
  const salaryTyped = basicTyped(input.basic_salary, defaultBasic);
  const basic = toAmount(defaultBasic);
  const deviations = [];

  const none = { absent: 0, late: 0, undertime: 0, half_day: 0, perfect_attendance: 0 };
  const payroll = computeTotals({ basic_salary: basic, rates, deductions: {}, incentives: {}, attendance_amounts: none, earnings: {} });
  payroll.basic_earned = toAmount(basic);
  payroll.monthly = {
    rule: SEMI_MONTHLY_RULE,
    half: "first",
    month_key: semi.month_key,
    month_label: semi.month_label,
    second_half_label: semi.second_half_label,
    monthly_salary: toAmount(employee.basic_salary),
    semi_monthly_pay: toAmount(basic),
    net_pay: payroll.totals.net_pay,
    ...(hire && !hire.not_hired ? { new_hire: newHireNote(hire) } : {}),
  };
  // The school's payroll sheet, 1-15: the full Rate, nothing deducted.
  payroll.sheet = {
    ...sheetFigures({
      basic,
      daily: rates.daily,
      hourly: rates.hourly,
      periodDays: periodDaysFor(rates.working_days_per_year, workingDaysIn(period.start_key, period.end_key)),
    }),
    half: "first",
  };

  const nowIso = new Date().toISOString();
  payroll.audit = {
    period: { label: period.label, start_key: period.start_key, end_key: period.end_key },
    rates: rateSnapshot(resolved),
    attendance: {
      counts: auto.counts,
      perfect_attendance: auto.perfect_attendance,
      source_log_ids: [],
      blocking: [],
    },
    lines: { deductions: [], incentives: [] },
    deviations: deviations.length
      ? { items: deviations, reason: reason || null, by: actor?.userId || null, by_name: actor?.name || null, at: nowIso }
      : null,
    computed_at: nowIso,
    computed_by: actor?.userId || null,
    computed_by_name: actor?.name || null,
  };

  return {
    payroll,
    deviations,
    reason,
    // Attendance is counted in the 2nd half, so nothing here waits on it.
    blocking: [],
    refusal: salaryTyped ? SALARY_LOCKED : hire?.not_hired
      ? notHiredRefusal(hire, period.label)
      : semi.second_half_final && !semi.first_half_final
        ? `${semi.second_half_label} is already Final and settled the whole month, so the 1st half can no longer be processed.`
        : null,
    refusal_code: salaryTyped ? "salary_locked" : hire?.not_hired ? "not_hired_yet" : "month_settled",
    defaults: {
      statutory_method: "semi_monthly_first",
      semi_monthly: "first",
      basic_salary: defaultBasic,
      sss: 0,
      philhealth: 0,
      pagibig: 0,
      withholding_tax: 0,
      overtime: 0,
      holiday_pay: 0,
    },
  };
}

/**
 * Semi-monthly 2nd half. computeTotals() priced the whole month; the payslip
 * pays the month less what the 1st half already paid and any balance carried
 * in. Its gross / incentives / deductions are what the month adds beyond the
 * 1st half, so the two payslips of a month add up to the month in records,
 * dashboards and reports. payroll.monthly keeps the month's figures for the
 * payslip.
 */
function applySecondHalfSettlement(payroll, { settlement, semi, rates, firstCutoff = null, window = null }) {
  const month = { ...payroll.totals };
  const first = semi.first_half || NO_FIRST_HALF;
  // After a per-cutoff 1st half, computeTotals() priced only this half's
  // attendance and earnings on the monthly salary: this payslip's gross is
  // the salary less the 1st half's Rate, its incentives are its own.
  const gross = firstCutoff
    ? toAmount(month.gross_pay - firstCutoff.basic_salary)
    : toAmount(month.gross_pay - first.gross_pay);
  const incentives = firstCutoff ? toAmount(month.total_incentives) : toAmount(month.total_incentives - first.total_incentives);
  payroll.totals = {
    ...month,
    gross_pay: gross,
    total_incentives: incentives,
    total_deductions: toAmount(gross + incentives - settlement.second_half_net),
    carry_over_deduction: settlement.carry_in,
    net_pay: settlement.net_pay,
  };
  // 13th month: the month's basic less unpaid absences, less the 1st half's.
  const earnedThisMonth = Math.max(0, toAmount(payroll.basic_salary - month.absence_deduction - month.leave_without_pay_deduction));
  payroll.basic_earned = firstCutoff
    ? Math.max(0, toAmount(payroll.basic_salary - firstCutoff.basic_salary - month.absence_deduction - month.leave_without_pay_deduction))
    : toAmount(earnedThisMonth - first.basic_earned);
  payroll.monthly = {
    rule: SEMI_MONTHLY_RULE,
    half: "second",
    // Per-cutoff: this payslip deducted only its own window's attendance.
    attendance_rule: firstCutoff ? PER_CUTOFF_RULE : null,
    month_key: semi.month_key,
    month_label: semi.month_label,
    window: firstCutoff && window ? window : semi.window,
    first_half_window: firstCutoff?.window || null,
    lock_day: semi.lock_day,
    divisor: Number(rates.working_days_per_year) || null,
    first_half_label: semi.first_half_label,
    first_half_status: first.status || "not_processed",
    first_half_payslip_no: first.payslip_no || null,
    // The 1st-half figures this payslip was computed with: a later change
    // marks it "Needs recompute" (src/lib/payroll/run-roster.js).
    first_half_basis: first.basis || null,
    carry_from: semi.carry_from || null,
    ...settlement,
    absent_deduction: toAmount(month.absence_deduction),
    leave_without_pay_deduction: toAmount(month.leave_without_pay_deduction),
    late_deduction: toAmount(month.late_deduction),
    undertime_deduction: toAmount(month.undertime_deduction),
    half_day_deduction: toAmount(month.half_day_deduction),
    attendance_incentives: toAmount(month.perfect_attendance_incentive),
    other_incentive: toAmount(month.other_incentive),
    overtime_pay: toAmount(month.overtime_pay),
    holiday_pay: toAmount(month.holiday_pay),
    // Licensed-teacher subsidy paid on this payslip, and the loan / cash
    // advance repayments it takes (both already inside the month's net).
    subsidy_pay: toAmount(month.subsidy_pay || 0),
    leave_conversion_pay: toAmount(month.leave_conversion_pay || 0),
    loan_deduction: toAmount(month.loan_deduction || 0),
    month_totals: { gross_pay: month.gross_pay, total_deductions: month.total_deductions, total_incentives: month.total_incentives, net_pay: month.net_pay },
  };
}

/**
 * One employee's payroll for one period, computed on the server.
 *
 * Attendance figures always come from the logs (context.auto). The Single
 * Entry form may override them (allowAttendanceOverrides), and anyone may
 * change basic salary, SSS, PhilHealth, Pag-IBIG or Leave Without Pay days
 * from their defaults -- every such change is a deviation, recorded with who
 * made it and why, and kept as its own is_override line next to the computed
 * lines rather than replacing them.
 */
/** Line labels of the Additional Pay kinds (2026-11-23). */
const ITEM_KIND_LABELS = { honorarium: "Honorarium", bonus: "Bonus", adjustment: "Adjustment" };
const shortDate = (key) => new Date(`${String(key).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

// Everyone is paid a monthly salary (no part-time employees, 2026-11-23): the per-hour pay basis is gone.
function buildEmployeePayroll(args) {
  return buildEmployeePayrollMonthly(args);
}

function buildEmployeePayrollMonthly({ employee, context, input = {}, allowAttendanceOverrides = false, period, actor }) {
  const { resolved, auto, leave } = context;
  // Semi-monthly payroll (src/lib/payroll/semi-monthly.js): the 1st half is
  // half the salary with nothing deducted; the 2nd half settles the month.
  const semi = context.semi || null;
  // Before per-cutoff attendance the 1st half deducted nothing at all.
  if (semi?.half === "first" && !semi.per_cutoff) return buildFirstHalfPayroll({ employee, context, input, period, actor });
  // Per-cutoff 1st half (from CUTOFF_ATTENDANCE_EFFECTIVE): Rate less this
  // window's attendance only -- no tax, contributions, loans or other
  // deductions; those all come on the 2nd half.
  const firstCutoff = semi?.half === "first" && semi.per_cutoff;
  const settling = semi?.half === "second";
  // The 2nd half after a per-cutoff 1st half: this window's attendance only,
  // the month's tax and contributions on the whole month's earnings.
  const firstHalfCutoff = settling && semi.first_half?.per_cutoff ? semi.first_half : null;
  // The school's payroll sheet (payroll_per_half): this half on its own
  // attendance, with fixed / exempt contributions and cash advances.
  const school = context.school || null;
  const rates = rateValues(resolved);
  const deductionsIn = input.deductions || {};
  const incentivesIn = input.incentives || {};
  const reason = normalizeText(input.override_reason).slice(0, REASON_MAX);
  const deviations = [];
  const note = (field, def, value) => {
    if (differs(def, value)) deviations.push({ field, default: toAmount(def), value: toAmount(value) });
  };

  // The 2nd half computes the whole month on the monthly salary.
  const normalBasic = settling ? toAmount(employee.basic_salary) : toAmount(Number(employee.basic_salary || 0) / 2);
  // A new hire is paid by the day from the hire date (§7.6): the 2nd half
  // settles the month on hire date → month end; a per-half payslip, its half.
  const hireSpan = settling
    ? (() => { const month = monthInfo(semi.month_key); return { startKey: month.start_key, endKey: month.end_key }; })()
    : { startKey: period.start_key, endKey: period.end_key };
  const hire = (settling || school || firstCutoff)
    ? hireProration({ dateHired: employee.date_hired, ...hireSpan, dailyRate: rates.daily, cap: normalBasic, divisor: rates.working_days_per_year })
    : null;
  const defaultBasic = hire ? hire.amount : normalBasic;
  const salaryTyped = basicTyped(input.basic_salary, defaultBasic);
  const basic = toAmount(defaultBasic);

  // From LEGAL_RULES_EFFECTIVE: SSS / PhilHealth / Pag-IBIG from the legal
  // base of the MONTHLY salary, half per payslip, and withholding tax from the
  // BIR table (src/lib/payroll/statutory.js). Before it: a flat % of the
  // period's basic and no default tax, exactly as payslips were computed then.
  const legal = usesLegalRules(period?.start_key);
  // The 2nd half deducts the whole month's share once, or the fixed amounts
  // set for the employee (Super Admin -> Contribution Amounts).
  // Per-half: the month's amounts (fixed, legal, or the employee's own; 0 =
  // exempt), deducted on the payslip contribution_half names.
  // Either way the month's amounts come from the legal tables, or the fixed
  // amounts when "Contributions as fixed amounts" is on (the school's sheet:
  // SSS ₱400, Pag-IBIG ₱200), and an employee's own amounts win (0 = exempt).
  const schoolMonthly = school || (legal && settling)
    ? monthlyContributionsFor(employee.basic_salary, rates, (school || semi).contribution_amounts, { mscTable: context.msc_table })
    : null;
  const legalContributions = legal
    ? (settling
      ? { ...monthlyContributions(employee.basic_salary, rates, { mscTable: context.msc_table }), ...schoolMonthly }
      : school
        ? contributionsForHalf(schoolMonthly, school.half, rates.contribution_half)
        : periodContributions(employee.basic_salary, rates, { mscTable: context.msc_table }))
    : null;
  // A month with no earnings has no contributions (§5.3, decision of Oct
  // 10, 2026): set below, once the month's gross is known.
  let noEarnings = false;
  const contributionDefault = (type) => (noEarnings || firstCutoff
    ? 0
    : legal
      ? legalContributions[type]
      : peso(basic * (rates[`${type}_pct`] || 0) / 100));

  // Leave comes from approved leave requests. With Pay is never editable.
  const leaveWithPayDays = toAmount(leave?.with_pay_days || 0);
  const leaveWithPayByType = leave?.with_pay_by_type && typeof leave.with_pay_by_type === "object" ? leave.with_pay_by_type : {};
  const defaultWithoutPay = toAmount(leave?.without_pay_days || 0);
  const leaveWithoutPayDays = pickAmount(deductionsIn.leave_without_pay_days, defaultWithoutPay);
  note("leave_without_pay_days", defaultWithoutPay, leaveWithoutPayDays);

  const computed = {
    absences_days: auto.counts.absent_days,
    late_days: auto.counts.late_days,
    undertime_minutes: auto.counts.undertime_minutes,
    half_days: auto.counts.half_days,
  };
  const used = { ...computed };
  let perfectAttendance = auto.perfect_attendance;

  if (allowAttendanceOverrides) {
    used.absences_days = pickAmount(deductionsIn.absences_days, computed.absences_days);
    used.late_days = pickAmount(deductionsIn.late_days, computed.late_days);
    used.undertime_minutes = pickAmount(deductionsIn.undertime_minutes, computed.undertime_minutes);
    used.half_days = pickAmount(deductionsIn.half_days, computed.half_days);
    Object.keys(computed).forEach((field) => note(field, computed[field], used[field]));
    if (typeof incentivesIn.perfect_attendance === "boolean" && incentivesIn.perfect_attendance !== auto.perfect_attendance) {
      perfectAttendance = incentivesIn.perfect_attendance;
      deviations.push({ field: "perfect_attendance", default: auto.perfect_attendance, value: perfectAttendance });
    }
  }

  const unit = auto.unit_amounts;
  const finalAmounts = {
    absent: differs(used.absences_days, computed.absences_days) ? peso(used.absences_days * unit.absent) : auto.amounts.absent,
    // N late days = 1 absence; an overridden count reprices only that rule,
    // the per-minute part (if switched on) stays as computed from the logs.
    late: differs(used.late_days, computed.late_days)
      ? peso((unit.late_days_per_absent > 0 ? Math.floor(used.late_days / unit.late_days_per_absent) * unit.absent : 0)
        + (auto.amounts.late_minutes_charge || 0))
      : auto.amounts.late,
    undertime: differs(used.undertime_minutes, computed.undertime_minutes) ? peso((used.undertime_minutes / 60) * unit.hourly) : auto.amounts.undertime,
    half_day: differs(used.half_days, computed.half_days) ? peso(used.half_days * unit.half_day) : auto.amounts.half_day,
    perfect_attendance: perfectAttendance === auto.perfect_attendance
      ? auto.amounts.perfect_attendance
      : (perfectAttendance ? unit.perfect_attendance : 0),
  };

  // Approved overtime and holiday work (never editable here: overtime is
  // approved in Attendance, holidays come from the calendar).
  const overtimePay = toAmount(auto.amounts.overtime || 0);
  const holidayPay = toAmount(auto.amounts.holiday_premium || 0);

  // Semi-monthly 2nd half: incentives and overload hours filed for the month
  // (per-half: also on the 2nd half).
  const items = settling ? semi.items || [] : school?.items || [];
  const overloadRate = peso((Number(rates.hourly) || 0) * (1 + (Number(rates.overload_premium_pct) || 0) / 100));
  const itemAmount = (item) => (item.kind === "overload"
    ? overloadPayFor(rates.hourly, item.hours, rates.overload_premium_pct)
    : toAmount(item.amount));
  const sumItems = (kind, value) => toAmount(items.filter((item) => item.kind === kind).reduce((sum, item) => sum + value(item), 0));
  // Honorarium (taxable), Bonus ("other benefits", exempt up to the ceiling with the 13th month) and
  // Adjustment (+/−; taxable unless it corrects a non-taxable item), 2026-11-23: their own lines, in gross.
  const honorariumPay = sumItems("honorarium", itemAmount);
  const bonusItems = sumItems("bonus", itemAmount);
  const adjustmentTaxable = toAmount(items.filter((i) => i.kind === "adjustment" && !i.non_taxable).reduce((sum, i) => sum + toAmount(i.amount), 0));
  const adjustmentNonTaxable = toAmount(items.filter((i) => i.kind === "adjustment" && i.non_taxable).reduce((sum, i) => sum + toAmount(i.amount), 0));
  // The Accountant's own types (2026-11-26): taxable like an honorarium, or non-taxable (its type said so when filed).
  const customTaxable = toAmount(items.filter((i) => i.kind === "custom" && !i.non_taxable).reduce((sum, i) => sum + toAmount(i.amount), 0));
  const customNonTaxable = toAmount(items.filter((i) => i.kind === "custom" && i.non_taxable).reduce((sum, i) => sum + toAmount(i.amount), 0));
  const otherIncentive = toAmount(sumItems("incentive", itemAmount) + honorariumPay + bonusItems + adjustmentTaxable + adjustmentNonTaxable + customTaxable + customNonTaxable);
  const overloadHours = sumItems("overload", (item) => Number(item.hours) || 0);
  const overloadPay = sumItems("overload", itemAmount);
  // Substitute teaching (Part C, 2026-11-22): this payslip's approved substitutions confirmed by the
  // taps (context.substitution, computed with the attendance). Taxable like other earnings; not in
  // the 13th month (basic salary only); contributions unchanged (monthly basic).
  const substitutionLines = context.substitution?.lines || [];
  const substitutionPay = toAmount(substitutionLines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0));
  // Extra working days (special_working_days, pay_type extra): taxable like other earnings.
  const specialDayLines = context.special_extra || [];
  const specialDayPay = toAmount(specialDayLines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0));

  // Withholding tax on this period's taxable compensation.
  const leaveWithoutPayAmount = toAmount(leaveWithoutPayDays * (Number(rates.daily) || 0));
  // Licensed-teacher subsidy (src/lib/payroll/teacher-subsidy.js): the payout
  // in its payout month, approved missed-month adjustments, and the part of
  // them that is taxable (exempt ceiling shared with the 13th month).
  const subsidy = subsidyForPayslip(settling ? semi.subsidy : null, period, semi?.benefits_ceiling);
  // The period's Early Bird winner (one employee per pay period): its own
  // earnings line, part of gross pay (src/lib/payroll/early-bird.js).
  const earlyBirdComputed = context.early_bird?.winner?.employee_id === employee.id ? context.early_bird.winner : null;
  // Part E step 6 (2026-11-23): from the setting's period, the rule-based
  // incentives are computed as before but paid only once HR approves them
  // (src/lib/payroll/incentive-recommendations.js); a held one pays ₱0 here.
  const attendanceClosed = cutoffClosed(context.attendance_span?.end_key || period.end_key);
  const ruleGate = gateRuleIncentives(context.incentive_gate, employee.id, {
    perfect_attendance: { amount: finalAmounts.perfect_attendance, reasons: ["No late, undertime, absence or half day in the cutoff"] },
    early_bird: {
      amount: earlyBirdComputed ? toAmount(earlyBirdComputed.amount) : 0,
      reasons: earlyBirdComputed ? [`${earlyBirdComputed.early_count} early time-ins (at least ${earlyBirdComputed.threshold_minutes} min before start), the most in ${earlyBirdComputed.period_label}`] : [],
    },
  }, { closed: attendanceClosed });
  const perfectHeld = ruleGate.items.some((i) => i.kind === "perfect_attendance" && !i.paid);
  finalAmounts.perfect_attendance = ruleGate.pay.perfect_attendance;
  const earlyBirdWinner = ruleGate.pay.early_bird > 0 ? earlyBirdComputed : null;
  const earlyBirdPay = earlyBirdWinner ? toAmount(earlyBirdWinner.amount) : 0;
  // A per-cutoff 1st half's attendance and extra earnings are part of the
  // month the 2nd half taxes.
  const prior = {
    priorAttendance: firstHalfCutoff?.attendance_deductions || 0,
    priorEarnings: firstHalfCutoff?.extra_earnings || 0,
  };
  // Early Bird and Perfect Attendance bonuses are "other benefits" (decision
  // 2026-10-26): with the 13th month and an "other benefit" subsidy they are
  // tax-exempt up to the yearly ceiling (₱90,000); only the part above it is
  // taxed. The month's own (both halves) are counted here; earlier months'
  // are in the benefits ledger (payroll_exempt_benefits_paid, 20261026040000).
  const bonuses = (() => {
    if (!settling) return null;
    const amount = toAmount(finalAmounts.perfect_attendance + earlyBirdPay + bonusItems + (firstHalfCutoff?.bonuses || 0));
    const ceiling = Number(semi.benefits_ceiling) || 0;
    const ytd = toAmount(semi.benefits_ytd || 0);
    const subsidyBenefit = subsidy.tax_treatment === "other_benefit" ? toAmount(subsidy.earnings_total) : 0;
    const room = Math.max(0, toAmount(ceiling - ytd - subsidyBenefit));
    const exempt = Math.min(amount, room);
    return { amount, exempt: toAmount(exempt), taxable: toAmount(amount - exempt), ceiling, benefits_ytd: ytd };
  })();
  // Leave conversion (Dec 16–31): an earning; de minimis up to the tax-free days, any excess taxable.
  const leaveConversion = settling && semi?.leave_conversion?.amount > 0 ? semi.leave_conversion : null;
  const leaveConversionPay = leaveConversion ? toAmount(leaveConversion.amount) : 0;
  const nonTaxable = toAmount(subsidy.non_taxable + (bonuses?.exempt || 0) + adjustmentNonTaxable + customNonTaxable + (leaveConversion ? toAmount(leaveConversion.exempt) : 0));
  // 2nd half: the month's gross (contributions do not change it). Nothing
  // earned -> no SSS / PhilHealth / Pag-IBIG by default.
  if (settling) {
    noEarnings = computeSecondHalf({
      monthlySalary: basic,
      dailyRate: rates.daily,
      absenceDeduction: finalAmounts.absent + leaveWithoutPayAmount,
      otherAttendanceDeductions: finalAmounts.late + finalAmounts.undertime + finalAmounts.half_day,
      incentives: finalAmounts.perfect_attendance + otherIncentive + earlyBirdPay,
      overloadHours,
      overloadPay,
      otherEarnings: overtimePay + holidayPay + subsidy.earnings_total + substitutionPay + specialDayPay + leaveConversionPay,
      ...prior,
    }).monthly_gross <= 0;
  }
  // From LEGAL_RULES_EFFECTIVE SSS, PhilHealth, Pag-IBIG and withholding tax
  // are computed from the government rate tables and never typed (decision
  // 2026-10-26): a different value sent is refused (government_deduction_locked)
  // instead of becoming an override; the Accountant flags a figure for review
  // (action "flag_deduction") instead. Attendance overrides are unchanged.
  const governmentChanges = [];
  const governmentValue = (label, input, computed) => {
    if (!legal) return pickAmount(input, computed);
    if (input !== undefined && input !== null && input !== "" && differs(input, computed)) governmentChanges.push(label);
    return Math.max(0, toAmount(computed));
  };
  // The 1st cutoff never deducts contributions or tax.
  const sss = firstCutoff ? 0 : governmentValue("SSS", deductionsIn.sss, contributionDefault("sss"));
  const philhealth = firstCutoff ? 0 : governmentValue("PhilHealth", deductionsIn.philhealth, contributionDefault("philhealth"));
  const pagibig = firstCutoff ? 0 : governmentValue("Pag-IBIG", deductionsIn.pagibig, contributionDefault("pagibig"));
  note("sss", contributionDefault("sss"), sss);
  note("philhealth", contributionDefault("philhealth"), philhealth);
  note("pagibig", contributionDefault("pagibig"), pagibig);
  // 2nd half: once, on the month's taxable income, from the monthly table.
  const settle = (tax, cashAdvanceTotal = 0) => computeSecondHalf({
    monthlySalary: basic,
    dailyRate: rates.daily,
    absentDays: used.absences_days,
    leaveWithoutPayDays,
    leaveWithPayDays,
    absenceDeduction: finalAmounts.absent + leaveWithoutPayAmount,
    otherAttendanceDeductions: finalAmounts.late + finalAmounts.undertime + finalAmounts.half_day,
    incentives: finalAmounts.perfect_attendance + otherIncentive + earlyBirdPay,
    overloadHours,
    overloadPay,
    otherEarnings: overtimePay + holidayPay + subsidy.earnings_total + substitutionPay + specialDayPay + leaveConversionPay,
    nonTaxableEarnings: nonTaxable,
    extraTaxable: subsidy.extra_taxable,
    cashAdvance: cashAdvanceTotal,
    contributions: { sss, philhealth, pagibig },
    taxTable: semi?.tax_table || [],
    withholdingTax: tax,
    firstHalfPaid: semi?.first_half?.net_pay || 0,
    carryIn: semi?.carry_in || 0,
    ...prior,
  });
  const taxDefault = firstCutoff
    ? 0
    : settling
    ? settle(undefined).table_withholding_tax
    : legal
    ? computeWithholdingTax(taxableCompensation({
      basic,
      earnings: overtimePay + holidayPay,
      attendanceDeductions: finalAmounts.absent + finalAmounts.late + finalAmounts.undertime
        + finalAmounts.half_day + leaveWithoutPayAmount,
      contributions: sss + philhealth + pagibig,
    }))
    : 0;
  const withholdingTax = firstCutoff ? 0 : governmentValue("Withholding tax", deductionsIn.withholding_tax, taxDefault);
  const governmentRefusal = salaryTyped ? SALARY_LOCKED : governmentChanges.length
    ? `${governmentChanges.join(", ")} ${governmentChanges.length === 1 ? "is" : "are"} computed from the government rate tables and cannot be changed here. If a figure looks wrong, use Flag for review.`
    : null;
  if (legal) note("withholding_tax", taxDefault, withholdingTax);
  // Loans first, oldest first, from what this payslip can still pay after
  // contributions, tax and any carry-over: partial when pay is short, the
  // rest stays on the balance (src/lib/payroll/loans.js). 2nd half only.
  // A prior-year excess subsidy advance approved for offset comes off first.
  const loanSchedule = settling
    ? scheduleLoans({ loans: semi.loans || [], period, available: toAmount(settle(withholdingTax).second_half_net - subsidy.prior_offset) })
    : { lines: [], total: 0 };
  // Cash advance installments, from what this payslip can still pay. The 2nd
  // half of a settled month deducts them with every other deduction; the 1st
  // half deducts nothing.
  const cashAdvance = settling
    ? scheduleCashAdvances({
      advances: semi.advances || [],
      repaid: semi.repaid || new Map(),
      period,
      available: toAmount(settle(withholdingTax).second_half_net - subsidy.prior_offset - loanSchedule.total),
    })
    : school
    ? scheduleCashAdvances({
      advances: school.advances,
      repaid: school.repaid,
      period,
      available: toAmount(
        basic + overtimePay + holidayPay
        + finalAmounts.perfect_attendance + otherIncentive + overloadPay + substitutionPay + specialDayPay
        - (sss + philhealth + pagibig + withholdingTax
          + finalAmounts.absent + finalAmounts.late + finalAmounts.undertime + finalAmounts.half_day
          + leaveWithoutPayAmount),
      ),
    })
    : { lines: [], total: 0 };
  const settlement = settling ? settle(withholdingTax, toAmount(cashAdvance.total + loanSchedule.total + subsidy.prior_offset)) : null;
  const contributionPct = (type) => (schoolMonthly && schoolMonthly.source[type] !== "legal" ? null : rates[`${type}_pct`]);

  const adjustment = (type, finalAmount, autoAmount, quantity, unitName) => {
    const amount = peso(finalAmount - autoAmount);
    if (Math.abs(amount) < DEVIATION_TOLERANCE && !quantity) return null;
    return {
      type, quantity, unit: unitName, rate: null, rate_config_id: null, amount,
      source_log_id: null, is_override: true, note: reason || null, log_date: null,
    };
  };

  const statutory = (type, amount, pct, isOverride) => (amount > 0 ? {
    type, quantity: pct, unit: pct === null ? null : "percent", rate: basic,
    rate_config_id: pct === null ? null : resolved[`${type}_pct`]?.config_id || null,
    amount: toAmount(amount), source_log_id: null, is_override: isOverride, note: isOverride ? reason || null : null, log_date: null,
  } : null);

  const deductionLines = [
    ...auto.deductions,
    adjustment("absent", finalAmounts.absent, auto.amounts.absent, toAmount(used.absences_days - computed.absences_days), "day"),
    adjustment("late", finalAmounts.late, auto.amounts.late, toAmount(used.late_days - computed.late_days), "late day"),
    adjustment("undertime", finalAmounts.undertime, auto.amounts.undertime, toAmount(used.undertime_minutes - computed.undertime_minutes), "minute"),
    adjustment("half_day", finalAmounts.half_day, auto.amounts.half_day, toAmount(used.half_days - computed.half_days), "day"),
    statutory("sss", sss, contributionPct("sss"), differs(sss, contributionDefault("sss"))),
    statutory("philhealth", philhealth, contributionPct("philhealth"), differs(philhealth, contributionDefault("philhealth"))),
    statutory("pagibig", pagibig, contributionPct("pagibig"), differs(pagibig, contributionDefault("pagibig"))),
    statutory("withholding_tax", withholdingTax, null, legal && differs(withholdingTax, taxDefault)),
    leaveWithoutPayDays > 0 ? {
      type: "leave_without_pay", quantity: leaveWithoutPayDays, unit: "day", rate: rates.daily,
      rate_config_id: resolved.daily?.config_id || null, amount: toAmount(leaveWithoutPayDays * rates.daily),
      source_log_id: null, is_override: differs(leaveWithoutPayDays, defaultWithoutPay),
      note: differs(leaveWithoutPayDays, defaultWithoutPay) ? reason || null : null, log_date: null,
    } : null,
    // A negative 2nd half last month, recovered here.
    settlement?.carry_in > 0 ? {
      type: "carry_over", quantity: null, unit: null, rate: null, rate_config_id: null,
      amount: settlement.carry_in, source_log_id: null, is_override: false,
      note: `Balance carried over from ${semi.carry_from || "last month"}`, log_date: null,
    } : null,
    // Loan amortizations, one line per loan (a partial one says so).
    ...loanSchedule.lines.filter((line) => line.amount > 0).map((line) => ({
      type: "loan", quantity: 1, unit: "payroll", rate: line.amortization, rate_config_id: null,
      amount: line.amount, source_log_id: null, is_override: false,
      note: `${line.description}: balance ${money(line.balance_before)} → ${money(line.balance_after)}`
        + (line.shortfall > 0 ? ` (partial: ${money(line.shortfall)} stays on the balance)` : ""),
      log_date: null,
    })),
    // A prior-year excess subsidy advance offset against this year's subsidy.
    ...subsidy.deductions.map((line) => ({ ...line, rate_config_id: null, source_log_id: null, is_override: false, log_date: null })),
    // Cash advance installments, one line per advance.
    ...cashAdvance.lines.filter((line) => line.amount > 0).map((line) => ({
      type: "cash_advance", quantity: 1, unit: "installment", rate: line.installment, rate_config_id: null,
      amount: line.amount, source_log_id: null, is_override: false,
      note: `${line.description ? `${line.description}: ` : ""}balance ${money(line.balance_before)} → ${money(line.balance_after)}`,
      log_date: null,
    })),
  ].filter(Boolean);

  const incentiveLines = [
    ...auto.incentives.filter((line) => !(perfectHeld && line.type === "perfect_attendance")),
    // Earnings: stored with the incentives, each tied to its attendance log.
    ...(auto.earnings || []),
    adjustment("perfect_attendance", finalAmounts.perfect_attendance, perfectHeld ? 0 : auto.amounts.perfect_attendance, 0, "period"),
    // The period's Early Bird winner, tied to the early time-ins that won it.
    earlyBirdLine(earlyBirdWinner),
    // Licensed-teacher subsidy payout and approved missed-month adjustments.
    ...subsidy.earnings.filter((line) => line.amount > 0)
      .map((line) => ({ ...line, rate_config_id: null, source_log_id: null, is_override: false, log_date: null })),
    // Incentives and overload hours filed for the month (payroll_monthly_incentives).
    ...items.map((item) => (item.kind === "overload"
      ? {
        type: "overload", quantity: toAmount(item.hours), unit: "hour", rate: overloadRate,
        rate_config_id: resolved.overload_premium_pct?.config_id || null, amount: itemAmount(item),
        source_log_id: null, is_override: false, note: item.description || null, log_date: String(item.item_date).slice(0, 10),
      }
      : {
        type: "incentive", quantity: 1, unit: "item", rate: itemAmount(item), rate_config_id: null,
        amount: itemAmount(item), source_log_id: null, is_override: false,
        // "Honorarium: Seminar speaker (Nov 15)"; an incentive keeps its own text.
        note: item.kind === "custom"
          ? `${item.pay_type_name || "Additional pay"}: ${item.description}${item.non_taxable ? " (not taxable)" : ""} (${shortDate(item.item_date)})`
          : ITEM_KIND_LABELS[item.kind] ? `${ITEM_KIND_LABELS[item.kind]}: ${item.description}${item.kind === "adjustment" && item.reason ? `. ${item.reason}` : ""} (${shortDate(item.item_date)})` : item.description || null,
        log_date: String(item.item_date).slice(0, 10), item_kind: item.kind,
      })),
    // Leave conversion (Dec 16–31): "Leave conversion: 3 unused days × ₱1,471.26 = ₱4,413.78".
    leaveConversion ? {
      type: "leave_conversion", quantity: leaveConversion.days, unit: "day", rate: leaveConversion.daily_rate, rate_config_id: null,
      amount: leaveConversionPay, source_log_id: null, is_override: false, note: leaveConversion.note, log_date: null,
    } : null,
    // Extra working days: one line each ("Special working day (Sat Nov 28): …").
    ...specialDayLines.map((l) => ({
      type: "special_working_day", quantity: 1, unit: "day", rate: l.amount, rate_config_id: null, amount: toAmount(l.amount),
      source_log_id: null, is_override: false, note: l.note, log_date: l.work_date,
    })),
    // Substitute teaching, paid as overtime (school policy 2026-11-26): one line per substitution,
    // periods × period length × hourly × the day's overtime rate (src/lib/substitutions/pay.js).
    ...substitutionLines.map((l) => ({
      type: "substitution", quantity: Math.round((l.minutes / 60) * 100) / 100, unit: "hour",
      rate: l.minutes ? toAmount(l.amount / (l.minutes / 60)) : 0, rate_config_id: null, amount: toAmount(l.amount),
      source_log_id: null, is_override: false, note: l.note, log_date: l.log_date, substitution_id: l.source_id, part: l.kind,
    })),
  ].filter(Boolean);

  const payroll = computeTotals({
    basic_salary: basic,
    rates,
    deductions: {
      sss,
      philhealth,
      pagibig,
      withholding_tax: withholdingTax,
      absences_days: used.absences_days,
      late_days: used.late_days,
      late_minutes: auto.counts.late_minutes,
      undertime_minutes: used.undertime_minutes,
      half_days: used.half_days,
      leave_with_pay_days: leaveWithPayDays,
      leave_with_pay_by_type: leaveWithPayByType,
      leave_without_pay_days: leaveWithoutPayDays,
      cash_advance: cashAdvance.total,
      loan: toAmount(loanSchedule.total + subsidy.prior_offset),
    },
    incentives: {
      perfect_attendance: perfectAttendance,
    },
    attendance_amounts: finalAmounts,
    earnings: { overtime: overtimePay, holiday_pay: holidayPay },
    extra: { incentive: otherIncentive, overload: overloadPay, subsidy: subsidy.earnings_total, early_bird_winner: earlyBirdPay, substitution: substitutionPay, special_day: specialDayPay, leave_conversion: leaveConversionPay },
  });
  if (earlyBirdWinner) {
    payroll.early_bird = {
      label: EARLY_BIRD_LABEL,
      amount: earlyBirdPay,
      early_count: earlyBirdWinner.early_count,
      threshold_minutes: earlyBirdWinner.threshold_minutes,
      period_label: earlyBirdWinner.period_label,
      window: earlyBirdWinner.window,
    };
  }
  // What HR decides (synced to incentive_recommendations on save): each computed rule-based incentive, paid or held.
  if (context.incentive_gate?.on) {
    const span = context.attendance_span || { start_key: period.start_key, end_key: period.end_key };
    payroll.rule_incentives = { period_start: period.start_key, period_end: period.end_key, window_start: span.start_key, window_end: span.end_key, closed: attendanceClosed,
      branch_id: employee.branch_id || null, items: ruleGate.items };
  }

  const nowIso = new Date().toISOString();
  payroll.audit = {
    period: { label: period.label, start_key: period.start_key, end_key: period.end_key },
    rates: rateSnapshot(resolved),
    attendance: {
      counts: auto.counts,
      perfect_attendance: auto.perfect_attendance,
      source_log_ids: auto.source_log_ids,
      blocking: auto.blocking,
      // Tenure Pay Protection: each waived deduction with its log and grant.
      // The database copies these into tenure_protection_applications
      // (20261015010000) when the payslip is saved.
      ...(auto.protected?.length ? { tenure_protection: auto.protected, tenure_protection_amount: auto.protected_amount } : {}),
    },
    lines: { deductions: deductionLines, incentives: incentiveLines },
    deviations: deviations.length
      ? { items: deviations, reason: reason || null, by: actor?.userId || null, by_name: actor?.name || null, at: nowIso }
      : null,
    computed_at: nowIso,
    computed_by: actor?.userId || null,
    computed_by_name: actor?.name || null,
  };
  if (settling) {
    applySecondHalfSettlement(payroll, { settlement, semi, rates, firstCutoff: firstHalfCutoff, window: context.attendance_span });
    // The rate and base of each contribution taken from the legal tables, for
    // the payslip ("SSS (5% of ₱18,000 salary credit)"), as of processing:
    // only when the amount deducted is that computed figure (not a fixed,
    // employee or overridden amount).
    const deducted = { sss, philhealth, pagibig };
    const basis = Object.fromEntries(Object.entries(schoolMonthly?.basis || {})
      .filter(([type]) => !differs(deducted[type], legalContributions?.[type])));
    payroll.monthly.contribution_basis = Object.keys(basis).length ? basis : null;
    if (bonuses) payroll.monthly.bonuses = bonuses;
    // Bonus items: counted in the yearly benefits ledger (payroll_exempt_benefits_paid, 20261124120000).
    if (payroll.totals) payroll.totals.bonus_items = bonusItems;
    if (legal) {
      payroll.employer_contributions = employerShare({
        salary: employee.basic_salary, rates, mscTable: context.msc_table, used: deducted, source: schoolMonthly?.source, noEarnings,
      });
    }
  }
  if (firstCutoff) {
    const t = payroll.totals;
    // What this half paid beyond its Rate (overtime, holiday pay,
    // incentives) and what it deducted for attendance: the 2nd half adds both
    // to the month it taxes. Attendance is what makes net = Rate + extras − it
    // (net is floored at zero, so a deduction above the pay counts only up to it).
    const extraEarnings = toAmount(t.gross_pay - basic + t.total_incentives);
    payroll.basic_earned = Math.max(0, toAmount(basic - t.absence_deduction - t.leave_without_pay_deduction));
    payroll.monthly = {
      rule: PER_CUTOFF_RULE,
      half: "first",
      month_key: semi.month_key,
      month_label: semi.month_label,
      second_half_label: semi.second_half_label,
      window: context.attendance_span,
      monthly_salary: toAmount(employee.basic_salary),
      semi_monthly_pay: toAmount(basic),
      attendance_deductions: toAmount(basic + extraEarnings - t.net_pay),
      extra_earnings: extraEarnings,
      net_pay: t.net_pay,
      ...(hire && !hire.not_hired ? { new_hire: newHireNote(hire) } : {}),
    };
    payroll.sheet = {
      ...sheetFigures({
        basic,
        daily: rates.daily,
        hourly: rates.hourly,
        periodDays: periodDaysFor(rates.working_days_per_year, workingDaysIn(period.start_key, period.end_key)),
        absenceDeduction: t.absence_deduction,
        halfDayDeduction: t.half_day_deduction,
        leaveWithoutPayDeduction: t.leave_without_pay_deduction,
        lateDeduction: t.late_deduction,
        undertimeDeduction: t.undertime_deduction,
        overtimeMinutes: auto.counts.overtime_minutes,
        overtimePay: t.overtime_pay,
        overtimePremiumPct: rates.overtime_premium_pct,
        holidayPay: t.holiday_pay,
        incentives: t.total_incentives,
        cashAdvance: 0,
        sss: 0,
        philhealth: 0,
        pagibig: 0,
        withholdingTax: 0,
      }),
      half: "first",
    };
  }
  if (settling) {
    const t = payroll.totals;
    // The school's payroll sheet, 16-end: Rate (monthly ÷ 2) less the missed
    // days, plus OT, less every deduction. Net Pay is what this payslip pays;
    // in the rare case the 1-15 payslip did not pay exactly Rate (or a balance
    // was carried in) the row says so in a note instead of an extra column.
    const sheet = sheetFigures({
      // Rate is monthly ÷ 2 even for a new hire; the note below says why the
      // net differs.
      basic: toAmount((hire ? normalBasic : basic) / 2),
      daily: rates.daily,
      hourly: rates.hourly,
      periodDays: periodDaysFor(rates.working_days_per_year, semi.working_days),
      absenceDeduction: t.absence_deduction,
      halfDayDeduction: t.half_day_deduction,
      leaveWithoutPayDeduction: t.leave_without_pay_deduction,
      lateDeduction: t.late_deduction,
      undertimeDeduction: t.undertime_deduction,
      overtimeMinutes: auto.counts.overtime_minutes,
      overtimePay: t.overtime_pay,
      overtimePremiumPct: rates.overtime_premium_pct,
      holidayPay: t.holiday_pay,
      incentives: payroll.monthly.month_totals.total_incentives,
      // The sheet's cash advance column carries every loan repayment too.
      cashAdvance: toAmount(cashAdvance.total + loanSchedule.total),
      sss,
      philhealth,
      pagibig,
      withholdingTax,
    });
    const difference = toAmount(sheet.net_pay - settlement.second_half_net);
    payroll.sheet = {
      ...sheet,
      half: "second",
      net_pay: settlement.second_half_net,
      ...(Math.abs(difference) >= 0.01 ? {
        net_note: hire && !hire.not_hired
          ? newHireNote(hire).text
          : settlement.carry_in
            ? `Less ${money(settlement.carry_in)} carried over from last month`
            : `1-15 payslip paid ${money(semi.first_half?.net_pay || 0)} instead of ${money(sheet.rate)}`,
      } : {}),
    };
    if (hire && !hire.not_hired) payroll.monthly.new_hire = newHireNote(hire);
    payroll.cash_advances = cashAdvance.lines.filter((line) => line.amount > 0)
      .map((line) => ({ advance_id: line.advance_id, amount: line.amount, balance_after: line.balance_after, description: line.description }));
    // Repaid when this payslip is committed (payroll_commit_entries writes
    // the payroll_loan_payments rows in the same transaction).
    payroll.loans = loanSchedule.lines.map((line) => ({
      loan_id: line.loan_id, loan_type: line.loan_type, description: line.description,
      due: line.due, amount: line.amount, shortfall: line.shortfall,
      balance_before: line.balance_before, balance_after: line.balance_after,
      // A government loan (2026-11-25): its agency and HR's reference number, shown on the payslip line.
      ...(line.agency ? { agency: line.agency, reference_no: line.reference_no || null } : {}),
    }));
    // Licensed-teacher subsidy, settled in the same commit (20261009020000):
    // the year's balance marked paid, its advances (and any approved
    // prior-year excess) closed by 'subsidy_offset', adjustments applied.
    if (subsidy.earnings_total > 0 || subsidy.memos.length || subsidy.loan_payments.length) {
      payroll.subsidy = {
        payout: subsidy.payout, adjustments: subsidy.adjustments_total, prior_offset: subsidy.prior_offset,
        taxable: subsidy.taxable, non_taxable: subsidy.non_taxable, tax_treatment: subsidy.tax_treatment, memos: subsidy.memos,
      };
      payroll.monthly.subsidy_memos = subsidy.memos.map((memo) => memo.text);
      payroll.subsidy_settlement = subsidy.settlement;
      payroll.subsidy_adjustment_ids = subsidy.adjustment_ids;
      payroll.subsidy_loan_payments = subsidy.loan_payments;
      payroll.benefits_excess_taxed = subsidy.benefits_excess_taxed;
    }
    payroll.audit.school_sheet = {
      rule: "semi_monthly",
      contribution_method: Number(rates.contribution_method) === 1 ? "fixed" : "legal",
      monthly_contributions: { sss: schoolMonthly.sss, philhealth: schoolMonthly.philhealth, pagibig: schoolMonthly.pagibig },
      contribution_source: schoolMonthly.source,
      cash_advances: cashAdvance.lines,
    };
    // Year-end tax annualization scheduled onto this payslip: tax due on the
    // whole tax year (this payslip included when it is of that year) less
    // everything withheld, as its own line. The withholding tax above stays
    // as computed (src/lib/payroll/year-end-tax.js).
    if (semi.year_end_tax) {
      const yet = semi.year_end_tax;
      const t = payroll.totals;
      const current = Number(String(period.start_key).slice(0, 4)) === Number(yet.year)
        ? {
          figures: payslipFigures({ pay_period: period.label, payroll }),
          month: Number(String(period.start_key).slice(5, 7)),
          // This payslip's bonuses and "other benefit" subsidy join the
          // benefits ledger only once it is Final.
          benefits: [
            { kind: "bonus", amount: toAmount(toAmount(t.early_bird_winner_incentive) + toAmount(t.perfect_attendance_incentive) + toAmount(t.bonus_items)) },
            { kind: "subsidy_payout", amount: subsidy.tax_treatment === "other_benefit" ? toAmount(subsidy.earnings_total) : 0 },
          ].filter((b) => b.amount > 0),
        }
        : null;
      applyYearEndTax(payroll, yearEndAdjustment({
        year: yet.year, employee: yet.employee, prior: yet.prior, current,
        ceiling: yet.ceiling, taxTable: yet.taxTable, available: settlement.second_half_net,
      }), { annualizationId: yet.record.id, taxYear: yet.year });
    }
  }
  if (school) {
    const t = payroll.totals;
    // The school's payroll sheet columns, from the amounts just charged.
    payroll.sheet = sheetFigures({
      basic,
      daily: rates.daily,
      hourly: rates.hourly,
      periodDays: periodDaysFor(rates.working_days_per_year, school.working_days),
      absenceDeduction: t.absence_deduction,
      halfDayDeduction: t.half_day_deduction,
      leaveWithoutPayDeduction: t.leave_without_pay_deduction,
      lateDeduction: t.late_deduction,
      undertimeDeduction: t.undertime_deduction,
      overtimeMinutes: auto.counts.overtime_minutes,
      overtimePay: t.overtime_pay,
      overtimePremiumPct: rates.overtime_premium_pct,
      holidayPay: t.holiday_pay,
      incentives: t.total_incentives,
      cashAdvance: t.cash_advance_deduction,
      sss,
      philhealth,
      pagibig,
      withholdingTax,
    });
    payroll.sheet.half = school.half;
    // Repaid by this payslip once it is Final (src/lib/payroll/cash-advance.js).
    payroll.cash_advances = cashAdvance.lines.filter((line) => line.amount > 0)
      .map((line) => ({ advance_id: line.advance_id, amount: line.amount, balance_after: line.balance_after, description: line.description }));
    // 13th month: basic pay less unpaid absences.
    payroll.basic_earned = Math.max(0, toAmount(basic - t.absence_deduction - t.leave_without_pay_deduction));
    if (legal) {
      payroll.employer_contributions = employerShare({
        salary: employee.basic_salary, rates, mscTable: context.msc_table, used: { sss, philhealth, pagibig },
        source: schoolMonthly?.source, half: school.half, contributionHalf: rates.contribution_half,
      });
    }
    payroll.audit.school_sheet = {
      rule: "per_half",
      half: school.half,
      working_days: school.working_days,
      contribution_half: Number(rates.contribution_half) || 3,
      contribution_method: Number(rates.contribution_method) === 1 ? "fixed" : "legal",
      monthly_contributions: { sss: schoolMonthly.sss, philhealth: schoolMonthly.philhealth, pagibig: schoolMonthly.pagibig },
      contribution_source: schoolMonthly.source,
      cash_advances: cashAdvance.lines,
    };
  }
  // Per-cutoff payslips list every earning and deduction as its own line.
  if (firstCutoff || firstHalfCutoff) {
    payroll.monthly.cutoff = cutoffBreakdown(payroll, {
      half: firstCutoff ? "first" : "second",
      window: context.attendance_span,
      rate: firstCutoff ? toAmount(basic) : toAmount(basic - firstHalfCutoff.basic_salary),
      hire,
      // The late charge is 0% by the school's rule (2026-10-20: intended).
      lateRateZero: !(Number(rates.late_days_per_absent) > 0) && !(Number(rates.late_minute_charge_pct) > 0),
    });
  }
  // A 1st half never processed stays refused once the 2nd half is Final; a
  // Final one may be reprocessed, and the 2nd half is marked Needs recompute.
  const monthSettled = firstCutoff && semi.second_half_final && !semi.first_half_final;
  // 2nd half: previewed freely, but made Final only after the month's 1st-half
  // payslip is Final (decision 2026-11-13); never assumed ₱0 or half the
  // salary. Someone hired after the 15th has no 1st half to wait for.
  const hiredAfterFirstHalf = settling && String(employee.date_hired || "").slice(0, 10) > `${semi.month_key}-15`;
  const firstHalfBlock = settling && semi.first_half?.status !== "final" && !hiredAfterFirstHalf
    ? `${employee.full_name}'s ${semi.first_half_label} payslip is ${semi.first_half?.status === "draft" ? "still a Draft" : "not processed"}. Process it as Final first (₱0 or prorated when nothing is due), then process ${period.label}.`
    : null;

  return {
    payroll,
    first_half_block: firstHalfBlock,
    deviations,
    reason,
    blocking: auto.blocking,
    refusal: governmentRefusal || (hire?.not_hired
      ? notHiredRefusal(hire, period.label)
      : monthSettled
        ? `${semi.second_half_label} is already Final and settled the whole month, so the 1st half can no longer be processed.`
        : null),
    refusal_code: salaryTyped ? "salary_locked" : governmentRefusal ? "government_deduction_locked" : hire?.not_hired ? "not_hired_yet" : monthSettled ? "month_settled" : null,
    // What the form and the batch table pre-fill (GET).
    defaults: {
      statutory_method: firstCutoff ? "semi_monthly_first" : legal ? "legal" : "flat",
      // The government deductions are computed, never typed (2026-10-26).
      government_locked: legal,
      // Each legal contribution's rate and base, and the tax bracket, for
      // the form's labels ("SSS (5% of ₱15,000 salary credit)").
      contribution_basis: schoolMonthly?.basis || null,
      tax_bracket: settling ? settle(withholdingTax).tax_bracket : null,
      basic_salary: defaultBasic,
      first_half_block: firstHalfBlock,
      // The period's Early Bird incentive when this employee won it.
      early_bird_winner: earlyBirdPay,
      ...(firstCutoff ? {
        semi_monthly: "first",
        per_cutoff: true,
        attendance_window: context.attendance_span,
        monthly: payroll.monthly,
        sheet: payroll.sheet,
      } : {}),
      ...(settling ? {
        // After a per-cutoff 1st half: its attendance and extra earnings are
        // part of the month the tax is computed on.
        per_cutoff: Boolean(firstHalfCutoff),
        prior_attendance: prior.priorAttendance,
        prior_earnings: prior.priorEarnings,
        attendance_window: context.attendance_span,
        semi_monthly: "second",
        other_incentive: otherIncentive,
        overload_hours: overloadHours,
        overload_pay: overloadPay,
        first_half_paid: semi.first_half.net_pay,
        first_half_status: semi.first_half.status,
        // The 1st cutoff's Rate (this payslip's basic is the month's less it),
        // and whether its figures are a Draft's (an estimate).
        first_half_basic: firstHalfCutoff ? toAmount(firstHalfCutoff.basic_salary) : 0,
        first_half_estimate: Boolean(semi.first_half.estimate),
        carry_in: semi.carry_in,
        // Licensed-teacher subsidy this payslip pays, and the part of it that
        // is taxable income (the preview's net and tax estimate).
        subsidy_pay: subsidy.earnings_total,
        // Leave conversion on the Dec 16–31 payslip, and its taxable part (above the tax-free days).
        leave_conversion_pay: leaveConversionPay,
        leave_conversion_taxable: leaveConversion ? toAmount(leaveConversion.taxable) : 0,
        subsidy_taxable: toAmount(subsidy.earnings_total - subsidy.non_taxable + subsidy.extra_taxable),
        // Year-end tax adjustment on this payslip (+ deducted, − refunded).
        year_end_tax: payroll.year_end_tax ? toAmount(payroll.year_end_tax.signed) : 0,
        // This payslip's own gross (the 16-end basic plus its incentives), as
        // HR, Payroll Records and the employee see it; the summary shows the
        // month's gross separately (decision 2026-10-29).
        cutoff_gross: toAmount(payroll.monthly?.cutoff?.gross_pay ?? payroll.totals?.gross_pay),
        year_end_tax_detail: payroll.year_end_tax || null,
        monthly: payroll.monthly,
        sheet: payroll.sheet,
      } : {}),
      ...(school ? {
        per_half: school.half,
        other_incentive: otherIncentive,
        overload_hours: overloadHours,
        overload_pay: overloadPay,
        contribution_source: schoolMonthly.source,
        sheet: payroll.sheet,
      } : {}),
      // Where each contribution comes from: legal table, fixed amount, or
      // the employee's own (the form's hints).
      ...(schoolMonthly ? { contribution_source: schoolMonthly.source } : {}),
      // Cash advance installments this payslip deducts (not editable here:
      // put an advance On Hold in Cash Advances to skip it).
      cash_advance: cashAdvance.total,
      cash_advances: cashAdvance.lines,
      // Loan amortizations this payslip deducts (suspend a loan in Loans to skip it).
      // (plus subsidy advances still open from a year already paid out).
      loan: toAmount(loanSchedule.total + subsidy.prior_offset),
      loans: loanSchedule.lines,
      sss: contributionDefault("sss"),
      philhealth: contributionDefault("philhealth"),
      pagibig: contributionDefault("pagibig"),
      withholding_tax: taxDefault,
      overtime: overtimePay,
      holiday_pay: holidayPay,
    },
  };
}

/**
 * A per-cutoff payslip as lines (payroll.monthly.cutoff), the one shape the
 * employee page, the Accountant's record and the PDF all draw: each earning
 * and each deduction on its own line, gross, total deductions and net.
 */
function cutoffBreakdown(payroll, { half, window, rate, hire, lateRateZero = false }) {
  const t = payroll.totals;
  const d = payroll.deductions;
  const m = payroll.monthly || {};
  const plural = (n, word) => `${n} ${word}${Number(n) === 1 ? "" : "s"}`;
  const earnings = [];
  const deductions = [];
  const earn = (label, amount, note = null) => { if (toAmount(amount) > 0) earnings.push({ label, amount: toAmount(amount), note }); };
  const deduct = (label, amount, note = null) => { if (toAmount(amount) > 0) deductions.push({ label, amount: toAmount(amount), note }); };

  earn(half === "first" ? "Basic pay (1st cutoff)" : "Basic pay (2nd cutoff)", rate,
    hire && !hire.not_hired ? newHireNote(hire).text : "Monthly salary ÷ 2");
  earn("Overtime", t.overtime_pay);
  earn("Holiday pay", t.holiday_pay);
  earn(EARLY_BIRD_LABEL, t.early_bird_winner_incentive,
    payroll.early_bird ? `${plural(payroll.early_bird.early_count, "early time-in")}, the most in ${payroll.early_bird.period_label}` : null);
  earn("Perfect attendance", t.perfect_attendance_incentive);
  // A negative item (a take-back or an Adjustment below zero) is its own deduction line; "Incentives" is the
  // rest (2026-11-25). Before, a net-negative total was left out of the lines and the Gross while the net
  // counted it, so the payslip did not add up (src/lib/payroll/negative-items.js).
  const negativeItems = splitNegativeIncentives(payroll, t.other_incentive);
  earn("Incentives", negativeItems.incentives);
  earn(m.overload_hours ? `Overload pay (${m.overload_hours} h)` : "Overload pay", t.overload_pay);
  earn("Licensed teacher subsidy", t.subsidy_pay);
  // 2026-11-25: substitute teaching and extra working days are in the month's totals and net pay but
  // were missing here, so the payslip did not list them and its Gross was short. One line each.
  const lineItems = payroll.lines?.incentives || [];
  const own = (type, total, label) => {
    const items = lineItems.filter((l) => l.type === type && toAmount(l.amount) > 0);
    const sum = toAmount(items.reduce((s, l) => s + toAmount(l.amount), 0));
    if (items.length && sum === toAmount(total)) items.forEach((l) => earn(label, l.amount, l.note || null));
    else earn(label, total);
  };
  own("substitution", t.substitution_pay, "Overtime (substitution)");
  own("special_working_day", t.special_day_pay, "Special working day");
  earn("Leave conversion", t.leave_conversion_pay);

  negativeItems.deductions.forEach((l) => deduct(l.label, l.amount, l.note));
  deduct(`Absences (${plural(d.absences_days || 0, "day")})`, t.absence_deduction);
  deduct(`Leave without pay (${plural(d.leave_without_pay_days || 0, "day")})`, t.leave_without_pay_deduction);
  deduct(`Late (${plural(d.late_days || 0, "day")})`, t.late_deduction);
  // Late arrivals stay recorded but cost nothing while the rate is 0%
  // (intended): the line says so instead of leaving them unexplained.
  if (lateRateZero && !(toAmount(t.late_deduction) > 0) && (Number(d.late_days) > 0 || Number(d.late_minutes) > 0)) {
    deductions.push({ label: "Late deduction: ₱0 (rate 0%)", amount: 0, note: `${plural(d.late_days || 0, "late day")}, ${d.late_minutes || 0} min recorded; not deducted` });
  }
  deduct(`Undertime (${plural(d.undertime_minutes || 0, "minute")})`, t.undertime_deduction);
  deduct(`Half day (${plural(d.half_days || 0, "day")})`, t.half_day_deduction);
  if (half === "second") {
    // Each with its rate and base, or the tax bracket (2026-10-26).
    const basis = m.contribution_basis || {};
    deduct(contributionLabel("SSS", basis.sss), d.sss);
    deduct(contributionLabel("PhilHealth", basis.philhealth), d.philhealth);
    deduct(contributionLabel("Pag-IBIG", basis.pagibig), d.pagibig);
    deduct(withholdingTaxLabel("Withholding tax", m.tax_bracket), d.withholding_tax, m.taxable_income !== undefined
      ? `Monthly table on the whole month's taxable income, ${money(m.taxable_income)}`
      : null);
    const loanLines = (payroll.loans || []).filter((line) => toAmount(line.amount) > 0);
    // One line per deduction in the payslip's words: "SSS loan (salary loan)", "Cash advance" (2026-11-25).
    loanLines.forEach((line) => deduct(line.description || "Deduction", line.amount, line.agency
      ? `Remaining balance ${money(line.balance_after)}${line.reference_no ? ` · Ref. ${line.reference_no}` : ""}${line.shortfall > 0 ? ` (partial: ${money(line.shortfall)} stays on the balance)` : ""}`
      : `Balance ${money(line.balance_before)} → ${money(line.balance_after)}${line.shortfall > 0 ? ` (partial: ${money(line.shortfall)} stays on the balance)` : ""}`));
    deduct("Subsidy advance offset", toAmount((d.loan || 0) - loanLines.reduce((sum, line) => sum + toAmount(line.amount), 0)));
    (payroll.cash_advances || []).forEach((line) => deduct(line.description ? `Cash advance: ${line.description}` : "Cash advance", line.amount));
    deduct(`Balance carried from ${m.carry_from || "last month"}`, m.carry_in);
    // Year-end tax annualization: a deduction, or a refund (a credit line).
    const yearEnd = yearEndCutoffLine(payroll.year_end_tax);
    if (yearEnd) deductions.push(yearEnd);
  }

  const gross = toAmount(earnings.reduce((sum, line) => sum + line.amount, 0));
  const totalDeductions = toAmount(deductions.reduce((sum, line) => sum + (line.credit ? -line.amount : line.amount), 0));
  return {
    rule: PER_CUTOFF_RULE,
    half,
    window: window ? { start_key: window.start_key, end_key: window.end_key } : null,
    earnings,
    deductions,
    gross_pay: gross,
    total_deductions: totalDeductions,
    net_pay: t.net_pay,
    carry_over_out: toAmount(m.carry_over_out || 0),
    leave_with_pay_days: toAmount(d.leave_with_pay_days || 0),
    // "Leave with pay: 2 days (Vacation 1, Sick 1)" (2026-11-25: was never kept on the cutoff).
    leave_with_pay_by_type: d.leave_with_pay_by_type && typeof d.leave_with_pay_by_type === "object" ? d.leave_with_pay_by_type : null,
  };
}

const DEVIATION_LABELS = {
  basic_salary: "Basic Salary",
  sss: "SSS",
  philhealth: "PhilHealth",
  pagibig: "Pag-IBIG",
  withholding_tax: "Withholding Tax",
  leave_without_pay_days: "Leave Without Pay",
  absences_days: "Absent",
  late_days: "Late",
  undertime_minutes: "Undertime",
  half_days: "Half Day",
  perfect_attendance: "Perfect Attendance",
};

function describeBlocking(blocking) {
  const days = blocking
    .map((item) => `${item.log_date} (${item.status})`)
    .join(", ");
  return `Unresolved attendance: ${days}. Resolve these in Attendance before processing this employee.`;
}

function describeMissingReason(deviations) {
  const fields = [...new Set(deviations.map((d) => DEVIATION_LABELS[d.field] || d.field))].join(", ");
  return `Give a reason for changing ${fields} from the computed values.`;
}

/** Columns kept on the payslip row itself for auditability. */
function recordAuditColumns(entry) {
  const audit = entry.payroll?.audit || {};
  return {
    base_pay: toAmount(entry.payroll?.basic_salary),
    total_incentives: toAmount(entry.payroll?.totals?.total_incentives),
    period_start: audit.period?.start_key || null,
    period_end: audit.period?.end_key || null,
    rate_version_snapshot: audit.rates || null,
    attendance_snapshot: audit.attendance
      ? { ...audit.attendance, lines: audit.lines || null, generation: entry.payroll?.generation || null }
      : null,
    deviations: audit.deviations || null,
    processed_by: entry.processed_by || null,
    processed_by_name: entry.processed_by_name || null,
  };
}

/**
 * The payroll_deductions / payroll_incentives rows for an entry's lines,
 * written in the same transaction as the payslip (commitPayrollEntries).
 */
function buildPayrollLineRows(entry) {
  const audit = entry.payroll?.audit;
  if (!audit?.lines) return { deductions: [], incentives: [] };

  const shape = (line) => ({
    type: line.type,
    quantity: line.quantity ?? null,
    unit: line.unit || null,
    rate: line.rate ?? null,
    rate_config_id: line.rate_config_id || null,
    amount: toAmount(line.amount),
    source_log_id: line.source_log_id || null,
    source_log_ids: Array.isArray(line.source_log_ids) && line.source_log_ids.length ? line.source_log_ids : null,
    is_override: line.is_override === true,
    note: line.note || null,
  });

  return {
    deductions: (audit.lines.deductions || []).map(shape),
    incentives: (audit.lines.incentives || []).map(shape),
  };
}

function mapEntryToRecord(entry) {
  // A per-cutoff payslip's gross includes its incentives, overload and
  // subsidy (monthly.cutoff); totals.gross_pay is the basic pay alone.
  const grossPay = Number(entry.payroll?.monthly?.cutoff?.gross_pay ?? entry.payroll?.totals?.gross_pay ?? 0);
  const totalDeductions = Number(entry.payroll?.totals?.total_deductions || 0);
  const netPay = floorNetPay(entry.payroll?.totals?.net_pay);

  return {
    id: entry.id,
    employee_id: entry.employee_id,
    employee_name: entry.employee_name,
    employee_code: entry.employee_code,
    employee_type: entry.employee_type,
    branch_id: entry.branch_id || null,
    pay_period: entry.pay_period,
    payslip_no: entry.payslip_no || null,
    // The payroll run it was submitted in (a period can have a supplemental run).
    run_id: entry.run_id || null,
    gross_pay: grossPay,
    total_deductions: totalDeductions,
    net_pay: netPay,
    status: entry.status,
    submitted_at: entry.submitted_at,
    updated_at: entry.updated_at,
    payroll: entry.payroll,
  };
}

/**
 * A history row as the list pages use it: the payroll object cut down to the
 * figures Reports shows (statutory deductions and the absence deduction).
 * A year of a 300-employee branch was 13 MB with the whole object.
 */
function compactHistoryRecord(record) {
  const deductions = record.payroll?.deductions || {};
  const totals = record.payroll?.totals || {};
  return {
    ...record,
    payroll: {
      deductions: { sss: deductions.sss, philhealth: deductions.philhealth, pagibig: deductions.pagibig, withholding_tax: deductions.withholding_tax },
      totals: { absence_deduction: totals.absence_deduction },
    },
  };
}

/**
 * Run statuses for every branch and period the entries cover:
 * "branch_id|period label" -> the period's latest run, and "run:<id>" -> that run.
 */
async function loadRunStatuses(supabase, entries) {
  const out = new Map();
  const branchIds = [...new Set(entries.map((entry) => entry.branch_id).filter(Boolean).map(String))];
  if (!branchIds.length) return out;
  const result = await supabase.from("payroll_runs").select("id,branch_id,period_label,status,run_no").in("branch_id", branchIds);
  if (result.error) return out; // approval migration not applied: no run states
  [...(result.data || [])].sort((a, b) => (Number(a.run_no) || 1) - (Number(b.run_no) || 1)).forEach((row) => {
    out.set(`${row.branch_id}|${row.period_label}`, row.status);
    out.set(`run:${row.id}`, row.status);
  });
  return out;
}

/** A Final payslip's HR state: its own run's; not in a run yet = not submitted (null). */
function recordRunStatus(statuses, record) {
  if (record.run_id) return statuses.get(`run:${record.run_id}`) || null;
  const latest = statuses.get(`${record.branch_id}|${record.pay_period}`) || null;
  // Processed after the period's run was approved: waits for a supplemental run.
  return latest === "approved" ? null : latest;
}

function buildPayrollPanels(records) {
  const totals = records.reduce((acc, record) => {
    acc.gross += Number(record.gross_pay || 0);
    acc.deductions += Number(record.total_deductions || 0);
    acc.net += Number(record.net_pay || 0);
    return acc;
  }, { gross: 0, deductions: 0, net: 0 });

  return {
    total_gross: toAmount(totals.gross),
    total_deductions: toAmount(totals.deductions),
    total_net: toAmount(totals.net),
  };
}

function buildPayslipOptions(records, generatedDrafts = []) {
  return [
    ...generatedDrafts.map((entry) => ({
      id: entry.id,
      label: `${entry.employee_name} — ${entry.pay_period} (Draft)`,
    })),
    ...records
      .filter((record) => record.status !== "on_hold")
      .map((record) => ({
        id: record.id,
        label: `${record.employee_name} — ${record.pay_period}`,
      })),
  ];
}

/**
 * The generation window for a period (Asia/Manila dates): the payslip
 * schedule's generation day and window once 20261009010000 is applied,
 * otherwise the original window, opening on the period's last day. The pay date comes from the Pay Calendar.
 */
async function periodWindow(supabase, period) {
  const [payCalendar, schedule, enforcement] = await Promise.all([loadPayCalendar(supabase), loadPayslipSchedule(supabase), loadWindowEnforcement(supabase)]);
  const window = generationWindow(period, {
    payCalendar,
    schedule: schedule ? schedule.forPeriod(period.start_key) : null,
  });
  // The Super Admin's testing switch (window-enforcement.js): ON returns the
  // window unchanged; OFF opens it on any date. Every check below reads this.
  return applyWindowEnforcement(window, enforcement);
}

/**
 * Process Payroll / Process for All write Final payslips, so they are only
 * accepted once the period has ended and until its pay date. Before that,
 * Generate makes a Draft.
 */
function refuseOutsideFinalWindow(genWindow) {
  // After the window closes the Accountant still processes what is missing
  // (2026-10-20: no Super Admin override any more). Every caller refuses a
  // branch whose run is Pending or Approved, and marks the payslip late.
  if (genWindow.state === "final" || genWindow.state === "closed") return null;
  const error = genWindow.state === "not_open"
    ? genWindow.message
    : genWindow.state === "draft"
      ? `This period ends on ${formatDateKey(genWindow.period_end)}: a payslip generated now is a Draft (use Generate). Final payslips are processed from ${formatDateKey(addDayKey(genWindow.period_end, 1))} to the pay date, ${formatDateKey(genWindow.pay_date)}.`
      : genWindow.message;
  return NextResponse.json({ error, code: "generation_window", genWindow }, { status: 403 });
}

/**
 * The run status an attendance override is judged by (src/lib/payroll/
 * override-window.js): the run the payslip is in; not in one yet, the
 * period's latest run, except an approved one (a new payslip then goes into
 * a supplemental run).
 */
function overrideRunStatus({ run, attached }) {
  if (!run) return null;
  return attached || run.status !== "approved" ? run.status : null;
}

/**
 * Logs an attendance override the processing-window rule refused (who and
 * when are the audit row's own actor and time), then answers 403.
 */
async function refuseAttendanceOverride(guard, { state, employee, period, overrides, entry = null, window = null, runStatus = null }) {
  const fields = [...new Set((overrides || []).map((item) => DEVIATION_LABELS[item.field] || item.field))];
  await appendAuditLog({
    actor: guard,
    module: "payroll",
    action: "attendance_override_blocked",
    entity_type: "payroll_entry",
    entity_id: entry?.id || employee?.id || null,
    branch_id: employee?.branch_id || null,
    status: "failed",
    source: "api",
    description: `Attendance override refused for ${employee?.full_name || "an employee"} (${period?.label || "unknown period"}): ${state.message}${fields.length ? ` Fields: ${fields.join(", ")}.` : ""}`,
    metadata: {
      employee_id: employee?.id || null,
      pay_period: period?.label || null,
      code: state.code,
      fields,
      overrides: overrides || [],
      payslip_no: entry?.payslip_no || null,
      run_status: runStatus,
      window: window ? { state: window.state, opens_on: window.opens_on, closes_on: window.closes_on || null, today: window.today } : null,
    },
  }).catch(() => {});
  return NextResponse.json({ error: state.message, code: state.code, window_label: state.window_label }, { status: 403 });
}

const ATTENDANCE_INPUT_KEYS = ["absences_days", "late_days", "undertime_minutes", "half_days", "leave_without_pay_days"];

/** True when a request carries any Absent / Late / Undertime / Half day / Leave without pay figure. */
function carriesAttendanceInput(body) {
  return ATTENDANCE_INPUT_KEYS.some((key) => body?.deductions?.[key] !== undefined && body?.deductions?.[key] !== null && body?.deductions?.[key] !== "");
}

/**
 * An employee outside the Accountant's branch (the branch list does not
 * have them): with attendance figures sent, a refused override, logged;
 * otherwise null (the caller answers "not found").
 */
async function refuseOtherBranchOverride(supabase, guard, body) {
  if (!carriesAttendanceInput(body)) return null;
  const id = normalizeText(body.employee_id);
  if (!id) return null;
  const found = await supabase.from("profiles").select("id,branch_id,full_name").eq("id", id).maybeSingle();
  if (found.error || !found.data) return null;
  const label = normalizeText(body.pay_period);
  const sent = ATTENDANCE_INPUT_KEYS.filter((key) => body.deductions[key] !== undefined).map((field) => ({ field, value: toAmount(body.deductions[field]) }));
  return refuseAttendanceOverride(guard, {
    state: attendanceOverrideState({ sameBranch: false }),
    employee: { id: found.data.id, branch_id: found.data.branch_id, full_name: found.data.full_name },
    period: { label },
    overrides: sent,
  });
}

/**
 * The attendance overrides a request carries for one employee, priced the
 * way buildEmployeePayroll would (for the refusals that answer before the
 * payroll is built). [] when the context cannot be loaded.
 */
async function attendanceOverridesSent(supabase, employee, period, body, actor) {
  try {
    const payContext = await loadPeriodPayContext(supabase, [employee], period, { actor });
    const context = payContext.byEmployee.get(employee.id);
    if (!context) return [];
    const built = buildEmployeePayroll({ employee, context, input: body, allowAttendanceOverrides: true, period, actor });
    return attendanceOverrides(built.deviations);
  } catch {
    return [];
  }
}

function addDayKey(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The employee's payslip state for the period, for the Generate buttons. */
function payslipStateFor(entries, employeeId, periodLabel, runStatuses = null) {
  const entry = entries.find((row) => row.employee_id === employeeId && row.pay_period === periodLabel);
  if (!entry) return null;
  const generation = entry.payroll?.generation || null;
  return {
    entry_id: entry.id,
    // The run this payslip is in, and its status (a period can have a supplemental run).
    run_id: entry.run_id || null,
    run_status: entry.run_id && runStatuses ? runStatuses.get(`run:${entry.run_id}`) || null : null,
    status: entry.status === "draft" ? (generation ? "draft" : "form_draft") : "final",
    payslip_no: entry.payslip_no || null,
    attendance_through: generation?.attendance_through || null,
    generated_at: generation?.generated_at || null,
    generated_by_name: generation?.generated_by_name || null,
  };
}

// Recovers the {start_key, end_key} a period label (e.g. "January 1-15, 2026")
// refers to, by regenerating labels for nearby months' first/second halves and
// matching. Falls back to null (caller uses "today"'s period) when the label
// doesn't match anything in that window — e.g. it's blank, or far outside the
// range anyone would realistically be preparing or reviewing.
function findPeriodRangeByLabel(label) {
  if (!label) return null;
  const now = manilaToday();
  for (let offset = -3; offset <= 3; offset += 1) {
    const monthDate = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const firstHalf = getPayPeriodRange(new Date(monthDate.getFullYear(), monthDate.getMonth(), 1));
    if (firstHalf.label === label) return firstHalf;
    const secondHalf = getPayPeriodRange(new Date(monthDate.getFullYear(), monthDate.getMonth(), 16));
    if (secondHalf.label === label) return secondHalf;
  }
  return null;
}

function getPeriodOptions(entries, shownLabel = "") {
  const unique = new Set(entries.map((entry) => entry.pay_period).filter(Boolean));
  const periods = Array.from(unique.values());

  // Always offer both semi-monthly periods of the current month, regardless
  // of which half "today" falls in, so the second cutoff can be prepared
  // ahead of time and the first stays reachable after it closes.
  const now = manilaToday();
  const secondHalfLabel = getPayPeriodRange(new Date(now.getFullYear(), now.getMonth(), 16)).label;
  const firstHalfLabel = getPayPeriodRange(new Date(now.getFullYear(), now.getMonth(), 1)).label;

  [secondHalfLabel, firstHalfLabel].forEach((label) => {
    if (!periods.includes(label)) periods.unshift(label);
  });

  // Last month's two halves too (fix 2026-11-05): the 2nd half's processing
  // window runs into this month (e.g. Nov 1-3 for October 16-31), and a
  // closed period may still be processed late while its run is not
  // submitted. Without them, a page opened on last month showed that
  // month's figures while the form posted this month's label.
  const lastMonthSecond = getPayPeriodRange(new Date(now.getFullYear(), now.getMonth() - 1, 16)).label;
  const lastMonthFirst = getPayPeriodRange(new Date(now.getFullYear(), now.getMonth() - 1, 1)).label;
  [lastMonthSecond, lastMonthFirst].forEach((label) => {
    if (!periods.includes(label)) periods.push(label);
  });

  // The period the page is showing is always choosable, so the selector and
  // every form post the same label as the figures on screen.
  if (shownLabel && !periods.includes(shownLabel)) periods.push(shownLabel);

  return periods;
}

/* ── 13th month pay (src/lib/payroll/thirteenth-month.js) ─────────────────── */

/** GET ?view=thirteenth_month&year=YYYY: every employee's 13th month from their Final payslips. */
async function handleThirteenthMonthView(supabase, employees, entries, url) {
  const today = manilaDateKey();
  const year = Number(url.searchParams.get("year")) || Number(today.slice(0, 4));
  const open = today >= `${year}-12-01` || await thirteenthMonthTestingOpen(supabase);
  const processed = await supabase
    .from("payroll_thirteenth_month")
    .select("employee_id,year,basic_earned,amount,processed_at,processed_by_name,breakdown")
    .eq("year", year);
  const available = !processed.error;
  const done = new Map((processed.data || []).map((row) => [row.employee_id, row]));
  // Separated employees (alpha test A6): their pro-rated 13th month (basic
  // earned up to the separation ÷ 12) is paid through Final Pay, never in
  // the December run, so it is shown here with where it is paid.
  const separation = new Map(((await fetchAllIn(() => supabase.from("profiles").select("id,separated_on,employee_status,date_hired")
    .order("id", { ascending: true }), "id", employees.map((e) => e.id))).data || []).map((p) => [p.id, p]));

  const rows = employees.map((employee) => {
    const computed = compute13thMonthFromEntries(entries.filter((entry) => entry.employee_id === employee.id), year);
    const person = separation.get(employee.id) || {};
    const separatedOn = person.separated_on && String(person.separated_on).slice(0, 4) === String(year) ? String(person.separated_on).slice(0, 10) : null;
    const row = done.get(employee.id) || null;
    const months = [...new Set(computed.periods.map((p) => p.start_key.slice(0, 7)))].sort();
    return {
      employee_id: employee.id,
      employee_name: employee.full_name,
      employee_code: employee.employee_id,
      employee_type: employee.employee_type,
      total_basic_earned: computed.total_basic_earned,
      amount: computed.amount,
      periods: computed.periods,
      months_covered: months,
      date_hired: person.date_hired || null,
      separated_on: separatedOn,
      paid_in_final_pay: Boolean(row?.breakdown?.final_pay),
      processed: row,
    };
  }).map((row) => ({
    ...row,
    // The row's state (2026-11-09, item 6): Processed (or a "2025 (demo)"
    // history record), paid in Final Pay, pro-rated for Final Pay, Projected
    // (the year so far, before December 1), or Not yet available.
    state: row.processed
      ? (row.processed.breakdown?.final_pay ? "final_pay" : row.processed.breakdown?.demo ? "processed_demo" : "processed")
      : row.separated_on ? "final_pay_pending"
        : row.amount > 0 ? (open ? "ready" : "projected") : "not_available",
  }))
    // A past year lists who has a record or earned basic pay in it.
    .filter((row) => year >= Number(today.slice(0, 4)) || row.processed || row.amount > 0);

  return NextResponse.json({
    year,
    available,
    error: available ? null : PAYROLL_NOT_READY_MESSAGE,
    covers: { from: `${year}-01-01`, to: `${year}-12-31`, label: `January 1 – December 31, ${year} (paid Final payslips)` },
    formula: "Total basic salary earned in the calendar year ÷ 12",
    process_opens: `${year}-12-01`,
    can_process: available && open,
    rows,
    total_amount: toAmount(rows.reduce((sum, row) => sum + (row.processed ? Number(row.processed.amount) : row.amount), 0)),
  });
}

/** The Super Admin's testing switch OFF (window-enforcement.js) also opens the 13th month before December 1 (defense demo, 2026-11-19). */
async function thirteenthMonthTestingOpen(supabase) {
  return (await loadWindowEnforcement(supabase)).enforced === false;
}

/** PATCH { action: "process_13th_month", year, employee_ids? }: record the December payout. */
async function handleProcessThirteenthMonth(supabase, body, guard) {
  const today = manilaDateKey();
  const year = Number(body.year) || Number(today.slice(0, 4));
  if (today < `${year}-12-01` && !(await thirteenthMonthTestingOpen(supabase))) {
    return NextResponse.json({ error: `The ${year} 13th month pay is processed in December, from ${formatDateKey(`${year}-12-01`)}.`, code: "thirteenth_month_window" }, { status: 403 });
  }

  const [employees, { entries }] = await Promise.all([
    fetchEmployees(supabase, guard),
    readPayrollEntries(supabase, { labels: periodLabelsBetween(`${year}-01-01`, `${year}-12-01`), status: "paid", light: true, extras: ["basic_earned"] }),
  ]);
  const wanted = Array.isArray(body.employee_ids) && body.employee_ids.length ? new Set(body.employee_ids.map(String)) : null;
  const existing = await supabase.from("payroll_thirteenth_month").select("employee_id").eq("year", year);
  if (existing.error) return NextResponse.json({ error: PAYROLL_NOT_READY_MESSAGE, code: "payroll_not_ready" }, { status: 503 });
  const already = new Set((existing.data || []).map((row) => row.employee_id));
  const separatedThisYear = new Set(((await fetchAllIn(() => supabase.from("profiles").select("id,separated_on").order("id", { ascending: true }), "id", employees.map((e) => e.id))).data || [])
    .filter((p) => p.separated_on && String(p.separated_on).slice(0, 4) === String(year)).map((p) => p.id));
  // A final pay waiting for HR approval holds the employee's 13th month (20261120010000).
  const heldByFinalPay = new Set(((await supabase.from("payroll_final_pay_submissions").select("employee_id").eq("status", "pending")).data || []).map((row) => row.employee_id));
  const actorName = normalizeText(guard.session?.full_name, guard.session?.email);
  const nowIso = new Date().toISOString();

  const processed = [];
  const skipped = [];
  const rows = [];
  employees.filter((employee) => !wanted || wanted.has(employee.id)).forEach((employee) => {
    // The Accountant's own 13th month is computed from their payslips alone
    // (no typed value), so it is processed with everyone's and marked.
    const own = isOwnPayroll(guard, employee.id);
    if (already.has(employee.id)) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: "Already processed." });
      return;
    }
    if (heldByFinalPay.has(employee.id)) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: "Final pay waiting for HR approval: the 13th month is held for it." });
      return;
    }
    // Separated this year: paid, pro-rated, through Final Pay (never twice).
    if (separatedThisYear.has(employee.id)) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: "Separated: the pro-rated 13th month is paid in Final Pay." });
      return;
    }
    const computed = compute13thMonthFromEntries(entries.filter((entry) => entry.employee_id === employee.id), year);
    if (!(computed.amount > 0)) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: "No basic pay earned this year." });
      return;
    }
    rows.push({
      employee_id: employee.id,
      employee_name: employee.full_name,
      year,
      basic_earned: computed.total_basic_earned,
      amount: computed.amount,
      breakdown: { periods: computed.periods, ...(own ? { own_payslip: ownPayslipMark(guard) } : {}) },
      processed_by: guard.userId || null,
      processed_by_name: actorName || null,
      processed_at: nowIso,
    });
    processed.push({ employee_id: employee.id, employee_name: employee.full_name, amount: computed.amount });
  });

  if (rows.length) {
    const result = await supabase.from("payroll_thirteenth_month").insert(rows);
    if (result.error) {
      const duplicate = isDuplicateKeyError(result.error);
      return NextResponse.json({
        error: duplicate ? "Another 13th month payout for this year was recorded at the same time. Refresh and try again." : sanitizeError(result.error),
      }, { status: duplicate ? 409 : 500 });
    }
  }

  await appendAuditLog({
    actor: guard,
    module: "payroll",
    action: "thirteenth_month_process",
    entity_type: "payroll_thirteenth_month",
    entity_id: String(year),
    description: `13th month pay ${year} processed for ${processed.length} employee${Number(processed.length) === 1 ? "" : "s"}${skipped.length ? ` (${skipped.length} skipped)` : ""}.`,
    status: "success",
    source: "api",
    metadata: { year, processed, skipped },
  });

  return NextResponse.json({ success: true, year, processed, skipped });
}

/* ── Incentives and overload hours (payroll_monthly_incentives) ────────────── */

const MONTHLY_ITEM_KINDS = new Set(["incentive", "overload", "honorarium", "bonus", "adjustment", "custom"]);

/** Lock days in force, from the rate versions (semi-monthly payroll). */
async function loadLockDayFor(supabase) {
  const { configs } = await loadRateConfigs(supabase);
  return resolveLockDayFor(supabase, configs);
}

/**
 * The day each month's 2nd half reads attendance to: the payslip schedule's
 * cut-off (the day before the 2nd-half generation day, src/lib/payroll/schedule.js)
 * once 20261009010000 is applied; until then the attendance_lock_day rate.
 */
async function resolveLockDayFor(supabase, configs) {
  const schedule = await loadPayslipSchedule(supabase);
  if (schedule) return schedule.lockDayFor;
  return (monthKey) => Number(resolveRate(configs, "attendance_lock_day", {}, `${monthKey}-16`).value) || 0;
}

/**
 * Both cut-offs: lockDayFor (above) and firstCutoffFor(monthKey), the last
 * day the month's 1st cutoff deducts (the day before its generation day,
 * never past the 15th; the 15th without the payslip schedule).
 */
async function resolveCutoffs(supabase, configs) {
  const schedule = await loadPayslipSchedule(supabase);
  if (schedule) {
    return {
      lockDayFor: schedule.lockDayFor,
      firstCutoffFor: (monthKey) => schedule.forPeriod(`${monthKey}-01`).attendance_cutoff || `${monthKey}-15`,
    };
  }
  return {
    lockDayFor: (monthKey) => Number(resolveRate(configs, "attendance_lock_day", {}, `${monthKey}-16`).value) || 0,
    firstCutoffFor: (monthKey) => `${monthKey}-15`,
  };
}

function itemPayrollMonth(item, lockDayFor) {
  return payrollMonthFor(
    String(item.item_date).slice(0, 10),
    // Its HR approval date once approved (20261027020000), else when filed.
    manilaDateKey(new Date(filedAtOf(item) || Date.now())),
    lockDayFor,
  );
}

/** GET ?view=monthly_items&month=YYYY-MM: the items dated in or counted for a month. */
async function handleMonthlyItemsView(supabase, employees, url) {
  const param = normalizeText(url.searchParams.get("month"));
  const monthKey = /^\d{4}-\d{2}$/.test(param) ? param : manilaDateKey().slice(0, 7);
  const month = monthInfo(monthKey);
  const lockDayFor = await loadLockDayFor(supabase);
  const names = new Map(employees.map((employee) => [employee.id, employee]));

  const result = await fetchAllRows(() => supabase
    .from("payroll_monthly_incentives")
    .select("id,employee_id,item_date,kind,description,amount,hours,created_at,created_by_name,approval_status,decided_by_name,decided_at,decision_note,pay_type_id,non_taxable")
    .eq("archived", false)
    // Every item processing could pay this month (the same lower bound as
    // processing), not only last month's: an item filed two or more months
    // late landed here but was missing from the list (2026-11-21, finding d).
    .gte("item_date", SEMI_MONTHLY_RULES_EFFECTIVE)
    .lte("item_date", month.end_key)
    .order("item_date", { ascending: false })
    .order("id", { ascending: true }));
  if (result.error) {
    return NextResponse.json({ available: false, error: PAYROLL_NOT_READY_MESSAGE, month, items: [] });
  }

  const items = (await withPayTypeNames(supabase, result.data || []))
    .filter((item) => names.has(item.employee_id))
    .map((item) => {
      const payrollMonth = itemPayrollMonth(item, lockDayFor);
      return {
        ...item,
        item_date: String(item.item_date).slice(0, 10),
        employee_name: names.get(item.employee_id).full_name,
        employee_code: names.get(item.employee_id).employee_id,
        // HR approval (20261027020000): only an approved item is paid.
        ...approvalFields(item),
        payroll_month: payrollMonth,
        payroll_month_label: monthInfo(payrollMonth).label,
        moved_to_next_month: payrollMonth !== monthKeyOf(item.item_date),
      };
    })
    .filter((item) => item.payroll_month === monthKey || monthKeyOf(item.item_date) === monthKey);

  const lockDay = lockDayFor(monthKey);
  // The exact incentive cutoff of the month before, this month and the next
  // (the day before each 2nd-half payslip day): items filed after it are paid
  // with the next month's payroll.
  const cutoffs = Object.fromEntries([-1, 0, 1].map((delta) => {
    const key = shiftMonth(monthKey, delta);
    const cutoff = lockDateKey(key, lockDayFor(key));
    return [key, {
      cutoff_date: cutoff,
      cutoff_label: formatDateKey(cutoff),
      payslip_day: addDayKey(cutoff, 1),
      payslip_day_label: formatDateKey(addDayKey(cutoff, 1)),
      next_month_label: monthInfo(shiftMonth(key, 1)).label,
    }];
  }));
  return NextResponse.json({
    available: true,
    month,
    lock_day: lockDay,
    cutoff: cutoffs[monthKey],
    cutoffs,
    window: monthlyWindow(monthKey, lockDayFor, {
      carryOver: Number(resolveRate((await loadRateConfigs(supabase)).configs, "carry_after_lock", {}, `${monthKey}-16`).value) !== 0,
    }),
    items,
  });
}

/**
 * POST { action: "add_monthly_item", employee_id | employee_ids[], item_date, kind, description, amount | hours, reason?, non_taxable? }
 * kind: incentive | overload | honorarium | bonus | adjustment (2026-11-23). An adjustment is + or −
 * and needs a reason; non_taxable marks one that corrects a non-taxable item. Several employees at
 * once (the same honorarium): one item each, all checked first; none is filed if one is refused.
 */
async function handleAddMonthlyItem(supabase, body, guard) {
  const employees = await fetchEmployees(supabase, guard);
  const ids = Array.isArray(body.employee_ids) && body.employee_ids.length ? [...new Set(body.employee_ids.map((v) => normalizeText(v)))] : [normalizeText(body.employee_id)];
  if (ids.length > 200) return NextResponse.json({ error: "At most 200 employees at a time." }, { status: 400 });
  const chosen = ids.map((id) => employees.find((row) => row.id === id));
  if (!chosen.length || chosen.some((e) => !e)) return NextResponse.json({ error: "Employee not found." }, { status: 404 });
  for (const e of chosen) {
    const own = refuseOwnPayroll(guard, e.id);
    if (own) return own;
  }

  const kind = normalizeText(body.kind).toLowerCase();
  const itemDate = normalizeText(body.item_date);
  if (normalizeText(body.description).length > 200) return NextResponse.json({ error: "The description can be at most 200 characters." }, { status: 400 });
  if (normalizeText(body.reason).length > 300) return NextResponse.json({ error: "The reason can be at most 300 characters." }, { status: 400 });
  const description = normalizeText(body.description).slice(0, 200);
  const reason = normalizeText(body.reason).slice(0, 300) || null;
  const amount = Number(body.amount);
  const hours = Number(body.hours);
  // 2026-11-26: Adjustment is no longer offered (old adjustments stay readable and paid as filed);
  // the Accountant's own types are kind "custom" with pay_type_id (an active type).
  if (kind === "adjustment") return NextResponse.json({ error: "Adjustment is no longer offered. Use one of the pay types, or add your own in Settings > Additional pay types.", code: "adjustment_retired" }, { status: 400 });
  if (!MONTHLY_ITEM_KINDS.has(kind) || !NEW_ITEM_KINDS.includes(kind)) return NextResponse.json({ error: "Choose Incentive, Overload, Honorarium, Bonus or one of your pay types." }, { status: 400 });
  let payType = null;
  if (kind === "custom") {
    const typeId = normalizeText(body.pay_type_id);
    const found = /^[0-9a-f-]{36}$/i.test(typeId) ? await supabase.from("additional_pay_types").select("id,name,taxable,active").eq("id", typeId).maybeSingle() : { data: null };
    payType = found.data || null;
    if (!payType) return NextResponse.json({ error: "Choose the pay type." }, { status: 400 });
    if (!payType.active) return NextResponse.json({ error: `"${payType.name}" is deactivated. Reactivate it in Settings > Additional pay types, or choose another.` }, { status: 400 });
  }
  const label = kind === "custom" ? payType.name : { incentive: "Incentive", overload: "Overload", honorarium: "Honorarium", bonus: "Bonus" }[kind];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(itemDate)) return NextResponse.json({ error: "Choose the date it is for." }, { status: 400 });
  if (itemDate < SEMI_MONTHLY_RULES_EFFECTIVE) {
    return NextResponse.json({ error: `Incentives and overload are paid by the semi-monthly payroll, from ${formatDateKey(SEMI_MONTHLY_RULES_EFFECTIVE)}.` }, { status: 400 });
  }
  if (!description) return NextResponse.json({ error: "Describe what it is for." }, { status: 400 });
  if (["incentive", "honorarium", "bonus", "custom"].includes(kind) && !(Number.isFinite(amount) && amount > 0 && amount <= INCENTIVE_MAX)) {
    return NextResponse.json({ error: `Enter ${kind === "incentive" ? "an incentive" : kind === "custom" ? `the ${payType.name}` : `a ${kind}`} amount greater than 0 and at most ${pesoLimit(INCENTIVE_MAX)}.` }, { status: 400 });
  }
  if (kind === "adjustment" && !(Number.isFinite(amount) && amount !== 0 && Math.abs(amount) <= INCENTIVE_MAX)) {
    return NextResponse.json({ error: `Enter the adjustment: more than 0 to add, less than 0 to deduct (at most ${pesoLimit(INCENTIVE_MAX)} either way).` }, { status: 400 });
  }
  if (kind === "adjustment" && (!reason || reason.length < 5)) return NextResponse.json({ error: "Give the reason for the adjustment (at least 5 characters)." }, { status: 400 });
  if (kind === "overload" && !(Number.isFinite(hours) && hours > 0 && hours <= 744)) {
    return NextResponse.json({ error: "Enter overload hours greater than 0 (at most 744)." }, { status: 400 });
  }

  if (kind !== "overload" && kind !== "adjustment") {
    for (const e of chosen) {
      const notEligible = await eligibilityRefusal(supabase, e.id, "incentive", itemDate);
      if (notEligible) return NextResponse.json({ error: `${e.full_name}: ${notEligible}` }, { status: 400 });
    }
  }

  const actorName = normalizeText(guard.session?.full_name, guard.session?.email);
  const createdAt = new Date().toISOString();
  const rows = chosen.map((employee) => ({
    employee_id: employee.id,
    branch_id: employee.branch_id || null,
    item_date: itemDate,
    kind,
    description,
    amount: kind === "overload" ? null : toAmount(amount),
    hours: kind === "overload" ? toAmount(hours) : null,
    reason,
    // A custom type's tax treatment is copied when filed (a later change to the type never changes this item).
    non_taxable: kind === "custom" ? payType.taxable === false : false,
    ...(kind === "custom" ? { pay_type_id: payType.id } : {}),
    created_by: guard.userId || null,
    created_by_name: actorName || null,
    created_at: createdAt,
    // Waits for HR approval before payroll pays it (20261027020000).
    approval_status: "pending",
  }));
  const row = rows[0];
  const employee = chosen[0];
  if (rows.length > 1) {
    const many = await supabase.from("payroll_monthly_incentives").insert(rows);
    if (many.error) return NextResponse.json({ error: isInternalDbSchemaError(many.error.message) ? PAYROLL_NOT_READY_MESSAGE : sanitizeError(many.error) }, { status: 500 });
    const payrollMonth = itemPayrollMonth(row, await loadLockDayFor(supabase));
    await appendAuditLog({
      actor: guard, module: "payroll", action: "monthly_item_add", entity_type: "payroll_monthly_incentive", entity_id: chosen.map((e) => e.id).join(","),
      description: `${label} ₱${money(row.amount)} for ${rows.length} employees (${description}) filed for HR approval.`,
      status: "success", source: "api", metadata: { kind, item_date: itemDate, count: rows.length, payroll_month: payrollMonth },
    });
    await notifyHrOfAdjustment(supabase, { title: `${label} to approve: ${rows.length} employees`, body: `${actorName} filed ${label.toLowerCase()} items for ${rows.length} employees (${description}). Open them to review.` });
    return NextResponse.json({ success: true, approval_status: "pending", filed: rows.length, payroll_month: payrollMonth, payroll_month_label: monthInfo(payrollMonth).label, deferred: payrollMonth !== monthKeyOf(itemDate) });
  }
  const result = await supabase.from("payroll_monthly_incentives").insert(row);
  if (result.error) {
    return NextResponse.json({ error: isInternalDbSchemaError(result.error.message) ? PAYROLL_NOT_READY_MESSAGE : sanitizeError(result.error) }, { status: 500 });
  }

  const payrollMonth = itemPayrollMonth(row, await loadLockDayFor(supabase));
  await appendAuditLog({
    actor: guard,
    module: "payroll",
    action: "monthly_item_add",
    entity_type: "payroll_monthly_incentive",
    entity_id: employee.id,
    description: `${kind === "overload" ? `Overload ${row.hours} h` : `${label} ₱${money(row.amount)}`} for ${employee.full_name} (${description}) filed for HR approval; counts in ${monthInfo(payrollMonth).label} payroll once approved by the lock date.`,
    status: "success",
    source: "api",
    metadata: { ...row, payroll_month: payrollMonth },
  });

  await notifyHrOfAdjustment(supabase, {
    title: `${label} to approve: ${employee.full_name}`,
    // No amounts in notifications (decision 2026-11-09 #9).
    body: `${actorName} filed ${kind === "overload" ? "overload hours" : `a ${label.toLowerCase()}`} for ${employee.full_name} (${description}). Open it to review.`,
  });

  return NextResponse.json({
    success: true,
    approval_status: "pending",
    payroll_month: payrollMonth,
    payroll_month_label: monthInfo(payrollMonth).label,
    // Filed after the lock day: paid with next month's payroll (intended).
    deferred: payrollMonth !== monthKeyOf(itemDate),
  });
}

/**
 * PATCH { action: "remove_pending_items", item_ids[] } (2026-11-26, Additional Pay "Remove selected"):
 * only items still waiting for HR (never an approved, rejected or paid one); every item is checked first
 * and none is removed if one is refused. Each removal is logged (archived, never deleted).
 */
async function handleRemovePendingItems(supabase, body, guard) {
  const ids = [...new Set((Array.isArray(body.item_ids) ? body.item_ids : []).map((v) => normalizeText(v)).filter(Boolean))];
  if (!ids.length) return NextResponse.json({ error: "Select at least one item." }, { status: 400 });
  if (ids.length > 200) return NextResponse.json({ error: "At most 200 items at a time." }, { status: 400 });
  const found = await fetchAllIn(() => supabase.from("payroll_monthly_incentives").select("*").order("id", { ascending: true }), "id", ids);
  if (found.error) throw new Error(found.error.message);
  const rows = found.data || [];
  if (rows.length !== ids.length || rows.some((r) => r.archived)) return NextResponse.json({ error: "One of the selected items is no longer listed. Refresh and try again." }, { status: 404 });
  const employees = new Map((await fetchEmployees(supabase, guard)).map((e) => [e.id, e]));
  for (const item of rows) {
    if (!employees.has(item.employee_id)) return NextResponse.json({ error: "One of the selected items belongs to another branch. Nothing was removed." }, { status: 403 });
    const own = refuseOwnPayroll(guard, item.employee_id);
    if (own) return own;
    if (normalizeText(item.approval_status, "pending") !== "pending") {
      return NextResponse.json({ error: `${employees.get(item.employee_id).full_name}: "${item.description}" is already ${item.approval_status}; only items still waiting for HR can be removed. Nothing was removed.`, code: "not_pending" }, { status: 409 });
    }
  }
  const actorName = normalizeText(guard.session?.full_name, guard.session?.email);
  const now = new Date().toISOString();
  let removed = 0;
  const result = await forEachInChunk(ids, async (part) => {
    const out = await supabase.from("payroll_monthly_incentives")
      .update({ archived: true, archived_by: guard.userId || null, archived_by_name: actorName || null, archived_at: now })
      .in("id", part).eq("approval_status", "pending").eq("archived", false).select("id");
    removed += (out.data || []).length;
    return out;
  });
  if (result.error) throw new Error(result.error.message);
  for (const item of rows) {
    await appendAuditLog({
      actor: guard, module: "payroll", action: "monthly_item_archive", entity_type: "payroll_monthly_incentive", entity_id: item.id,
      description: `Removed ${item.kind} "${item.description}" for ${employees.get(item.employee_id).full_name} before HR's decision (one of ${ids.length} removed together).`,
      status: "success", source: "api", metadata: { item_id: item.id, employee_id: item.employee_id, bulk: ids.length },
    });
  }
  return NextResponse.json({ success: true, removed });
}

/** PATCH { action: "archive_monthly_item", item_id }: never once a Final payslip paid it. */
async function handleArchiveMonthlyItem(supabase, body, guard) {
  const itemId = normalizeText(body.item_id);
  if (!itemId) return NextResponse.json({ error: "item_id is required." }, { status: 400 });
  const found = await supabase.from("payroll_monthly_incentives").select("*").eq("id", itemId).maybeSingle();
  if (found.error) throw new Error(found.error.message);
  const item = found.data;
  if (!item || item.archived) return NextResponse.json({ error: "Item not found." }, { status: 404 });

  const employees = await fetchEmployees(supabase, guard);
  const employee = employees.find((row) => row.id === item.employee_id);
  if (!employee) return NextResponse.json({ error: "That item belongs to another branch." }, { status: 403 });
  const own = refuseOwnPayroll(guard, employee.id);
  if (own) return own;

  const payrollMonth = itemPayrollMonth(item, await loadLockDayFor(supabase));
  const secondHalf = monthInfo(payrollMonth).second_half_label;
  const paid = await supabase
    .from("payroll_entries")
    .select("id,status")
    .eq("employee_id", item.employee_id)
    .eq("pay_period", secondHalf)
    .maybeSingle();
  if (paid.data?.status === "paid") {
    return NextResponse.json({ error: `Already paid on the Final ${secondHalf} payslip; it can no longer be removed.`, code: "payslip_locked" }, { status: 409 });
  }

  const actorName = normalizeText(guard.session?.full_name, guard.session?.email);
  const result = await supabase
    .from("payroll_monthly_incentives")
    .update({ archived: true, archived_by: guard.userId || null, archived_by_name: actorName || null, archived_at: new Date().toISOString() })
    .eq("id", itemId);
  if (result.error) throw new Error(result.error.message);

  await appendAuditLog({
    actor: guard,
    module: "payroll",
    action: "monthly_item_archive",
    entity_type: "payroll_monthly_incentive",
    entity_id: itemId,
    description: `Removed ${item.kind} "${item.description}" for ${employee.full_name} from ${monthInfo(payrollMonth).label} payroll.`,
    status: "success",
    source: "api",
    metadata: { item_id: itemId, employee_id: item.employee_id, payroll_month: payrollMonth },
  });

  return NextResponse.json({ success: true });
}

/* ── The school's payroll sheet (src/lib/payroll/school-sheet.js) ─────────── */

const SHEET_CONFIG_KEYS = ["sheet_school_name", "sheet_approver_name", "sheet_approver_title"];

/** "Benitez, Jane Marinel D." from the name parts, or the full name. */
function sheetName(profile, fallback) {
  const last = normalizeText(profile?.last_name);
  const first = normalizeText(profile?.first_name);
  if (!last || !first) return normalizeText(fallback);
  const middle = normalizeText(profile?.middle_name);
  return `${last}, ${first}${middle ? ` ${middle.charAt(0)}.` : ""}`;
}

/**
 * GET ?view=payroll_sheet&period=<label>[&branch_id=<uuid>]: the period's
 * payslips laid out like the school's payroll sheet, one table per branch,
 * with totals, and the header / approval block from System Configuration.
 * Drafts are included and marked, so the sheet can be checked before the
 * payslips are Final.
 */
async function handlePayrollSheetView(supabase, employees, entries, url) {
  const label = normalizeText(url.searchParams.get("period"));
  const period = periodFromLabel(label) || findPeriodRangeByLabel(label);
  if (!period) return NextResponse.json({ error: "Choose a pay period." }, { status: 400 });
  const branchFilter = normalizeText(url.searchParams.get("branch_id"));

  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  const periodEntries = entries.filter((entry) => entry.pay_period === period.label && byId.has(entry.employee_id));
  const ids = periodEntries.map((entry) => entry.employee_id);

  const [branchResult, profileResult, configResult] = await Promise.all([
    supabase.from("branches").select("id,name"),
    ids.length
      ? fetchAllIn(() => supabase.from("profiles").select("id,first_name,middle_name,last_name").order("id", { ascending: true }), "id", ids)
      : { data: [], error: null },
    supabase.from("system_config").select("key,value").eq("section", "payroll").in("key", SHEET_CONFIG_KEYS),
  ]);
  const branchNames = new Map((branchResult.data || []).map((row) => [row.id, row.name]));
  const profiles = new Map((profileResult.data || []).map((row) => [row.id, row]));
  const config = Object.fromEntries((configResult.data || []).map((row) => [row.key, row.value]));

  const groups = new Map();
  periodEntries.forEach((entry) => {
    const employee = byId.get(entry.employee_id);
    const branchId = employee.branch_id || "";
    if (branchFilter && branchFilter !== "all" && branchFilter !== branchId) return;
    if (!groups.has(branchId)) {
      groups.set(branchId, { branch_id: branchId || null, branch_name: branchNames.get(branchId) || "Unassigned", rows: [] });
    }
    groups.get(branchId).rows.push({
      entry_id: entry.id,
      employee_id: entry.employee_id,
      employee_code: entry.employee_code,
      name: sheetName(profiles.get(entry.employee_id), entry.employee_name).toUpperCase(),
      status: entry.status === "draft" ? "draft" : "final",
      payslip_no: entry.payslip_no || null,
      ...sheetRowFromEntry(entry),
    });
  });

  const branches = [...groups.values()]
    .map((group) => {
      const rows = group.rows.sort((a, b) => a.name.localeCompare(b.name));
      return { ...group, rows, totals: sheetTotals(rows) };
    })
    .sort((a, b) => a.branch_name.localeCompare(b.branch_name));
  const allRows = branches.flatMap((group) => group.rows);

  // A 16-end payslip deducts the attendance read up to the lock day (the 15th
  // for the school), not the 16-end days themselves; the sheet says which.
  const attendanceWindow = periodEntries.map((entry) => entry.payroll?.monthly?.window).find((w) => w?.start_key) || null;

  return NextResponse.json({
    period: { label: period.label, start_key: period.start_key, end_key: period.end_key },
    attendance_window: attendanceWindow,
    header: {
      school_name: config.sheet_school_name || "",
      approver_name: config.sheet_approver_name || "",
      approver_title: config.sheet_approver_title || "",
    },
    branches,
    grand_totals: sheetTotals(allRows),
    draft_count: allRows.filter((row) => row.status === "draft").length,
    missing: employees
      .filter((employee) => !periodEntries.some((entry) => entry.employee_id === employee.id))
      .filter((employee) => !branchFilter || branchFilter === "all" || (employee.branch_id || "") === branchFilter)
      .map((employee) => ({ employee_id: employee.id, employee_name: employee.full_name })),
    branch_options: [...branchNames.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
  });
}

/* ── Holiday Work report ─────────────────────────────────────────────────── */

/**
 * GET ?view=holiday_work&period=<label | all>: every holiday worked, one row
 * per employee and day, with the hours and premium each payslip paid
 * (src/lib/payroll/holiday-lines.js). Drafts are included and marked, like
 * the payroll sheet, so the report can be checked before payslips are Final.
 */
function handleHolidayWorkView(employees, entries, url) {
  const label = normalizeText(url.searchParams.get("period"), "all");
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  const rows = entries
    .filter((entry) => byId.has(entry.employee_id) && (label === "all" || entry.pay_period === label))
    .flatMap((entry) => holidayPayLines(entry.payroll).map((line) => ({
      employee_id: entry.employee_id,
      employee_name: entry.employee_name,
      employee_code: entry.employee_code,
      pay_period: entry.pay_period,
      payslip_no: entry.payslip_no || null,
      status: entry.status === "draft" ? "draft" : "final",
      date: line.date,
      holiday: line.name,
      type: line.type,
      hours: line.hours,
      amount: line.amount,
    })))
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || a.employee_name.localeCompare(b.employee_name));

  return NextResponse.json({
    period: label,
    rows,
    totals: {
      employees: new Set(rows.map((row) => row.employee_id)).size,
      days: rows.length,
      hours: Math.round(rows.reduce((sum, row) => sum + (Number(row.hours) || 0), 0) * 100) / 100,
      amount: toAmount(rows.reduce((sum, row) => sum + row.amount, 0)),
    },
  });
}

/* ── Cash advances (src/lib/payroll/cash-advance.js) ─────────────────────── */

const CASH_ADVANCE_NOT_READY = "Cash advances are not set up yet: apply supabase/migrations/20261006010000_school_payroll_sheet.sql first.";

/** GET ?view=cash_advances: every advance of the caller's employees, with its balance and repayments. */
async function handleCashAdvancesView(supabase, employees, entries) {
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  const result = await fetchAllRows(() => supabase
    .from("payroll_cash_advances")
    .select("*")
    .order("date_granted", { ascending: false })
    .order("id", { ascending: true }));
  if (result.error) return NextResponse.json({ available: false, error: CASH_ADVANCE_NOT_READY, advances: [] });

  const repaid = repaidByAdvance(entries);
  const paymentsFor = (advanceId) => entries
    .filter((entry) => entry.status === "paid")
    .flatMap((entry) => (entry.payroll?.cash_advances || [])
      .filter((line) => String(line.advance_id) === String(advanceId))
      .map((line) => ({ pay_period: entry.pay_period, payslip_no: entry.payslip_no || null, amount: toAmount(line.amount) })));

  const advances = (result.data || [])
    .filter((row) => byId.has(row.employee_id))
    .map((row) => {
      const balance = advanceBalance(row, repaid);
      return {
        ...row,
        principal: toAmount(row.principal),
        installment_amount: toAmount(row.installment_amount),
        employee_name: byId.get(row.employee_id).full_name,
        employee_code: byId.get(row.employee_id).employee_id,
        repaid: toAmount(repaid.get(String(row.id)) || 0),
        balance,
        fully_paid: balance <= 0,
        payments: paymentsFor(row.id),
      };
    });

  const open = advances.filter((row) => row.status !== "cancelled" && !row.fully_paid);
  return NextResponse.json({
    available: true,
    advances,
    summary: {
      open_count: open.length,
      outstanding: toAmount(open.reduce((sum, row) => sum + row.balance, 0)),
      repaid: toAmount(advances.reduce((sum, row) => sum + row.repaid, 0)),
    },
  });
}

/**
 * POST { action: "add_cash_advance", employee_id, principal, installment_amount,
 *        deduct_on, date_granted, start_date, description }
 */
async function handleAddCashAdvance(supabase, body, guard) {
  const employees = await fetchEmployees(supabase, guard);
  const employee = employees.find((row) => row.id === normalizeText(body.employee_id));
  if (!employee) return NextResponse.json({ error: "Employee not found." }, { status: 404 });
  const own = refuseOwnPayroll(guard, employee.id);
  if (own) return own;

  const input = {
    principal: body.principal,
    installment_amount: body.installment_amount,
    deduct_on: normalizeText(body.deduct_on, "both").toLowerCase(),
    date_granted: normalizeText(body.date_granted),
    start_date: normalizeText(body.start_date),
  };
  if (normalizeText(body.description).length > 200) return NextResponse.json({ error: "The note can be at most 200 characters." }, { status: 400 });
  const invalid = validateCashAdvanceInput(input);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  // A period already Final for this employee cannot take a new deduction.
  const startPeriod = getPayPeriodRange(new Date(`${input.start_date}T00:00:00`));
  const finalExists = await supabase
    .from("payroll_entries")
    .select("id")
    .eq("employee_id", employee.id)
    .eq("pay_period", startPeriod.label)
    .eq("status", "paid")
    .maybeSingle();
  if (finalExists.data) {
    return NextResponse.json({ error: `${employee.full_name}'s ${startPeriod.label} payslip is already Final. Start the deduction on a later pay period.` }, { status: 409 });
  }

  const actorName = normalizeText(guard.session?.full_name, guard.session?.email);
  const row = {
    employee_id: employee.id,
    branch_id: employee.branch_id || null,
    date_granted: input.date_granted,
    principal: toAmount(input.principal),
    installment_amount: toAmount(input.installment_amount),
    deduct_on: input.deduct_on,
    start_date: input.start_date,
    status: "active",
    description: normalizeText(body.description).slice(0, 200) || null,
    created_by: guard.userId || null,
    created_by_name: actorName || null,
    created_at: new Date().toISOString(),
  };
  const result = await supabase.from("payroll_cash_advances").insert(row).select("id").maybeSingle();
  if (result.error) {
    return NextResponse.json({ error: isInternalDbSchemaError(result.error.message) ? CASH_ADVANCE_NOT_READY : sanitizeError(result.error) }, { status: 500 });
  }

  await appendAuditLog({
    actor: guard,
    module: "payroll",
    action: "cash_advance_add",
    entity_type: "payroll_cash_advance",
    entity_id: result.data?.id || employee.id,
    description: `Cash advance ₱${money(row.principal)} for ${employee.full_name}, ₱${money(row.installment_amount)} per payslip from ${startPeriod.label}.`,
    status: "success",
    source: "api",
    metadata: row,
  });

  return NextResponse.json({ success: true, id: result.data?.id || null, start_period: startPeriod.label });
}

/** PATCH { action: "set_cash_advance_status", advance_id, status: active | on_hold | cancelled, reason } */
async function handleSetCashAdvanceStatus(supabase, body, guard) {
  const advanceId = normalizeText(body.advance_id);
  const status = normalizeText(body.status).toLowerCase();
  if (normalizeText(body.reason).length > 300) return NextResponse.json({ error: "The reason can be at most 300 characters." }, { status: 400 });
  const reason = normalizeText(body.reason).slice(0, 300);
  if (!advanceId) return NextResponse.json({ error: "advance_id is required." }, { status: 400 });
  if (!CASH_ADVANCE_STATUSES.includes(status)) return NextResponse.json({ error: "Status must be active, on_hold or cancelled." }, { status: 400 });
  if (status === "cancelled" && reason.length < 5) return NextResponse.json({ error: "Give a reason for cancelling the advance." }, { status: 400 });

  const found = await supabase.from("payroll_cash_advances").select("*").eq("id", advanceId).maybeSingle();
  if (found.error) return NextResponse.json({ error: CASH_ADVANCE_NOT_READY }, { status: 503 });
  const advance = found.data;
  if (!advance) return NextResponse.json({ error: "Cash advance not found." }, { status: 404 });
  if (advance.status === "cancelled") return NextResponse.json({ error: "A cancelled advance cannot be changed." }, { status: 409 });

  const employees = await fetchEmployees(supabase, guard);
  const employee = employees.find((row) => row.id === advance.employee_id);
  if (!employee) return NextResponse.json({ error: "That cash advance belongs to another branch." }, { status: 403 });
  const own = refuseOwnPayroll(guard, employee.id);
  if (own) return own;

  const actorName = normalizeText(guard.session?.full_name, guard.session?.email);
  const result = await supabase
    .from("payroll_cash_advances")
    .update({
      status,
      status_reason: reason || null,
      status_changed_by: guard.userId || null,
      status_changed_by_name: actorName || null,
      status_changed_at: new Date().toISOString(),
    })
    .eq("id", advanceId);
  if (result.error) throw new Error(result.error.message);

  const words = { active: "resumed", on_hold: "put on hold", cancelled: "cancelled" };
  await appendAuditLog({
    actor: guard,
    module: "payroll",
    action: "cash_advance_status",
    entity_type: "payroll_cash_advance",
    entity_id: advanceId,
    description: `Cash advance ₱${money(advance.principal)} for ${employee.full_name} ${words[status]}${reason ? `: ${reason}` : ""}.`,
    status: "success",
    source: "api",
    metadata: { advance_id: advanceId, from: advance.status, to: status, reason: reason || null },
  });

  return NextResponse.json({ success: true });
}

export async function GET(request) {
  try {
    const guard = await requirePermission(request, "process_payroll", "read");
    if (guard.denied) return guard.denied;

    const url = new URL(request.url);
    const requestedEntryId = normalizeText(url.searchParams.get("entry_id"));
    const selectedPeriod = normalizeText(url.searchParams.get("period"));

    const supabase = getAdminClient();
    const employees = await fetchEmployees(supabase, guard);
    // Only what this request shows, never every payslip ever made (scale
    // test 2026-10-22: five years of payslips ran the server out of memory).
    // Branch-scoped callers read their own employees' entries only.
    const scopeIds = guard.branchExempt ? null : employees.map((e) => e.id);
    const scoped = (options) => readPayrollEntries(supabase, { employeeIds: scopeIds, ...options });
    const historyParam = normalizeText(url.searchParams.get("history"), "recent");

    // ?view=thirteenth_month&year=… and ?view=monthly_items&month=YYYY-MM
    const view = normalizeText(url.searchParams.get("view")).toLowerCase();
    if (view === "thirteenth_month") {
      const year = Number(url.searchParams.get("year")) || Number(manilaDateKey().slice(0, 4));
      const { entries } = await scoped({ labels: periodLabelsBetween(`${year}-01-01`, `${year}-12-01`), status: "paid", light: true, extras: ["basic_earned"] });
      return await handleThirteenthMonthView(supabase, employees, entries, url, guard);
    }
    if (view === "monthly_items") return await handleMonthlyItemsView(supabase, employees, url);
    if (view === "payroll_sheet") {
      const sheetPeriod = normalizeText(url.searchParams.get("period"));
      const { entries } = await scoped({ labels: sheetPeriod ? [sheetPeriod] : [] });
      // A report: demo people are left out (is_demo, 2026-11-08).
      const demo = await loadDemoIds(supabase);
      return await handlePayrollSheetView(supabase, employees.filter(notDemo(demo, (e) => e.id)), entries.filter(notDemo(demo)), url);
    }
    if (view === "cash_advances") {
      // Repayments are on the payslips of people who had an advance, and
      // only those payslips that carry repayment lines (reading every paid
      // payslip of the branch took 27 s with five years of history).
      const borrowers = await fetchAllRows(() => supabase.from("payroll_cash_advances").select("employee_id,id").order("id", { ascending: true }));
      const inScope = new Set(employees.map((e) => e.id));
      const ids = [...new Set((borrowers.data || []).map((row) => row.employee_id))].filter((id) => inScope.has(id));
      const { entries } = ids.length
        ? await readPayrollEntries(supabase, { employeeIds: ids, status: "paid", light: true, extras: ["cash_advances"], withJson: "cash_advances" })
        : { entries: [] };
      return await handleCashAdvancesView(supabase, employees, entries.filter((entry) => Array.isArray(entry.payroll?.cash_advances)));
    }
    if (view === "holiday_work") {
      const holidayPeriod = normalizeText(url.searchParams.get("period"), "all");
      const { entries } = await scoped({ labels: holidayPeriod === "all" ? historyLabels(historyParam) : [holidayPeriod], light: true, extras: ["incentive_lines"] });
      // A report: demo people are left out (is_demo, 2026-11-08).
      const demo = await loadDemoIds(supabase);
      return handleHolidayWorkView(employees.filter(notDemo(demo, (e) => e.id)), entries.filter(notDemo(demo)), url);
    }

    // ?format=pdf&entry_id=… : the payslip as a PDF download.
    if (normalizeText(url.searchParams.get("format")).toLowerCase() === "pdf" && view !== "records") {
      const visible = new Set(employees.map((e) => e.id));
      const entry = requestedEntryId ? (await readPayrollEntries(supabase, { ids: [requestedEntryId] })).entries[0] : null;
      if (!entry || (!guard.branchExempt && !visible.has(entry.employee_id))) {
        return NextResponse.json({ error: "Payslip not found." }, { status: 404 });
      }
      // The run's status only tells Pending HR approval from Returned by HR on the PDF.
      const runStatus = entry.run_id && !entry.approved_at
        ? (await supabase.from("payroll_runs").select("status").eq("id", entry.run_id).maybeSingle()).data?.status || null
        : null;
      const details = buildPayslipDetails(await withBranchName(supabase, entry), { taxRows: await loadTaxBracketRows(supabase), runStatus });
      details.ytd = await loadPayslipYtd(supabase, entry, details);
      await withLeaveBalance(supabase, details, entry.employee_id);   // for information only (payslip-leave.js)
      const pdf = await buildPayslipPdf(details, { seal: payslipSeal(), orgName: await loadOrgName() });
      const fileName = payslipFileName(entry, details.status === "draft");
      return new NextResponse(pdf, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${fileName}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    // Branch-scoped callers only ever see entries for employees in their own
    // branch — payroll_entries carries no branch_id of its own, but every
    // entry's employee_id ties back to an employee already filtered above.
    const visibleEmployeeIds = new Set(employees.map((e) => e.id));
    // The period on screen (or today's), every draft and the payslip asked
    // for in full; the history window (?history=recent|YYYY) in light rows.
    // Attendance and leave figures must reflect the period actually being
    // viewed/prepared, not always "today" — otherwise preparing the next
    // cutoff ahead of time (see getPeriodOptions()) shows the wrong half's
    // numbers.
    const activePeriod = periodFromLabel(selectedPeriod)
      || findPeriodRangeByLabel(selectedPeriod)
      || getPayPeriodRange(manilaToday());
    const activeLabel = activePeriod.label;
    // The period's pay context does not need the entries: it is read at the
    // same time as them (one after the other took ~6 s at 300 employees).
    const contextPromise = (async () => {
      // When payslips for this period may be generated, and attendance counted
      // up to today while it is still open.
      const window = await periodWindow(supabase, activePeriod);
      // Attendance lines, leave and the rate versions in force on the period's
      // first day, per employee (loadPeriodPayContext above).
      const context = await loadPeriodPayContext(supabase, employees, activePeriod, {
        through: window.attendance_through,
        actor: { userId: guard.userId, name: normalizeText(guard.session?.full_name, guard.session?.email) },
      });
      return { genWindow: window, payContext: context };
    })();
    contextPromise.catch(() => {});
    const windowLabels = historyLabels(historyParam);
    const [periodRows, draftRows, historyRows, requestedRows, years] = await Promise.all([
      scoped({ labels: [activeLabel] }),
      scoped({ status: "draft" }),
      scoped({ labels: windowLabels, light: true }),
      requestedEntryId ? readPayrollEntries(supabase, { ids: [requestedEntryId] }) : { entries: [] },
      historyYears(supabase, guard),
    ]);
    const byEntryId = new Map();
    [historyRows, periodRows, draftRows, requestedRows].forEach(({ entries }) => entries.forEach((entry) => byEntryId.set(entry.id, entry)));
    const branchEntries = [...byEntryId.values()]
      .filter((entry) => guard.branchExempt || visibleEmployeeIds.has(entry.employee_id));

    const sortedEntries = branchEntries
      .map((entry) => ({
        ...entry,
        status: resolveEntryStatus(entry),
      }))
      .sort((a, b) => {
        const dateA = new Date(a.updated_at || a.created_at || 0).getTime();
        const dateB = new Date(b.updated_at || b.created_at || 0).getTime();
        return dateB - dateA;
      });

    // The chosen period's (or, with none chosen, the current period's) entries.
    const filteredByPeriod = sortedEntries.filter((entry) => entry.pay_period === (selectedPeriod || activeLabel));

    // Final payslips whose attendance was corrected after they were
    // finalized: they no longer match the records until a Super Admin
    // overrides them (src/lib/payroll/final-payslips.js).
    const finalEntries = filteredByPeriod.filter((entry) => entry.status !== "draft");
    const changedAfterFinal = await attendanceChangesAfterFinal(supabase, finalEntries);
    const payrollRecords = finalEntries.map((entry) => ({
      ...mapEntryToRecord(entry),
      attendance_changed: changedAfterFinal.get(entry.id) || null,
    }));
    // Every processed entry of every period, whatever ?period= asks for:
    // Payroll Records, Monitoring, Reports and the Pay Record picker list
    // the whole history. Without it, the first load (no period) listed all
    // periods but every later load (e.g. opening a payslip) narrowed
    // `records` to the current period, and the history appeared to vanish.
    const historyEntries = sortedEntries.filter((entry) => entry.status !== "draft" && windowLabels.includes(entry.pay_period));
    // Each record's HR approval state (its branch run for its period): a
    // processed payslip is not paid until HR approves the run.
    const runStatusByKey = await loadRunStatuses(supabase, historyEntries);
    const withRunStatus = (record) => ({
      ...record,
      run_status: recordRunStatus(runStatusByKey, record),
    });
    // A Paid 2nd half computed with an old 1st half, not corrected yet: an inline warning (2026-11-16).
    const baseHistory = historyEntries.map(mapEntryToRecord).map(compactHistoryRecord).map(withRunStatus);
    const due = await correctionsDue(supabase, baseHistory);
    const withCorrection = (record) => (due.has(String(record.id)) ? { ...record, needs_correction: due.get(String(record.id)) } : record);
    const historyRecords = baseHistory.map(withCorrection);

    // Payroll Records as Excel / PDF (2026-11-19): exactly the table -- the Final records and the drafts it
    // lists (demo people too, as on the screen), its search and sort, its status words, with totals.
    if (view === "records" && wantsFile(url)) {
      const listed = [...historyRecords, ...sortedEntries.filter((entry) => entry.status === "draft").map(mapEntryToRecord)];
      const { rows: shown, filters, q } = tableQuery(url, listed, { fields: recordSearchFields, sorts: RECORD_SORTS });
      const branchIds = [...new Set(shown.map((r) => r.branch_id).filter(Boolean))];
      const branchNames = branchIds.length ? ((await supabase.from("branches").select("name").in("id", branchIds)).data || []).map((b) => b.name).sort() : [];
      const period = historyParam === "recent" ? "Last 12 months" : historyParam === "all" ? "All periods" : historyParam;
      return await reportResponse({
        format: wantsFile(url), fileName: `payroll-records-${historyParam}-${manilaToday()}`, title: "Payroll records",
        branch: branchNames.length ? branchNames.join(", ") : guard.branchExempt ? "All branches" : "Own branch",
        period, totals: shown.length > 0,
        filters: [["History", period], ...filters],
        empty: `No payroll records match: History = ${period}${q ? `, Search = "${q}"` : ""}.`,
        columns: [{ header: "Employee" }, { header: "Period" }, { header: "Gross pay", kind: "money" }, { header: "Deductions", kind: "deduction" },
          { header: "Net pay", kind: "money" }, { header: "Status" }],
        rows: shown.map((r) => [r.employee_name || "", r.pay_period || "", Number(r.gross_pay) || 0, Number(r.total_deductions) || 0,
          Number(r.net_pay) || 0, recordStatusLabel(r)]),
      });
    }

    const payslipSource = requestedEntryId
      ? sortedEntries.find((entry) => entry.id === requestedEntryId)
      : (payrollRecords[0]
          ? sortedEntries.find((entry) => entry.id === payrollRecords[0].id)
          : null);

    const { genWindow, payContext } = await contextPromise;
    const leaveSummary = payContext.leaveSummary;
    const attendanceRows = payContext.attendanceRows.map((row) => ({
      ...row,
      payslip: payslipStateFor(sortedEntries, row.employee_id, activePeriod.label, runStatusByKey),
    }));
    const generatedDrafts = sortedEntries.filter((entry) => entry.status === "draft"
      && entry.payroll?.generation
      && (!selectedPeriod || entry.pay_period === selectedPeriod));
    // Each branch's payroll run for the period (Payroll Approval): the page
    // locks a Pending / Approved branch and offers Reprocess on a Draft or
    // Rejected one.
    const runRows = await loadRunsFor(supabase, employees.map((e) => e.branch_id), activePeriod.label);
    const payrollRuns = Object.fromEntries([...runRows.entries()].map(([branchId, row]) => [branchId, shapeRun(row)]));
    // Demo people's payslips stay on the working screens but are marked, so
    // the Reports page leaves them out (is_demo, 2026-11-08).
    const demoIds = await loadDemoIds(supabase);
    const markDemo = (record) => (demoIds.has(String(record?.employee_id ?? "")) ? { ...record, is_demo: true } : record);
    // The branch's active list for the period, the same definition as the
    // run card (src/lib/payroll/run-roster.js), so the batch counts agree.
    const staff = await loadPayrollStaff(supabase, guard);
    const activeList = Object.fromEntries([...new Set(employees.map((e) => String(e.branch_id || "")))].map((branchId) => [
      branchId, expectedInRun(staff, branchId, activePeriod).map((p) => p.id),
    ]));
    // 2nd halves whose 1st half changed after they were computed (Needs recompute).
    const firstLabel = firstHalfLabelOf(activePeriod.label);
    const recompute = {};
    if (firstLabel) {
      const firsts = await readPayrollEntries(supabase, { employeeIds: employees.map((e) => e.id), labels: [firstLabel] });
      const firstOf = new Map(firsts.entries.map((e) => [e.employee_id, e]));
      const taxRows = await loadFlagTaxRows(supabase);
      const current = sortedEntries.filter((e) => e.pay_period === activePeriod.label);
      const recs = await recommendationsFor(supabase, current.filter((e) => e.status !== "draft"));
      current.forEach((entry) => {
        const change = firstHalfChange(entry, firstOf.get(entry.employee_id) || null, { taxRows });
        const reason = change?.reason || (entry.status !== "draft" ? ruleIncentiveRecompute(entry, recs) : null);
        if (reason) recompute[entry.employee_id] = reason;
      });
    }

    return NextResponse.json({
      generated_at: new Date().toISOString(),
      employees,
      period_options: getPeriodOptions(sortedEntries, activeLabel),
      // The history shown (Payroll Records, Monitoring, Reports): the last 12
      // months, or one year; history_years lists the years there are.
      history: historyParam,
      history_years: years,
      // Compact like the history: the full payroll object stays on the server
      // (the Pay Record view is built there); drafts are sent whole below.
      records: payrollRecords.map(compactHistoryRecord).map(withRunStatus).map(withCorrection).map(markDemo),
      panels: buildPayrollPanels(payrollRecords),
      history_records: historyRecords.map(markDemo),
      history_panels: buildPayrollPanels(historyRecords),
      attendance_rows: attendanceRows,
      leave_summary: leaveSummary,
      active_period: { label: activePeriod.label, start_key: activePeriod.start_key, end_key: activePeriod.end_key },
      // false until the attendance / rate migrations are applied; processing
      // is refused meanwhile.
      payroll_ready: payContext.engineReady && payContext.ratesReady,
      payroll_not_ready_message: payContext.engineReady && payContext.ratesReady ? null : PAYROLL_NOT_READY_MESSAGE,
      draft_entries: sortedEntries.filter((entry) => entry.status === "draft").map(mapEntryToRecord).map(markDemo),
      // The period's payslips (and the one opened): Payroll Records opens any
      // other. All of them made a dropdown of thousands at scale.
      payslip_options: buildPayslipOptions(
        historyRecords.filter((record) => record.pay_period === (selectedPeriod || activeLabel) || record.id === requestedEntryId),
        generatedDrafts,
      ),
      payslip: await withLeaveBalance(supabase, buildPayslipDetails(await withBranchName(supabase, payslipSource), { taxRows: payslipSource ? await loadTaxBracketRows(supabase) : [] }), payslipSource?.employee_id),
      generation_window: genWindow,
      // Super Admin only: change a Final payslip, with a reason.
      can_override: guard.scope === SCOPE_ALL,
      // branch id -> its run for the period (no key: not submitted yet, Draft).
      payroll_runs: payrollRuns,
      // branch id -> the employee ids on its active list for the period.
      active_list: activeList,
      // employee id -> why the period's 2nd half needs recompute.
      needs_recompute: recompute,
      // The Accountant's own row when another Accountant of the branch processes it (POST refuses it).
      self_processing_blocked: guard.scope !== SCOPE_ALL && guard.userId && (await activeAccountantIds(supabase, guard.branchId)).length > 1 ? [String(guard.userId)] : [],
      payroll_runs_locked: Object.values(payrollRuns).some((r) => isLockedRun(r)),
      // From Oct 1, 2026: legal contribution tables and BIR withholding tax
      // (src/lib/payroll/statutory.js); the table lets the form preview the
      // tax exactly as the server computes it.
      legal_rules: usesLegalRules(activePeriod.start_key),
      // Semi-monthly payroll: the 2nd half uses the MONTHLY table (Super Admin
      // -> Withholding Tax Table); the 1st half deducts no tax.
      tax_table: payContext.semi
        ? payContext.semi.tax_table
        : SEMI_MONTHLY_TAX_TABLE,
      semi_monthly: payContext.semi
        ? {
          half: payContext.semi.half,
          month_label: payContext.semi.month_label,
          first_half_label: payContext.semi.first_half_label,
          second_half_label: payContext.semi.second_half_label,
          window: payContext.semi.window,
          lock_day: payContext.semi.lock_day,
          // Per-cutoff attendance: the days this half deducts.
          per_cutoff: payContext.semi.per_cutoff,
          attendance_window: payContext.semi.cutoff_window,
        }
        : null,
      // The period's Early Bird winner; another branch's winner is not named
      // to a branch-scoped caller.
      early_bird: describeEarlyBird(payContext.earlyBird, employees, guard),
      // The school's payroll sheet: each half paid on its own attendance.
      per_half: payContext.school
        ? { half: payContext.school.half, working_days: payContext.school.working_days }
        : null,
    });
  } catch (error) {
    return NextResponse.json({ error: sanitizeError(error) }, { status: 500 });
  }
}

/** The Early Bird panel of the payroll page (GET). */
function describeEarlyBird(earlyBird, visibleEmployees, guard) {
  if (!earlyBird) return null;
  const winner = earlyBird.winner;
  const visible = winner?.employee_id && (guard.branchExempt || visibleEmployees.some((e) => e.id === winner.employee_id));
  return {
    enabled: Boolean(earlyBird.enabled),
    available: Boolean(earlyBird.available),
    error: earlyBird.error || null,
    window: earlyBird.window || winner?.window || null,
    threshold_minutes: earlyBird.settings?.threshold_minutes ?? winner?.threshold_minutes ?? null,
    amount: earlyBird.settings?.incentive_amount ?? null,
    winner: winner
      ? {
        employee_id: visible ? winner.employee_id : null,
        employee_name: winner.employee_id ? (visible ? winner.employee_name : "An employee of another branch") : null,
        other_branch: Boolean(winner.employee_id && !visible),
        early_count: winner.early_count,
        average_offset_minutes: visible ? winner.average_offset_minutes : null,
        amount: winner.amount,
        finalized: winner.finalized,
        tie_broken_by: winner.tie_broken_by,
        computed_at: winner.computed_at,
      }
      : null,
  };
}

// Processes every employee in one request — used by the "Process Payroll for
// All" batch table. Builds every employee's payroll with the same
// buildEmployeePayroll() the single-entry path uses, then commits them all in
// one call to commitPayrollEntries().
async function handleBatchSubmit(supabase, body, guard) {
  const payPeriod = normalizeText(body.pay_period, formatPeriodLabel(manilaToday()));
  const requestedEntries = Array.isArray(body.entries) ? body.entries : [];

  if (!requestedEntries.length) {
    return NextResponse.json({ error: "At least one employee entry is required." }, { status: 400 });
  }

  // Independent reads — neither takes the other's output — so they go out
  // together, the same way GET() already issues this pair.
  const [employees, entriesResult] = await Promise.all([
    fetchEmployees(supabase, guard),
    // This period's entries only: the batch looks up each employee's
    // existing entry for it.
    readPayrollEntries(supabase, { labels: [payPeriod] }),
  ]);
  const entries = entriesResult.entries;
  const nowIso = new Date().toISOString();

  // Attendance, leave and rates for the period, computed here -- never taken
  // from the browser. Attendance figures cannot be edited in the batch table.
  const period = periodFromLabel(payPeriod) || findPeriodRangeByLabel(payPeriod) || getPayPeriodRange(manilaToday());
  const batchWindow = await periodWindow(supabase, period);
  const refused = refuseOutsideFinalWindow(batchWindow);
  if (refused) return refused;
  const actor = { userId: guard.userId, name: normalizeText(guard.session?.full_name, guard.session?.email) };
  const payContext = await loadPeriodPayContext(supabase, employees, period, { actor });
  if (!payContext.engineReady || !payContext.ratesReady) {
    return NextResponse.json({ error: PAYROLL_NOT_READY_MESSAGE, code: "payroll_not_ready" }, { status: 503 });
  }

  const processed = [];
  const skipped = [];
  const candidates = [];
  // Branch runs waiting for HR or approved take no new payslips.
  const runs = await loadRunsFor(supabase, employees.map((e) => e.branch_id), period.label);
  // Printed on each payslip, as Generate does (generation.branch_name /
  // position_title): batch payslips showed Branch "—" without it.
  const branchNames = new Map(((await supabase.from("branches").select("id,name")).data || []).map((b) => [b.id, b.name]));

  // Salary history read once for the ₱0-salary check below.
  const batchSalaryHistory = await loadSalaryChanges(supabase, requestedEntries.map((item) => normalizeText(item.employee_id)).filter(Boolean));
  // Pure in-memory work — no DB calls here, so this loop costs nothing extra
  // regardless of how many employees are in the batch.
  for (const item of requestedEntries) {
    const employeeId = normalizeText(item.employee_id);
    const employee = employees.find((row) => row.id === employeeId);

    if (!employee) {
      skipped.push({ employee_id: employeeId, reason: "Employee not found." });
      continue;
    }

    // A payslip already in a run is skipped below (already processed); a new
    // one waits only while the latest run is with HR (then: supplemental run).
    const runLock = lockedForNewPayslip(runs.get(String(employee.branch_id || "")));
    if (runLock) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: runLock, code: "payroll_run_locked" });
      continue;
    }

    // The Accountant's own row: system-computed only, whatever the form sent.
    const own = isOwnPayroll(guard, employee.id);
    // Self-processed only in a branch with ONE active Accountant (2026-11-09);
    // with two or more, another Accountant of the branch processes it.
    if (own && (await activeAccountantIds(supabase, employee.branch_id)).length > 1) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: SELF_PROCESSING_MESSAGE, code: "self_processing_blocked" });
      continue;
    }

    if (employee.payroll_hold) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: payrollHoldMessage(employee), code: PAYROLL_HOLD_CODE });
      continue;
    }
    const zeroSalary = await zeroSalaryMessage(supabase, employee, payPeriod, batchSalaryHistory);
    if (zeroSalary) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: zeroSalary, code: ZERO_SALARY_CODE });
      continue;
    }

    const existingForPeriod = entries.find(
      (entry) => entry.employee_id === employee.id && entry.pay_period === payPeriod,
    );

    if (existingForPeriod?.status === "paid") {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: DUPLICATE_SUBMISSION_MESSAGE });
      continue;
    }
    const badAttendance = (own ? null : attendanceInputError(item.deductions, period)) || overrideReasonError(item.override_reason ?? body.override_reason);
    if (badAttendance) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: badAttendance, code: "invalid_attendance_input" });
      continue;
    }

    const built = buildEmployeePayroll({
      employee,
      context: payContext.byEmployee.get(employee.id),
      input: own ? {} : {
        basic_salary: item.basic_salary,
        deductions: {
          sss: item.deductions?.sss,
          philhealth: item.deductions?.philhealth,
          pagibig: item.deductions?.pagibig,
          withholding_tax: item.deductions?.withholding_tax,
          leave_without_pay_days: item.deductions?.leave_without_pay_days,
        },
        override_reason: item.override_reason ?? body.override_reason,
      },
      allowAttendanceOverrides: false,
      period,
      actor,
    });

    if (built.refusal || built.first_half_block) {
      skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: built.refusal || built.first_half_block, code: built.refusal ? built.refusal_code || "month_settled" : "first_half_not_final" });
      continue;
    }
    // A changed Leave without pay is an attendance override (2026-11-03):
    // only inside the processing window, or on a run HR rejected. The
    // employee is skipped (and the attempt logged); the rest are processed.
    const batchOverrides = attendanceOverrides(built.deviations);
    if (batchOverrides.length) {
      const runStatus = overrideRunStatus({ run: runs.get(String(employee.branch_id || "")) || null, attached: false });
      const state = attendanceOverrideState({ window: batchWindow, runStatus });
      if (!state.allowed) {
        await refuseAttendanceOverride(guard, { state, employee, period, overrides: batchOverrides, window: batchWindow, runStatus });
        skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: state.message, code: state.code });
        continue;
      }
    }
    // Only this employee waits; everyone else in the batch is processed.
    if (built.blocking.length) {
      skipped.push({
        employee_id: employee.id,
        employee_name: employee.full_name,
        reason: describeBlocking(built.blocking),
        code: "unresolved_attendance",
        blocking: built.blocking,
      });
      continue;
    }
    if (built.deviations.length && !built.reason) {
      skipped.push({
        employee_id: employee.id,
        employee_name: employee.full_name,
        reason: describeMissingReason(built.deviations),
        code: "override_reason_required",
      });
      continue;
    }
    const computedPayroll = built.payroll;
    if (own) computedPayroll.own_payslip = ownPayslipMark(guard);
    if (batchWindow.state === "closed" || batchWindow.enforced_state === "closed") computedPayroll.late_processing = lateMark(batchWindow, guard);
    computedPayroll.payslip_meta = {
      branch_name: branchNames.get(employee.branch_id) || null,
      position_title: employee.position_title || employee.position,
      // Worked in more than one branch this period (a transfer).
      branch_days: payContext.byEmployee.get(employee.id)?.branch_days || null,
      // Category / status / type in effect for this period (Part A, 20261121010000).
      classification: payContext.byEmployee.get(employee.id)?.classification || null,
    };

    const baseEntry = {
      // Reuse an existing draft's id for this employee+period (there can be
      // at most one, per the UNIQUE(employee_id, pay_period) constraint) so
      // the upsert below updates that row instead of colliding with it
      // under a freshly-minted id.
      id: existingForPeriod?.id || crypto.randomUUID(),
      employee_id: employee.id,
      employee_name: employee.full_name,
      employee_code: employee.employee_id,
      employee_type: employee.employee_type,
      position: employee.position,
      pay_period: payPeriod,
      status: "paid",
      submitted_at: nowIso,
      created_at: existingForPeriod?.created_at || nowIso,
      updated_at: nowIso,
      payroll: computedPayroll,
      processed_by: guard.userId || null,
      processed_by_name: actor.name || null,
    };

    candidates.push({ employee, baseEntry });
  }

  if (candidates.length) {
    // One round trip for the whole batch. Each employee is committed in its
    // own transaction inside the database (commitPayrollEntries), so one bad
    // row never sinks the rest and never leaves half a payslip behind.
    let results;
    try {
      results = await commitPayrollEntries(supabase, candidates.map(({ baseEntry }) => baseEntry));
    } catch (error) {
      results = candidates.map(({ baseEntry }) => ({ employee_id: baseEntry.employee_id, ok: false, error: error.message }));
    }

    candidates.forEach(({ employee, baseEntry }, index) => {
      const result = results[index];
      if (!result?.ok) {
        skipped.push({ employee_id: employee.id, employee_name: employee.full_name, reason: describeCommitFailure(result) });
        return;
      }
      processed.push({
        employee_id: employee.id,
        employee_name: employee.full_name,
        entry_id: result.entry_id || baseEntry.id,
        payslip_no: result.payslip_no || null,
      });
    });
  }

  // Never a silent skip: every requested employee is processed or listed with a reason.
  skipped.forEach((s) => { if (!normalizeText(s.reason)) s.reason = "Not processed (no reason was recorded)."; });
  const answered = new Set([...processed, ...skipped].map((r) => String(r.employee_id || "")));
  for (const item of requestedEntries) {
    const id = normalizeText(item.employee_id);
    if (answered.has(id)) continue;
    answered.add(id);
    const employee = employees.find((row) => row.id === id);
    skipped.push({ employee_id: id, employee_name: employee?.full_name || null, reason: "Not processed: no result was recorded for this employee. Process them again.", code: "not_processed" });
  }

  await appendAuditLog({
    actor: guard,
    module: "payroll",
    action: "batch_process",
    entity_type: "payroll_entry",
    entity_id: payPeriod,
    description: `Batch payroll processed for ${processed.length} employee${Number(processed.length) === 1 ? "" : "s"}, pay period ${payPeriod}${skipped.length ? ` (${skipped.length} skipped)` : ""}.${processed.some((p) => isOwnPayroll(guard, p.employee_id)) ? " Includes a self-processed payslip (the branch's only Accountant, system-computed), for HR approval with the run." : ""}`,
    status: "success",
    source: "api",
    metadata: { pay_period: payPeriod, processed_count: processed.length, skipped_count: skipped.length, skipped, own_payslip: processed.some((p) => isOwnPayroll(guard, p.employee_id)) },
  });
  // A self-processed payslip (the branch's only Accountant): HR is told (2026-11-09).
  if (processed.some((p) => isOwnPayroll(guard, p.employee_id))) await notifySelfProcessed(supabase, guard, payPeriod);

  return NextResponse.json({ success: true, processed, skipped });
}

/** Tells every active HR account that an item waits for its approval (20261027020000). */
async function notifyHrOfAdjustment(supabase, { title, body }) {
  const reviewers = await supabase.from("profiles").select("id,role,archived").eq("role", "hr");
  return notify(supabase, (reviewers.data || []).filter((row) => !row.archived).map((row) => row.id), {
    kind: "adjustment_approval", title, body, link_page: "hr-adjustment-approvals",
  });
}

const FLAG_FIELDS = { sss: "SSS", philhealth: "PhilHealth", pagibig: "Pag-IBIG", withholding_tax: "Withholding tax" };

/**
 * "Flag for review" (2026-10-26): the Accountant cannot change a computed
 * government deduction, but can question one. The flag notifies HR and the
 * Super Admin (who owns the rate tables) and is written to the audit log;
 * the figure itself stays as computed.
 *   { action: "flag_deduction", employee_id, pay_period, field, amount?, note }
 */
async function handleFlagDeduction(supabase, body, guard) {
  const field = normalizeText(body.field).toLowerCase();
  if (normalizeText(body.note).length > 500) return NextResponse.json({ error: "The note can be at most 500 characters." }, { status: 400 });
  const note = normalizeText(body.note).slice(0, 500);
  const periodLabel = normalizeText(body.pay_period);
  if (!FLAG_FIELDS[field]) return NextResponse.json({ error: "Choose SSS, PhilHealth, Pag-IBIG or withholding tax." }, { status: 400 });
  if (note.length < 10) return NextResponse.json({ error: "Say what looks wrong (at least 10 characters)." }, { status: 400 });
  if (!periodFromLabel(periodLabel)) return NextResponse.json({ error: "Choose the pay period." }, { status: 400 });
  const employee = (await fetchEmployees(supabase, guard)).find((row) => row.id === normalizeText(body.employee_id));
  if (!employee) return NextResponse.json({ error: "Employee not found." }, { status: 404 });
  const amount = body.amount === undefined || body.amount === null || body.amount === "" ? null : toAmount(body.amount);
  const actorName = normalizeText(guard.session?.full_name, guard.session?.email);
  const label = FLAG_FIELDS[field];

  const reviewers = await supabase.from("profiles").select("id,role,archived").in("role", ["hr", "super_admin"]);
  const recipients = (reviewers.data || []).filter((row) => !row.archived).map((row) => row.id);
  const sent = await notify(supabase, recipients, {
    kind: "deduction_flag",
    title: `${label} flagged for review: ${employee.full_name}`,
    // No amounts in notifications (decision 2026-11-09 #9).
    body: `${actorName} flagged ${employee.full_name}'s ${label} for ${periodLabel}: ${note}`,
  });
  await appendAuditLog({
    actor: guard, module: "payroll", action: "deduction_flagged", entity_type: "payroll_entry", entity_id: employee.id,
    branch_id: employee.branch_id || null, status: "success", source: "api",
    description: `${label} for ${employee.full_name} (${periodLabel}) flagged for review by ${actorName}: ${note}`,
    metadata: { field, amount, pay_period: periodLabel, note, notified: sent },
  });
  return NextResponse.json({ success: true, notified: sent });
}

export async function POST(request) {
  try {
    const guard = await requirePermission(request, "process_payroll", "create");
    if (guard.denied) return guard.denied;

    const body = await request.json();
    const action = normalizeText(body.action, "save_draft").toLowerCase();

    if (action === "add_monthly_item") return await handleAddMonthlyItem(getAdminClient(), body, guard);
    if (action === "add_cash_advance") return await handleAddCashAdvance(getAdminClient(), body, guard);
    if (action === "flag_deduction") return await handleFlagDeduction(getAdminClient(), body, guard);

    if (action !== "save_draft" && action !== "submit" && action !== "batch_submit") {
      return NextResponse.json({ error: "Action must be save_draft, submit, or batch_submit." }, { status: 400 });
    }

    const supabase = getAdminClient();

    if (action === "batch_submit") {
      return await handleBatchSubmit(supabase, body, guard);
    }

    const employees = await fetchEmployees(supabase, guard);

    const employeeId = normalizeText(body.employee_id);
    const employee = employees.find((row) => row.id === employeeId);

    if (!employee) {
      const otherBranch = await refuseOtherBranchOverride(supabase, guard, body);
      if (otherBranch) return otherBranch;
      return NextResponse.json({ error: "Employee not found." }, { status: 404 });
    }
    const own = refuseOwnPayroll(guard, employee.id);
    if (own) return own;
    const heldPay = refusePayrollHold(employee);
    if (heldPay) return heldPay;

    const payPeriod = normalizeText(body.pay_period, formatPeriodLabel(manilaToday()));
    const zero = await refuseZeroSalary(supabase, employee, payPeriod);
    if (zero) return zero;
    const period = periodFromLabel(payPeriod) || findPeriodRangeByLabel(payPeriod) || getPayPeriodRange(manilaToday());
    const badAttendance = attendanceInputError(body.deductions, period) || overrideReasonError(body.override_reason);
    if (badAttendance) return NextResponse.json({ error: badAttendance, code: "invalid_attendance_input" }, { status: 400 });
    const actor = { userId: guard.userId, name: normalizeText(guard.session?.full_name, guard.session?.email) };
    // A branch run waiting for HR or approved takes no new payslip or draft.
    const governing = await governingRunFor(supabase, employee, period.label);
    const runLock = governingRunMessage(governing);
    // The processing window: attendance overrides only inside it (2026-11-03).
    const genWindow = await periodWindow(supabase, period);
    const submitRefused = action === "submit" ? refuseOutsideFinalWindow(genWindow) : null;
    if (runLock || submitRefused) {
      // An override sent with it is refused (and logged) as one.
      const sent = await attendanceOverridesSent(supabase, employee, period, body, actor);
      if (sent.length) {
        const state = attendanceOverrideState({ window: genWindow, runStatus: overrideRunStatus(governing) });
        if (!state.allowed) return await refuseAttendanceOverride(guard, { state, employee, period, overrides: sent, window: genWindow, runStatus: overrideRunStatus(governing) });
      }
      if (runLock) return NextResponse.json({ error: runLock, code: "payroll_run_locked" }, { status: 409 });
      return submitRefused;
    }
    const payContext = await loadPeriodPayContext(supabase, [employee], period, { actor });
    if (action === "submit" && (!payContext.engineReady || !payContext.ratesReady)) {
      return NextResponse.json({ error: PAYROLL_NOT_READY_MESSAGE, code: "payroll_not_ready" }, { status: 503 });
    }

    // Computed here from the attendance logs and the rate versions in force
    // on the period's first day. The form may override attendance figures and
    // defaults, but every override is a logged deviation that needs a reason.
    const built = buildEmployeePayroll({
      employee,
      context: payContext.byEmployee.get(employee.id),
      input: body,
      allowAttendanceOverrides: true,
      period,
      actor,
    });

    if (built.refusal) {
      return NextResponse.json({ error: built.refusal, code: built.refusal_code || "month_settled" }, { status: 422 });
    }
    if (action === "submit" && built.first_half_block) {
      return NextResponse.json({ error: built.first_half_block, code: "first_half_not_final" }, { status: 422 });
    }
    // Absent / Late / Undertime / Half day / Perfect attendance changed from
    // the attendance logs: only inside the processing window, on a payroll
    // still open, for the Accountant's own branch (override-window.js).
    const overridesSent = attendanceOverrides(built.deviations);
    if (overridesSent.length) {
      const { entries: periodEntries } = await readPayrollEntries(supabase, { employeeIds: [employee.id], labels: [period.label] });
      const finalEntry = periodEntries.find((entry) => entry.employee_id === employee.id && entry.pay_period === period.label && entry.status !== "draft") || null;
      const runStatus = overrideRunStatus(governing);
      const state = attendanceOverrideState({ window: genWindow, runStatus, payslipStatus: finalEntry ? "final" : null });
      if (!state.allowed) return await refuseAttendanceOverride(guard, { state, employee, period, overrides: overridesSent, entry: finalEntry, window: genWindow, runStatus });
    }
    if (action === "submit" && built.blocking.length) {
      // 422, not 409: the portal reads 409 as "already processed".
      return NextResponse.json(
        { error: describeBlocking(built.blocking), code: "unresolved_attendance", blocking: built.blocking },
        { status: 422 },
      );
    }
    if (action === "submit" && built.deviations.length && !built.reason) {
      return NextResponse.json(
        { error: describeMissingReason(built.deviations), code: "override_reason_required", deviations: built.deviations },
        { status: 400 },
      );
    }
    const computedPayroll = built.payroll;

    const nowIso = new Date().toISOString();
    // This employee's entries (and the one being edited), not every entry.
    const [ownRows, editedRows] = await Promise.all([
      readPayrollEntries(supabase, { employeeIds: [employee.id] }),
      normalizeText(body.entry_id) ? readPayrollEntries(supabase, { ids: [normalizeText(body.entry_id)] }) : { entries: [] },
    ]);
    const entriesResult = { entries: [...ownRows.entries, ...editedRows.entries.filter((row) => !ownRows.entries.some((own) => own.id === row.id))] };
    const entries = entriesResult.entries;
    const existingId = normalizeText(body.entry_id);
    // payroll_entries now carries a real UNIQUE(employee_id, pay_period)
    // constraint — reusing whatever id already holds that combination (rather
    // than minting a new one) is what lets syncPayrollEntryToDb()'s upsert
    // update that row instead of colliding with it under a different id.
    // An entry_id of another employee or period is ignored: reusing it moved
    // that row (a 1st-half draft became the 2nd half, the 1st half was lost).
    const sameSlot = (entry) => entry.employee_id === employee.id && entry.pay_period === payPeriod;
    const byId = existingId ? entries.findIndex((entry) => entry.id === existingId && sameSlot(entry)) : -1;
    const existingIndex = byId >= 0 ? byId : entries.findIndex(sameSlot);
    const resolvedExistingId = existingIndex >= 0 ? entries[existingIndex].id : "";

    // The entry being written is itself already paid. The duplicate checks
    // below skip the entry's own id, so without this a second Process click on
    // the same form (the portal keeps the just-processed entry selected)
    // minted a second payroll_records row and payslip number for one pay
    // period, and Save Draft turned a paid entry back into a draft.
    if (existingIndex >= 0 && entries[existingIndex].status === "paid") {
      return NextResponse.json({ error: DUPLICATE_SUBMISSION_MESSAGE }, { status: 409 });
    }

    if (action === "submit") {
      const hasAlreadyPaid = entries.some((entry) => {
        if (entry.employee_id !== employee.id) return false;
        if (entry.pay_period !== payPeriod) return false;
        if (resolvedExistingId && entry.id === resolvedExistingId) return false;
        return entry.status === "paid";
      });

      if (hasAlreadyPaid) {
        return NextResponse.json({ error: DUPLICATE_SUBMISSION_MESSAGE }, { status: 409 });
      }
    }

    if (action === "save_draft") {
      const hasDraftDuplicate = entries.some((entry) => {
        if (entry.employee_id !== employee.id) return false;
        if (entry.pay_period !== payPeriod) return false;
        if (entry.status !== "draft") return false;
        if (resolvedExistingId && entry.id === resolvedExistingId) return false;
        return true;
      });

      if (hasDraftDuplicate) {
        return NextResponse.json(
          { error: "A draft for this employee and pay period already exists. Edit the existing draft from Pending Submissions instead." },
          { status: 409 },
        );
      }
    }

    const baseEntry = {
      id: existingIndex >= 0 ? entries[existingIndex].id : crypto.randomUUID(),
      employee_id: employee.id,
      employee_name: employee.full_name,
      employee_code: employee.employee_id,
      employee_type: employee.employee_type,
      position: employee.position,
      pay_period: payPeriod,
      status: action === "submit" ? "paid" : "draft",
      submitted_at: action === "submit" ? nowIso : (existingIndex >= 0 ? entries[existingIndex].submitted_at : null),
      created_at: existingIndex >= 0 ? entries[existingIndex].created_at : nowIso,
      updated_at: nowIso,
      payroll: computedPayroll,
      processed_by: action === "submit" ? guard.userId || null : null,
      processed_by_name: action === "submit" ? actor.name || null : null,
    };

    // Processing writes the payslip, its number, the entry and every line in
    // one transaction (commitPayrollEntries); a draft is only the entry.
    let dbSync;
    if (action === "submit") {
      const [result] = await commitPayrollEntries(supabase, [baseEntry]);
      dbSync = result?.ok ? { success: true } : { success: false, error: describeCommitFailure(result) };
      if (result?.ok) baseEntry.payslip_no = result.payslip_no || null;

      // Nothing was written, so the accountant can simply try again.
      if (!result?.ok) {
        await appendAuditLog({
          actor: guard,
          module: "payroll",
          action: "process",
          entity_type: "payroll_entry",
          entity_id: baseEntry.id,
          description: `Payroll entry for ${employee.full_name} failed to save: ${result?.error || "unknown error"}`,
          status: "failed",
          source: "api",
          metadata: { employee_id: employee.id, db_error: result?.error || null, db_code: result?.code || null },
        });

        const duplicate = String(result?.code || "") === "23505";
        return NextResponse.json(
          { error: dbSync.error },
          { status: duplicate ? 409 : 500 },
        );
      }
    } else {
      dbSync = await syncPayrollEntryToDb(supabase, baseEntry);
      // Part E step 6: a saved draft also sends its rule-based incentives to HR (never fails the save).
      if (dbSync?.success !== false) await syncIncentiveRecommendations(supabase, [baseEntry]);

      // payroll_entries is the only place a draft lives. When that write
      // fails nothing was saved, so this used to answer success and the
      // portal said "Draft saved" over a draft that did not exist.
      if (!dbSync.success) {
        await appendAuditLog({
          actor: guard,
          module: "payroll",
          action: "draft",
          entity_type: "payroll_entry",
          entity_id: baseEntry.id,
          description: `Payroll draft for ${employee.full_name} failed to save: ${dbSync.error || "unknown error"}`,
          status: "failed",
          source: "api",
          metadata: { employee_id: employee.id, db_error: dbSync.error || null, db_code: dbSync.code || null },
        });
        const duplicate = String(dbSync.code || "") === "23505";
        return NextResponse.json(
          { error: duplicate ? DUPLICATE_SUBMISSION_MESSAGE : "The draft could not be saved. Please try again." },
          { status: duplicate ? 409 : 500 },
        );
      }
    }

    await appendAuditLog({
      actor: guard,
      module: "payroll",
      action: action === "submit" ? "process" : "draft",
      entity_type: "payroll_entry",
      entity_id: baseEntry.id,
      description: action === "submit"
        ? `Payroll entry for ${employee.full_name} processed. Payslip generated.`
        : `Payroll draft for ${employee.full_name} saved.`,
      status: "success",
      source: "api",
      metadata: {
        employee_id: employee.id,
        payslip_no: baseEntry.payslip_no || null,
        db_synced: dbSync.success,
        db_error: dbSync.success ? null : dbSync.error,
        deviations: built.deviations.length ? built.deviations : undefined,
        override_reason: built.deviations.length ? built.reason || null : undefined,
      },
    });

    return NextResponse.json({
      success: true,
      entry: mapEntryToRecord(baseEntry),
      db_synced: dbSync.success,
      db_error: dbSync.success ? null : dbSync.error,
    });
  } catch (error) {
    if (isDuplicateKeyError(error) || isInternalDbSchemaError(error?.message)) {
      return NextResponse.json({ error: DUPLICATE_SUBMISSION_MESSAGE }, { status: 409 });
    }

    return NextResponse.json({ error: "Unable to submit payroll right now. Please try again." }, { status: 500 });
  }
}

/**
 * PATCH { action: "generate", employee_id, pay_period, confirm_incomplete? }
 *   One employee's payslip, computed from the period's attendance records:
 *     - on the period's last day (the generation day): a Draft counting
 *       attendance up to today (Regenerate recomputes it from the latest
 *       records and corrections);
 *     - after the period ends, up to the pay date: the Final payslip, written
 *       with its payslip number and locked.
 *   Unresolved Incomplete / Pending Correction days are never counted
 *   silently: the request is refused (422, code "unresolved_attendance")
 *   until it is repeated with confirm_incomplete: true, and the days are then
 *   recorded on the payslip as left out.
 *
 * PATCH { action: "override_final", employee_id, pay_period, reason, confirm_incomplete? }
 *   Super Admin only (every-branch scope): recompute a Final payslip after the
 *   period has ended, even past the pay date, with a reason. The previous
 *   payroll record is archived (kept, never deleted) and a new one is issued.
 *
 * Accountant and Super Admin reach this (process_payroll "update"); the
 * window is enforced here whatever the portal shows.
 */
/**
 * A 2nd half whose 1st half changed after it was computed (Needs recompute,
 * src/lib/payroll/run-roster.js): the change, or null.
 */
async function recomputeNeeded(supabase, employeeId, periodLabel) {
  const firstLabel = firstHalfLabelOf(periodLabel);
  if (!firstLabel) return null;
  const { entries } = await readPayrollEntries(supabase, { employeeIds: [employeeId], labels: [periodLabel, firstLabel] });
  const second = entries.find((e) => e.pay_period === periodLabel) || null;
  if (!second) return null;
  const change = firstHalfChange(second, entries.find((e) => e.pay_period === firstLabel) || null);
  if (change || second.status === "draft") return change;
  const reason = ruleIncentiveRecompute(second, await recommendationsFor(supabase, [second]));
  return reason ? { reason } : null;
}

async function handleGenerate(supabase, body, guard, { override = false } = {}) {
  const payPeriod = normalizeText(body.pay_period);
  const period = periodFromLabel(payPeriod);
  if (!period) return NextResponse.json({ error: "Choose a valid pay period." }, { status: 400 });

  const reason = normalizeText(body.reason);
  if (override && reason.length > REASON_MAX) {
    return NextResponse.json({ error: `The override reason can be at most ${REASON_MAX} characters.`, code: "override_reason_too_long" }, { status: 400 });
  }
  if (override) {
    // payroll_override is the Super Admin's alone; checked by role as well,
    // and again in the database (payroll_override_final).
    if (String(guard.role || "").toLowerCase() !== "super_admin" || guard.scope !== SCOPE_ALL) {
      return NextResponse.json({ error: "Only a Super Admin can override a Final payslip." }, { status: 403 });
    }
    if (reason.length < 10) {
      return NextResponse.json({ error: "Give a reason for the override (at least 10 characters): why was it necessary?", code: "override_reason_required" }, { status: 400 });
    }
  }

  const employees = await fetchEmployees(supabase, guard);
  const employee = employees.find((row) => row.id === normalizeText(body.employee_id));
  if (!employee) return NextResponse.json({ error: "Employee not found." }, { status: 404 });
  // The Accountant's own payslip: Generate (system-computed, input {} below)
  // is allowed and marked for HR; an override never is.
  const ownPayslip = isOwnPayroll(guard, employee.id);
  if (ownPayslip && override) return refuseOwnPayroll(guard, employee.id);
  if (ownPayslip && (await activeAccountantIds(supabase, employee.branch_id)).length > 1) {
    return NextResponse.json({ error: SELF_PROCESSING_MESSAGE, code: "self_processing_blocked" }, { status: 403 });
  }
  // Held pay is never generated, not even by an override: HR closes the case
  // first (returned / excused), then the held payslip can be generated.
  const heldPay = refusePayrollHold(employee);
  if (heldPay) return heldPay;
  const zero = await refuseZeroSalary(supabase, employee, payPeriod);
  if (zero) return zero;

  // Payroll Approval (20261014010000): a branch's run that is Pending HR
  // Approval or Approved changes for nobody but the override. While the run
  // is Draft or Rejected, the Accountant may reprocess a Final payslip to
  // correct it. The override (2026-10-29) is the reverse: only a payslip HR
  // has approved; one still in the Accountant -> HR flow is corrected there
  // (the database checks this too).
  // The run this employee's payslip is in (or, not in one yet, the period's latest).
  const governing = await governingRunFor(supabase, employee, period.label);
  const run = governing.run;
  if (override) {
    if (requiresApproval(period.label) && run?.status !== "approved") {
      const where = run?.status === "pending" ? "is waiting for HR approval" : run?.status === "rejected" ? "was sent back by HR" : "has not been approved yet";
      return NextResponse.json({
        error: `This branch's ${period.label} payroll ${where}. An override is only for a payslip HR has approved; correct this one through Process Payroll and Payroll Approval.`,
        code: "override_not_approved",
        run_status: run?.status || "draft",
      }, { status: 409 });
    }
  } else {
    const locked = governingRunMessage(governing);
    if (locked) return NextResponse.json({ error: locked, code: "payroll_run_locked", run_status: run.status }, { status: 409 });
  }
  const reprocess = !override && body.reprocess === true;

  const genWindow = await periodWindow(supabase, period);
  if (override || reprocess) {
    if (genWindow.state === "not_open" || genWindow.state === "draft") {
      return NextResponse.json({
        error: `${override ? "An override" : "Reprocessing"} changes a Final payslip, which exists only after the period ends (${formatDateKey(genWindow.period_end)}). Regenerate the Draft instead.`,
        code: "generation_window",
        window: genWindow,
      }, { status: 403 });
    }
    // After the generation window, only a run HR sent back may still be
    // corrected, or a 2nd half whose 1st half changed (Recompute, 2026-11-15).
    const recompute = reprocess && body.recompute === true && !governing.attached
      && Boolean(await recomputeNeeded(supabase, employee.id, period.label));
    if (reprocess && genWindow.state === "closed" && run?.status !== "rejected" && !recompute) {
      return NextResponse.json({ error: genWindow.message, code: "generation_window", window: genWindow }, { status: 403 });
    }
  } else if (!genWindow.can_generate && !(genWindow.state === "closed" && !(governing.attached ? isLockedRun(run) : run?.status === "pending"))) {
    // Closed: still allowed (late) while the branch's run is Draft or Rejected.
    return NextResponse.json({ error: genWindow.message, code: "generation_window", window: genWindow }, { status: 403 });
  }
  const lateProcessing = genWindow.state === "closed" || genWindow.enforced_state === "closed";

  const { entries } = await readPayrollEntries(supabase, { employeeIds: [employee.id], labels: [period.label] });
  const existing = entries.find((entry) => entry.employee_id === employee.id && entry.pay_period === period.label) || null;
  const existingFinal = existing && existing.status !== "draft";
  if (override && !existingFinal) {
    return NextResponse.json({
      error: "Only a Final payslip can be overridden. This employee has no Final payslip for the period.",
      code: "override_not_final",
    }, { status: 409 });
  }
  if (existingFinal && !override && !reprocess) {
    return NextResponse.json({
      error: "This payslip is Final. While its branch's payroll run is Draft or Rejected you can Reprocess it; once submitted for HR approval it is locked.",
      code: "payslip_locked",
    }, { status: 409 });
  }

  const through = genWindow.attendance_through;
  const actor = { userId: guard.userId, name: normalizeText(guard.session?.full_name, guard.session?.email) };
  const payContext = await loadPeriodPayContext(supabase, [employee], period, { through, actor });
  if (!payContext.engineReady || !payContext.ratesReady) {
    return NextResponse.json({ error: PAYROLL_NOT_READY_MESSAGE, code: "payroll_not_ready" }, { status: 503 });
  }
  const context = payContext.byEmployee.get(employee.id);
  // Attendance overrides with Generate / Reprocess (2026-11-03): only where
  // override-window.js allows them -- inside the processing window on a
  // payroll still open, or a run HR rejected (reopened for that run only).
  // Everything else is computed from the records, as before.
  const overrideInput = !override && (carriesAttendanceInput(body) || typeof body.incentives?.perfect_attendance === "boolean")
    ? {
      deductions: Object.fromEntries(ATTENDANCE_INPUT_KEYS.filter((key) => body.deductions?.[key] !== undefined).map((key) => [key, body.deductions[key]])),
      incentives: typeof body.incentives?.perfect_attendance === "boolean" ? { perfect_attendance: body.incentives.perfect_attendance } : {},
      override_reason: body.override_reason,
    }
    : null;
  let built = buildEmployeePayroll({ employee, context, input: {}, allowAttendanceOverrides: false, period, actor });
  if (overrideInput) {
    const badInput = attendanceInputError(overrideInput.deductions, period) || overrideReasonError(overrideInput.override_reason);
    if (badInput) return NextResponse.json({ error: badInput, code: "invalid_attendance_input" }, { status: 400 });
    const withOverrides = buildEmployeePayroll({ employee, context, input: overrideInput, allowAttendanceOverrides: true, period, actor });
    const sent = attendanceOverrides(withOverrides.deviations);
    if (sent.length) {
      const runStatus = overrideRunStatus(governing);
      const state = attendanceOverrideState({ window: genWindow, runStatus, payslipStatus: existingFinal ? "final" : null });
      if (!state.allowed) return await refuseAttendanceOverride(guard, { state, employee, period, overrides: sent, entry: existing, window: genWindow, runStatus });
      if (!withOverrides.reason) {
        return NextResponse.json({ error: describeMissingReason(sent), code: "override_reason_required", deviations: sent }, { status: 400 });
      }
      built = withOverrides;
    }
  }
  if (built.refusal) {
    return NextResponse.json({ error: built.refusal, code: built.refusal_code || "month_settled" }, { status: 422 });
  }

  if (built.blocking.length && body.confirm_incomplete !== true) {
    const days = built.blocking.map((item) => `${formatDateKey(item.log_date)} (${item.status})`).join(", ");
    return NextResponse.json({
      error: `${employee.full_name} has ${built.blocking.length} unresolved attendance record${built.blocking.length === 1 ? "" : "s"}: ${days}. Resolve ${built.blocking.length === 1 ? "it" : "them"} in Attendance first, or confirm to generate without counting ${built.blocking.length === 1 ? "it" : "them"}.`,
      code: "unresolved_attendance",
      blocking: built.blocking,
    }, { status: 422 });
  }

  const final = genWindow.state === "final" || genWindow.state === "closed";
  if (final && built.first_half_block) {
    return NextResponse.json({ error: built.first_half_block, code: "first_half_not_final" }, { status: 422 });
  }
  const nowIso = new Date().toISOString();
  const branch = employee.branch_id
    ? await supabase.from("branches").select("name").eq("id", employee.branch_id).maybeSingle()
    : { data: null };
  const previous = existing?.payroll?.generation || null;
  built.payroll.generation = {
    status: final ? "final" : "draft",
    attendance_through: through,
    attendance_through_label: formatDateKey(through),
    generated_at: nowIso,
    generated_by: guard.userId || null,
    generated_by_name: actor.name || null,
    regenerations: previous ? (Number(previous.regenerations) || 0) + 1 : 0,
    window: { opens_on: genWindow.opens_on, period_end: genWindow.period_end, pay_date: genWindow.pay_date },
    confirmed_incomplete: built.blocking,
    attendance_summary: buildAttendanceSummary({ auto: context.auto, leave: context.leave, through }),
    deduction_basis: buildDeductionBasis({
      payroll: built.payroll,
      auto: context.auto,
      rates: rateValues(context.resolved),
      legal: usesLegalRules(period.start_key),
      taxBasis: built.payroll.monthly?.half === "second"
        ? `BIR monthly withholding table on taxable income ${money(built.payroll.monthly.taxable_income)}`
        : undefined,
      contributionSource: built.payroll.audit?.school_sheet?.contribution_source,
    }),
    branch_name: branch?.data?.name || null,
    position_title: employee.position_title || employee.position,
    // Worked in more than one branch this period (a transfer).
    branch_days: context.branch_days || null,
    override: override
      ? { reason, by: guard.userId || null, by_name: actor.name || null, at: nowIso, replaced_payslip_no: existing?.payslip_no || null }
      : null,
  };
  if (ownPayslip) built.payroll.own_payslip = ownPayslipMark(guard);
  if (lateProcessing) built.payroll.late_processing = lateMark(genWindow, guard);

  const baseEntry = {
    id: existing?.id || crypto.randomUUID(),
    employee_id: employee.id,
    employee_name: employee.full_name,
    employee_code: employee.employee_id,
    employee_type: employee.employee_type,
    position: employee.position,
    pay_period: period.label,
    status: final ? "paid" : "draft",
    submitted_at: final ? nowIso : null,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
    payroll: built.payroll,
    processed_by: final ? guard.userId || null : null,
    processed_by_name: final ? actor.name || null : null,
  };

  let overrideResult = null;
  if (override) {
    // One database transaction (20261029040000): checks the Super Admin, the
    // reason and the approved run again, archives the old record, writes the
    // payslip, logs the override with old and new values, and flags the
    // records that used the old figures. Any failure leaves nothing changed.
    const { data, error } = await supabase.rpc("payroll_override_final", {
      p_actor: guard.userId,
      p_item: commitItemFor(baseEntry),
      p_reason: reason,
    });
    if (error) {
      const message = String(error.message || "");
      const [, code = "override_not_saved", text = message] = /^([a-z_]+):\s*(.*)$/s.exec(message) || [];
      const status = code === "forbidden" ? 403 : code === "override_reason_required" ? 400
        : ["override_not_final", "override_not_approved"].includes(code) ? 409 : 500;
      return NextResponse.json({ error: sanitizeError(text, "The override was not saved."), code }, { status });
    }
    overrideResult = data || {};
    baseEntry.payslip_no = overrideResult.payslip_no || null;
  } else if (final) {
    // A reprocessed Final payslip replaces the live payroll record: the old
    // one is archived (kept for the audit trail) so the new one can take its
    // place, and put back if the new one cannot be written.
    let archivedIds = [];
    if (existingFinal) {
      const archived = await supabase
        .from("payroll_records")
        .update({ archived: true })
        .eq("employee_id", employee.id)
        .eq("period_label", period.label)
        .eq("archived", false)
        .select("id");
      if (archived.error) throw new Error(archived.error.message);
      archivedIds = (archived.data || []).map((row) => row.id);
    }
    const [result] = await commitPayrollEntries(supabase, [baseEntry]);
    if (!result?.ok) {
      if (archivedIds.length) await supabase.from("payroll_records").update({ archived: false }).in("id", archivedIds);
      return NextResponse.json({ error: describeCommitFailure(result) }, { status: String(result?.code || "") === "23505" ? 409 : 500 });
    }
    baseEntry.payslip_no = result.payslip_no || null;
  } else {
    const dbSync = await syncPayrollEntryToDb(supabase, baseEntry);
    if (!dbSync.success) {
      return NextResponse.json({ error: "The draft payslip could not be saved. Please try again." }, { status: 500 });
    }
    // Part E step 6: the draft's rule-based incentives go to HR too.
    await syncIncentiveRecommendations(supabase, [baseEntry]);
  }

  const action = override ? "payslip_override" : reprocess && existingFinal ? "payslip_reprocess"
    : final ? "payslip_finalize" : previous ? "payslip_regenerate" : "payslip_generate";
  const oldValues = overrideResult?.old_values || {};
  const newValues = overrideResult?.new_values || {};
  const reviewFlags = overrideResult?.review_flags || [];
  await appendAuditLog({
    actor: guard,
    // Overrides are their own module, apart from ordinary payroll processing.
    module: override ? "payroll_override" : "payroll",
    action,
    entity_type: "payroll_entry",
    entity_id: baseEntry.id,
    description: override
      ? `Final payslip for ${employee.full_name}, ${period.label}, overridden by ${actor.name}: ${reason}. `
        + `Payslip ${overrideResult?.old_payslip_no || "—"} -> ${baseEntry.payslip_no || "—"}; `
        + `gross ${money(oldValues.gross_pay)} -> ${money(newValues.gross_pay)}, net ${money(oldValues.net_pay)} -> ${money(newValues.net_pay)}. `
        + `${reviewFlags.length} record${reviewFlags.length === 1 ? "" : "s"} flagged for review.`
      : `${final ? "Final" : "Draft"} payslip for ${employee.full_name}, ${period.label}, ${previous && !final ? "regenerated" : "generated"} (attendance up to ${formatDateKey(through)}).${ownPayslip ? " Self-processed: the branch's only Accountant generated their own payslip (system-computed), for HR approval with the run." : ""}`,
    status: "success",
    source: "api",
    metadata: {
      employee_id: employee.id,
      pay_period: period.label,
      status: final ? "final" : "draft",
      payslip_no: baseEntry.payslip_no || null,
      replaced_payslip_no: override ? overrideResult?.old_payslip_no || existing?.payslip_no || null : undefined,
      reason: override ? reason : undefined,
      // The replaced payslip's figures, so the log alone shows old and new
      // (the full record: public.payroll_final_overrides).
      override_id: override ? overrideResult?.override_id || null : undefined,
      run_status: override ? overrideResult?.run_status || null : undefined,
      previous_totals: override
        ? { gross_pay: oldValues.gross_pay ?? null, total_deductions: oldValues.total_deductions ?? null, net_pay: oldValues.net_pay ?? null }
        : undefined,
      old_values: override ? oldValues : undefined,
      new_values: override ? newValues : undefined,
      changed_fields: override ? overrideResult?.changed_fields || [] : undefined,
      review_flags: override ? reviewFlags : undefined,
      attendance_through: through,
      attendance_summary: built.payroll.generation.attendance_summary,
      confirmed_incomplete: built.blocking.length ? built.blocking : undefined,
      // Attendance overrides applied with it (processing window / reopened run).
      deviations: !override && built.deviations.length ? built.deviations : undefined,
      override_reason: !override && built.deviations.length ? built.reason || null : undefined,
      totals: {
        gross_pay: built.payroll.totals.gross_pay,
        total_deductions: built.payroll.totals.total_deductions,
        net_pay: built.payroll.totals.net_pay,
      },
    },
  });

  if (ownPayslip && final) await notifySelfProcessed(supabase, guard, period.label);
  return NextResponse.json({
    success: true,
    status: final ? "final" : "draft",
    entry: mapEntryToRecord(baseEntry),
    payslip: buildPayslipDetails(baseEntry),
    window: genWindow,
    ...(override ? {
      override: {
        id: overrideResult?.override_id || null,
        old_payslip_no: overrideResult?.old_payslip_no || null,
        payslip_no: baseEntry.payslip_no || null,
        old_values: oldValues,
        new_values: newValues,
        changed_fields: overrideResult?.changed_fields || [],
        review_flags: reviewFlags,
      },
    } : {}),
  });
}

export async function PATCH(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = normalizeText(body?.action).toLowerCase();

    // override_final is the Super Admin's alone (payroll_override,
    // 2026-10-29); every other action is the Accountant's (process_payroll).
    const guard = await requirePermission(request, action === "override_final" ? "payroll_override" : "process_payroll", "update");
    if (guard.denied) return guard.denied;

    if (action === "generate") return await handleGenerate(getAdminClient(), body, guard, { override: false });
    if (action === "override_final") return await handleGenerate(getAdminClient(), body, guard, { override: true });
    if (action === "archive_monthly_item") return await handleArchiveMonthlyItem(getAdminClient(), body, guard);
    if (action === "remove_pending_items") return await handleRemovePendingItems(getAdminClient(), body, guard);
    if (action === "process_13th_month") return await handleProcessThirteenthMonth(getAdminClient(), body, guard);
    if (action === "set_cash_advance_status") return await handleSetCashAdvanceStatus(getAdminClient(), body, guard);

    if (action !== "cancel_draft") {
      return NextResponse.json({ error: "Action must be generate, override_final, archive_monthly_item, process_13th_month, set_cash_advance_status or cancel_draft." }, { status: 400 });
    }

    const entryId = normalizeText(body.entry_id);
    if (!entryId) {
      return NextResponse.json({ error: "entry_id is required." }, { status: 400 });
    }

    const supabase = getAdminClient();

    const entriesResult = await readPayrollEntries(supabase, { ids: entryId ? [entryId] : [] });
    const entries = entriesResult.entries;
    const index = entries.findIndex((entry) => entry.id === entryId);

    if (index < 0) {
      return NextResponse.json({ error: "Payroll entry not found." }, { status: 404 });
    }

    const entry = entries[index];

    if (!guard.branchExempt) {
      const branchEmployees = await fetchEmployees(supabase, guard);
      if (!branchEmployees.some((e) => e.id === entry.employee_id)) {
        return NextResponse.json({ error: "That record belongs to another branch." }, { status: 403 });
      }
    }

    const own = refuseOwnPayroll(guard, entry.employee_id);
    if (own) return own;

    if (entry.status !== "draft") {
      return NextResponse.json({ error: "Only drafts can be cancelled." }, { status: 400 });
    }

    // Nothing of a run waiting for HR or approved is removed.
    const branchRow = await supabase.from("payroll_entries").select("branch_id").eq("id", entryId).maybeSingle();
    const runLock = lockedForNewPayslip((await loadRunsFor(supabase, [branchRow.data?.branch_id], entry.pay_period)).get(String(branchRow.data?.branch_id || "")));
    if (runLock) return NextResponse.json({ error: runLock, code: "payroll_run_locked" }, { status: 409 });

    await deletePayrollEntryFromDb(supabase, entryId);

    await appendAuditLog({
      actor: guard,
      module: "payroll",
      action: "cancel_draft",
      entity_type: "payroll_entry",
      entity_id: entryId,
      description: `Accountant cancelled payroll draft for ${entry.employee_name}.`,
      status: "success",
      source: "api",
      metadata: { employee_id: entry.employee_id },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: sanitizeError(error) }, { status: 500 });
  }
}
