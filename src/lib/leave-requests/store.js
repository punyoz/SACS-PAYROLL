/**
 * Persistent leave-request storage — backed solely by the Supabase
 * `leave_requests` table (see supabase/migrations/20260827010000_add_pay_status_to_leave_requests.sql).
 * No ephemeral fallback: a real database error is thrown, not swallowed into
 * temporary storage.
 */

import crypto from "node:crypto";
import { getServiceClient as getAdminClient } from "@/lib/supabase/admin";
import { fetchAllIn, fetchAllRows } from "@/lib/supabase/fetch-all";
import { countLeaveDays, describeSplit, requestDays, splitForBalance } from "@/lib/leave-requests/split";
import { leaveBalances } from "@/lib/employees/classification-server";
import { CREDIT_LEAVE_TYPES } from "@/lib/employees/classification";

export function normalizeLeaveRequest(row) {
  return {
    id: String(row.id || crypto.randomUUID()),
    employee_id: String(row.employee_id || ""),
    branch_id: row.branch_id || null,
    employee_name: String(row.employee_name || "Unknown Employee"),
    position: String(row.position || "Employee"),
    leave_type: String(row.leave_type || "Leave"),
    // 'with_pay' | 'without_pay' — defaults to with_pay so requests submitted
    // before this field existed aren't retroactively treated as unpaid.
    pay_status: String(row.pay_status || "with_pay").toLowerCase() === "without_pay" ? "without_pay" : "with_pay",
    start_date: String(row.start_date || ""),
    end_date: String(row.end_date || ""),
    reason: String(row.reason || "No reason provided."),
    // Preserve proof_url exactly — it may be a large base64 data URL.
    proof_url: String(row.proof_url || ""),
    // The proof file in the private leave-proofs bucket (20261105030000);
    // requests filed before it keep their proof in proof_url.
    proof_path: row.proof_path || null,
    // Every proof file (20261204010000); older rows have proof_path only.
    proof_paths: Array.isArray(row.proof_paths) && row.proof_paths.length ? row.proof_paths : null,
    status: String(row.status || "pending_accountant").toLowerCase(),
    submitted_at: row.submitted_at || new Date().toISOString(),
    decided_at: row.decided_at || null,
    // Who approved or rejected it (20260927010000_audit_actor_and_leave_decider.sql).
    decided_by: row.decided_by || null,
    decided_by_name: row.decided_by_name || null,
    cancelled_at: row.cancelled_at || null,
    cancelled_by_name: row.cancelled_by_name || null,
    // Why HR rejected it (20261106060000); null for approvals and older rows.
    decision_reason: row.decision_reason || null,
    // A half-day leave (Part B, 20261122020000): "AM" | "PM" on a one-day request; null for whole days.
    half_day: row.half_day === "AM" || row.half_day === "PM" ? row.half_day : null,
    // Bereavement (20261126030000): whose death and when; only set on such a request.
    ...(row.event_relationship ? { event_relationship: row.event_relationship } : {}),
    ...(row.event_date ? { event_date: String(row.event_date).slice(0, 10) } : {}),
    updated_at: row.updated_at || row.submitted_at || new Date().toISOString(),
  };
}

// ─── Read ─────────────────────────────────────────────────────────────────────

// `status` narrows the query server-side (leave_requests_status_idx already
// exists) for callers that only ever need one status — e.g. payroll only
// cares about approved requests — instead of transferring and re-filtering
// every leave request ever filed, which grows unbounded with no archiving.
//
// `employeeId`, `branchId` and `id` narrow it the same way, so a route that
// only needs one person's, one branch's or one request's rows no longer
// downloads the whole table (and every base64 proof document in it) first.
/**
 * Leave requests, every matching row (paged). A plain select stopped at
 * PostgREST's 1,000 rows, so at scale (1,200 employees, ~3,600 requests a
 * year) older PENDING requests dropped out of HR's queue and payroll missed
 * approved leave filed well ahead (scale test 2026-10-22). Optional filters:
 *   statuses / excludeStatuses   in / not in these statuses
 *   overlapFrom, overlapTo       leave days touching this range ("YYYY-MM-DD")
 *   submittedSince               submitted on or after this instant
 */
export async function readAllLeaveRequests(filters = {}) {
  return readLeaveRequests("*", filters);
}

// Every column except proof_url, the base64 proof document (hundreds of KB a
// row; on 2026-10-29 the 4 live rows held 2.9 MB of proof and 1.3 KB of
// everything else).
const LEAVE_COLUMNS_WITHOUT_PROOF = "id,employee_id,employee_name,position,leave_type,start_date,end_date,reason,status,submitted_at,decided_at,updated_at,pay_status,branch_id,decided_by,decided_by_name,cancelled_at,cancelled_by_name,proof_path,proof_paths,half_day";

/**
 * readAllLeaveRequests without the proof document, for every caller that
 * does not show it: payroll, counts, overlap and duplicate checks, the
 * employee's own list. Same filters; the rows carry no proof_url key (rather
 * than an empty one, which would read as "no proof attached"). Only HR's
 * Leave Requests list (GET /api/hr/leave-requests) shows the proof.
 */
export async function readLeaveRequestsWithoutProof(filters = {}) {
  let rows;
  try {
    // Bereavement details (20261126030000), read when the columns exist.
    rows = await readLeaveRequests(`${LEAVE_COLUMNS_WITHOUT_PROOF},decision_reason,event_relationship,event_date`, filters);
  } catch (first) {
    if (!/event_(relationship|date)/.test(String(first?.message || ""))) throw first;
    return readLeaveRequestsWithoutProofBefore(filters);
  }
  return rows.map(({ proof_url: _proof, ...row }) => row);
}

async function readLeaveRequestsWithoutProofBefore(filters) {
  let rows;
  try {
    rows = await readLeaveRequests(`${LEAVE_COLUMNS_WITHOUT_PROOF},decision_reason`, filters);
  } catch (error) {
    // Before 20261106060000 the rejection reason column does not exist yet.
    if (!/decision_reason/.test(String(error?.message || ""))) throw error;
    rows = await readLeaveRequests(LEAVE_COLUMNS_WITHOUT_PROOF, filters);
  }
  return rows.map(({ proof_url: _proof, ...row }) => row);
}

async function readLeaveRequests(columns, {
  status, employeeId, branchId, id, statuses = null, excludeStatuses = null,
  overlapFrom = null, overlapTo = null, submittedSince = null,
} = {}) {
  const supabase = getAdminClient();
  const build = () => {
    let query = supabase
      .from("leave_requests")
      .select(columns)
      .order("submitted_at", { ascending: false })
      .order("id", { ascending: true });

    if (status) {
      query = query.eq("status", status);
    }
    if (Array.isArray(statuses)) query = query.in("status", statuses.length ? statuses : ["__none__"]);
    if (Array.isArray(excludeStatuses) && excludeStatuses.length) query = query.not("status", "in", `(${excludeStatuses.join(",")})`);
    if (employeeId) {
      query = query.eq("employee_id", employeeId);
    }
    if (branchId) {
      query = query.eq("branch_id", branchId);
    }
    if (id) {
      query = query.eq("id", id);
    }
    // Dates are "YYYY-MM-DD" text, so they compare in order.
    if (overlapTo) query = query.lte("start_date", overlapTo);
    if (overlapFrom) query = query.gte("end_date", overlapFrom);
    if (submittedSince) query = query.gte("submitted_at", submittedSince);
    return query;
  };

  const { data, error } = await fetchAllRows(build);

  if (error) throw new Error(error.message);

  return (data || []).map(normalizeLeaveRequest);
}

// ─── Insert ───────────────────────────────────────────────────────────────────

export async function insertLeaveRequest(newRequest) {
  const normalized = normalizeLeaveRequest(newRequest);
  const supabase = getAdminClient();

  // Cancellation fields are only ever written by cancelApprovedLeaveRequest().
  const { cancelled_at: _cancelledAt, cancelled_by_name: _cancelledByName, ...row } = normalized;
  const { error } = await supabase.from("leave_requests").insert(row);
  if (error) throw new Error(error.message);

  return normalized;
}

// ─── Update Status ────────────────────────────────────────────────────────────

/**
 * Decide a leave request.
 *
 * `fromStatuses` makes the decision conditional on the row still being in one
 * of those statuses when the UPDATE runs. Two reviewers deciding the same
 * request at once used to both succeed (the status was only checked in
 * JavaScript beforehand), the later write silently replacing the earlier
 * decision. Now the second one matches no row and gets `conflict: true`.
 *
 * `decidedBy` / `decidedByName` record who made the decision.
 */
// client: the decision's own client (remarkClient, Part H) so its remark is audited in the same transaction.
export async function updateLeaveRequestStatus(id, nextStatus, { fromStatuses, decidedBy, decidedByName, decisionReason, client = null } = {}) {
  const nowIso = new Date().toISOString();
  const supabase = getAdminClient();

  const lookupResult = await supabase
    .from("leave_requests")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (lookupResult.error) throw new Error(lookupResult.error.message);
  if (!lookupResult.data) return { found: false, conflict: false, request: null };

  const patch = { status: nextStatus, decided_at: nowIso, updated_at: nowIso };
  if (decidedBy !== undefined) patch.decided_by = decidedBy || null;
  if (decidedByName !== undefined) patch.decided_by_name = decidedByName || null;
  // HR's reason for a rejection (20261106060000), shown to the employee.
  if (decisionReason !== undefined) patch.decision_reason = decisionReason || null;

  let query = (client || supabase)
    .from("leave_requests")
    .update(patch)
    .eq("id", id);
  if (Array.isArray(fromStatuses) && fromStatuses.length) {
    query = query.in("status", fromStatuses);
  }

  const { data, error } = await query.select("id");

  if (error) throw new Error(error.message);
  if (!data || !data.length) {
    return { found: true, conflict: true, request: normalizeLeaveRequest(lookupResult.data) };
  }

  const updated = normalizeLeaveRequest({
    ...lookupResult.data,
    ...patch,
  });

  return { found: true, conflict: false, request: updated };
}

/**
 * Cancel an approved request. Conditional on it still being approved, like a
 * decision; the approver (decided_by) is kept and the canceller recorded
 * apart (20260928010000_leave_attendance_sync.sql). The database trigger then
 * releases its On Leave days.
 */
export async function cancelApprovedLeaveRequest(id, { cancelledBy, cancelledByName } = {}) {
  const nowIso = new Date().toISOString();
  const supabase = getAdminClient();

  const { data, error } = await supabase
    .from("leave_requests")
    .update({
      status: "cancelled",
      cancelled_at: nowIso,
      cancelled_by: cancelledBy || null,
      cancelled_by_name: cancelledByName || null,
      updated_at: nowIso,
    })
    .eq("id", id)
    .eq("status", "approved")
    .select("id");

  if (error) throw new Error(error.message);
  return { conflict: !data || !data.length };
}

/**
 * Bring the request's attendance days in step with it and report the covered
 * working days that already have a real tap (left as recorded, for HR to
 * resolve). The trigger on leave_requests already ran the sync; this repeats
 * it (it is idempotent) only to read the result. Null when the database
 * function is not there yet.
 */
export async function syncLeaveAttendance(id) {
  const supabase = getAdminClient();
  const { data, error } = await supabase.rpc("attendance_sync_leave", { p_leave_id: id });
  if (error) return null;
  return {
    marked: Number(data?.marked || 0),
    removed: Number(data?.removed || 0),
    conflicts: Array.isArray(data?.conflicts) ? data.conflicts : [],
  };
}

// ─── Leave Balance ────────────────────────────────────────────────────────────

// Only policy number in this file: the annual Leave-With-Pay days per employee
// when the Super Admin's setting (system_config payroll.leave_with_pay_days,
// 20261112020000) cannot be read. Was 15 until 2026-11-12.
export const DEFAULT_ANNUAL_LEAVE_WITH_PAY_DAYS = 6;
export const LEAVE_WITH_PAY_KEY = "leave_with_pay_days";

/** A valid yearly paid-leave setting (whole days, 0 to 30), or null. */
export function parseLeaveWithPayDays(value) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,2}$/.test(text)) return null;
  const n = Number(text);
  return n >= 0 && n <= 30 ? n : null;
}

/** Years before the setting existed keep the 15 days that applied then (past years are never recalculated). */
export function allotmentForYear(year, setting) {
  return Number(year) < 2026 ? 15 : setting;
}

/** The yearly Leave-With-Pay days from System Configuration (default 6). */
export async function readLeaveWithPayDays(supabase) {
  const result = await supabase.from("system_config").select("value").eq("section", "payroll").eq("key", LEAVE_WITH_PAY_KEY).maybeSingle();
  return parseLeaveWithPayDays(result.data?.value) ?? DEFAULT_ANNUAL_LEAVE_WITH_PAY_DAYS;
}

// Inclusive day count (one definition, client-safe, in split.js).
export { countLeaveDays };

/**
 * Find an already-approved leave request for the same employee whose date
 * range overlaps [startDate, endDate]. Without this check, two different
 * approved requests covering the same day both count that day in
 * summarizeLeaveBalance(), silently double-spending the annual allotment (or,
 * for Leave Without Pay, double-deducting the same day from payroll).
 */
export function findOverlappingApprovedLeave(requests, employeeId, startDate, endDate, excludeId = null) {
  return (requests || []).find((r) => {
    if (excludeId && r.id === excludeId) return false;
    if (r.status !== "approved") return false;
    if (!employeeId || r.employee_id !== employeeId) return false;
    return startDate <= (r.end_date || r.start_date) && (r.start_date || "") <= endDate;
  }) || null;
}

// Summarizes an employee's Leave With Pay / Without Pay balance from their
// approved leave requests only (pending/rejected requests don't count), for
// one leave year at a time — the allotment is annual, so a request approved
// in a prior year must not keep counting against this year's balance.
export function summarizeLeaveBalance(requests, employeeId, year = new Date().getFullYear(), allotment = DEFAULT_ANNUAL_LEAVE_WITH_PAY_DAYS) {
  const approved = requests.filter((r) => {
    if (r.status !== "approved") return false;
    if (employeeId && r.employee_id !== employeeId) return false;
    const requestYear = Number(String(r.start_date || "").slice(0, 4));
    return requestYear === year;
  });

  const withPayUsed = approved
    .filter((r) => r.pay_status === "with_pay")
    .reduce((sum, r) => sum + requestDays(r), 0);

  const withoutPayUsed = approved
    .filter((r) => r.pay_status === "without_pay")
    .reduce((sum, r) => sum + requestDays(r), 0);

  return {
    with_pay_allotment: allotment,
    with_pay_used: withPayUsed,
    with_pay_remaining: Math.max(0, allotment - withPayUsed),
    without_pay_used: withoutPayUsed,
  };
}

/**
 * Each employee's balance for `year` (approved leave of that calendar year),
 * { [employee_id]: { with_pay_allotment, with_pay_used, with_pay_remaining, without_pay_used } }.
 * For the approval screens (Leave Approval, Leave Recommendation).
 */
export async function leaveBalancesFor(employeeIds, year = Number(new Date().toISOString().slice(0, 4))) {
  const ids = [...new Set((employeeIds || []).filter(Boolean))];
  if (!ids.length) return {};
  // Per leave type, from the classification rules (20261121010000).
  return leaveBalances(getAdminClient(), ids, year);
}

/**
 * Right after a WITH-pay request is approved: re-check the employee's balance
 * on the server (decision 2026-11-12). Days past the paid days remaining
 * become leave WITHOUT pay: the approved row keeps the first days (with pay)
 * and a linked row (split_from) holds the rest, approved in the same action,
 * so payroll, attendance and Final Pay read pay_status per row as before.
 * No balance left: the row itself becomes without pay. Returns the split, or
 * null when it all fits. Only this just-approved request is changed.
 */
export async function applyBalanceSplit(id) {
  const supabase = getAdminClient();
  const found = await supabase.from("leave_requests").select("*").eq("id", id).maybeSingle();
  if (found.error) throw new Error(found.error.message);
  const row = found.data;
  if (!row || row.status !== "approved" || normalizeLeaveRequest(row).pay_status !== "with_pay") return null;
  // Statutory leave (maternity, paternity, …) is filed per event: no yearly credits to split against.
  if (!CREDIT_LEAVE_TYPES.includes(row.leave_type)) return null;
  const year = Number(String(row.start_date).slice(0, 4));
  const others = (await readLeaveRequestsWithoutProof({ employeeId: row.employee_id, status: "approved" })).filter((r) => r.id !== id);
  // The credits of THIS leave type (leave_credit_rules, 20261121010000).
  const all = await leaveBalances(supabase, [row.employee_id], year, { requests: others });
  const balance = { with_pay_remaining: all[row.employee_id]?.by_type?.[row.leave_type]?.remaining ?? 0 };
  const split = splitForBalance(row, balance.with_pay_remaining);
  if (!split.without_pay_days) return null;
  const now = new Date().toISOString();
  if (!split.with_pay_days) {
    const all = await supabase.from("leave_requests").update({ pay_status: "without_pay", updated_at: now }).eq("id", id);
    if (all.error) throw new Error(all.error.message);
    return { ...split, text: describeSplit(split), remaining_before: balance.with_pay_remaining };
  }
  const { id: _id, created_at: _c, updated_at: _u, cancelled_at: _ca, cancelled_by: _cb, cancelled_by_name: _cn, ...copy } = row;
  const rest = { ...copy, id: crypto.randomUUID(), start_date: split.without_pay_start, end_date: row.end_date, pay_status: "without_pay", split_from: id, updated_at: now };
  const cut = await supabase.from("leave_requests").update({ end_date: split.with_pay_end, updated_at: now }).eq("id", id);
  if (cut.error) throw new Error(cut.error.message);
  const added = await supabase.from("leave_requests").insert(rest).select("id").maybeSingle();
  if (added.error) {
    // Put the request back whole rather than lose its last days.
    await supabase.from("leave_requests").update({ end_date: row.end_date, updated_at: now }).eq("id", id);
    throw new Error(added.error.message);
  }
  return { ...split, text: describeSplit(split), remaining_before: balance.with_pay_remaining, without_pay_id: added.data?.id || null };
}
