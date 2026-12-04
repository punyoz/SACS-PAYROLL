import { logLeaveRecommendation } from "@/lib/automation/leave-recommendations";
import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { sanitizeError } from "@/lib/api-error";
import {
  readLeaveRequestsWithoutProof,
  insertLeaveRequest,
  normalizeLeaveRequest,
} from "@/lib/leave-requests/store";
import { createClient } from "@supabase/supabase-js";
import { requirePermission, resolveTargetUserId, denyForeignBranch } from "@/lib/rbac/guard";
import { SCOPE_SELF } from "@/lib/rbac/permissions";
import { LEAVE_PROOF_BUCKET, checkProofs, proofsFromBody, uploadProofs } from "@/lib/leave-requests/proof";
import { LEAVE_ADVANCE_MESSAGE, SICK_LEAVE, SICK_LEAVE_MESSAGE, earliestLeaveStart, earliestStartFor, meetsAdvanceRule } from "@/lib/leave-requests/advance-rule";
import { manilaDateKey } from "@/lib/payroll/periods";
import { hrAccountIds, notify } from "@/lib/branch-requests-server";
import { getServiceClient } from "@/lib/supabase/admin";
import { REASON_MAX } from "@/lib/input-limits";
import { otherActiveHrIds, recordFallback } from "@/lib/rbac/routing";
import { leaveBalances, loadStatutoryLeaves } from "@/lib/employees/classification-server";
import { BEREAVEMENT_LEAVE, bereavementRefusal, leavePoolText, statutoryRefusal } from "@/lib/employees/classification";
import { readRequestSettings } from "@/lib/overtime-requests/rules";
import { countLeaveDays } from "@/lib/leave-requests/split";
import { conversionPreviewFor } from "@/lib/payroll/leave-conversion-server";

/** Sex and civil status from the account (what statutory leave depends on). */
async function personOf(employeeId) {
  const user = await getServiceClient().auth.admin.getUserById(employeeId);
  const meta = user.data?.user?.user_metadata || {};
  return { sex: meta.sex || "", civil_status: meta.civil_status || "" };
}

/** Earlier filings of a statutory leave that count as events (pending or approved, not the split-off part). */
const eventsOf = (requests, leaveType) => requests.filter((r) => r.leave_type === leaveType && !r.split_from
  && ["pending_admin", "pending_accountant", "approved"].includes(r.status)).length;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The branch an employee is assigned to now (profiles is authoritative). */
async function currentBranchOf(employeeId) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.");
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await supabase.from("profiles").select("branch_id").eq("id", employeeId).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.branch_id || null;
}

export async function GET(request) {
  try {
    const guard = await requirePermission(request, "leave_approval", "read");
    if (guard.denied) return guard.denied;

    const url = new URL(request.url);

    // Requests are matched on the account id alone. They used to match on id
    // OR employee name, so two employees who share a name saw each other's
    // leave -- reasons, dates and medical proof documents included.
    const employeeId = resolveTargetUserId(guard, url.searchParams.get("employee_id"));
    if (!employeeId || !UUID_PATTERN.test(employeeId)) {
      return NextResponse.json({ requests: [] });
    }

    // A branch-scoped reviewer (Admin) may only look inside its own branch.
    // Previously any employee_id was accepted, whichever branch it was in.
    if (guard.scope !== SCOPE_SELF && !guard.branchExempt) {
      const foreign = denyForeignBranch(guard, await currentBranchOf(employeeId));
      if (foreign) return foreign;
    }

    const requests = await readLeaveRequestsWithoutProof({ employeeId });

    // Per leave type, from the classification rules (20261121010000).
    const year = Number(new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 4));
    const balance = (await leaveBalances(getServiceClient(), [employeeId], year, { requests }))[employeeId] || null;
    // The statutory leaves this person may file now (maternity, paternity, …).
    if (balance) {
      const person = await personOf(employeeId);
      balance.statutory = (await loadStatutoryLeaves(getServiceClient())).filter((t) => t.enabled).map((t) => {
        const used = eventsOf(requests, t.leave_type);
        return { leave_type: t.leave_type, days: Number(t.days), basis: t.basis, note: t.note, max_events: t.max_events, used,
          source: t.source || "statutory", pool_text: leavePoolText(t),
          refusal: statutoryRefusal(t, person, { days: 0, priorEvents: used }) };
      });
      // Maternity / paternity depend on sex and civil status: say so when HR has not filled them in (2026-11-26).
      balance.statutory_needs_profile = !person.sex || !person.civil_status;
    }

    // Leave conversion preview (2026-11-26): the same calculation the Dec 16–31 payslip uses.
    if (balance) balance.conversion = await conversionPreviewFor(getServiceClient(), employeeId, balance);

    // The half-day filing window (the requests' settings), for the form's words.
    const settings = await readRequestSettings(getServiceClient());
    const filing = { file_days_before: settings.file_days_before, late_filing_days_after: settings.late_filing_days_after };
    return NextResponse.json({ requests, balance, filing });
  } catch (error) {
    return NextResponse.json({ error: sanitizeError(error) }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const guard = await requirePermission(request, "leave_approval", "create");
    if (guard.denied) return guard.denied;

    const body = await request.json();

    // Whose request this is comes from the signed session, not the body, so a
    // caller cannot file (or later cancel) leave in a colleague's name.
    const employeeId = resolveTargetUserId(guard, body.employee_id);
    // leave_requests.employee_id is the account's user id (a UUID, with a
    // foreign key to profiles -- 20260926100000_schema_tidy_up.sql), never an
    // employee code.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(employeeId)) {
      return NextResponse.json({ error: "Leave can only be filed for an employee account." }, { status: 400 });
    }
    const employeeName = guard.scope === SCOPE_SELF
      ? String(guard.session?.full_name || "").trim()
      : String(body.employee_name || "").trim();
    const position = String(body.position || "Employee").trim();
    const leaveType = String(body.leave_type || "").trim();
    const payStatus = String(body.pay_status || "with_pay").trim().toLowerCase() === "without_pay"
      ? "without_pay"
      : "with_pay";
    const startDate = String(body.start_date || "").trim();
    // A half day (Part B, 2026-11-22): AM or PM of one day; the end is the start.
    const halfDay = body.half_day === "AM" || body.half_day === "PM" ? body.half_day : null;
    // Bereavement only: whose death and when (2026-11-26).
    const eventRelationship = leaveType === BEREAVEMENT_LEAVE ? String(body.event_relationship || "") : null;
    const eventDate = leaveType === BEREAVEMENT_LEAVE ? String(body.event_date || "").slice(0, 10) : null;
    if (body.half_day && !halfDay) return NextResponse.json({ error: "Choose the morning (AM) or the afternoon (PM)." }, { status: 400 });
    const endDate = halfDay ? startDate : String(body.end_date || "").trim();
    const reason = String(body.reason || "").trim();
    // Only a PDF / PNG / JPEG data URL under 2 MB, the shape the portal
    // itself sends. It used to be stored exactly as sent, and the proof
    // viewer put it straight into HR's page -- a stored XSS any employee
    // could plant (src/lib/leave-requests/proof.js).
    // Stored as files in the private leave-proofs bucket, not in the row
    // (20261105030000). Each file's real type must match what it claims to be.
    // Required for every leave, filed by the employee or by HR for them (2026-12-04).
    const proofs = checkProofs(proofsFromBody(body, "proof_url"));
    if (!proofs.ok) {
      return NextResponse.json({ error: proofs.error, code: "proof_required" }, { status: 400 });
    }

    if (!employeeName || !leaveType || !startDate || !endDate || !reason) {
      return NextResponse.json(
        { error: "employee_name, leave_type, start_date, end_date, and reason are required." },
        { status: 400 },
      );
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return NextResponse.json({ error: "Dates must be in YYYY-MM-DD format." }, { status: 400 });
    }
    if (leaveType.length > 64) {
      return NextResponse.json({ error: "Leave type is too long." }, { status: 400 });
    }
    if (reason.length > REASON_MAX) {
      return NextResponse.json({ error: `The reason can be at most ${REASON_MAX} characters.` }, { status: 400 });
    }

    if (startDate > endDate) {
      return NextResponse.json(
        { error: "start_date must not be after end_date." },
        { status: 400 },
      );
    }

    // At least 7 days ahead of the submission date (Manila), whatever the
    // browser allowed (src/lib/leave-requests/advance-rule.js).
    const submittedAt = new Date();
    // A half day follows the requests' filing window (Part B settings: at least 1 day
    // before, late filing up to 2 days after); a whole-day leave keeps the 7-day rule.
    let lateFiling = false;
    const daysAhead = Math.round((Date.parse(`${startDate}T00:00:00Z`) - Date.parse(`${manilaDateKey(submittedAt)}T00:00:00Z`)) / 864e5);
    if (leaveType === SICK_LEAVE) {
      // Sick leave (2026-12-04), whole or half day: on or after the sick day, up to 3 days after it; never earlier.
      if (startDate < earliestStartFor(SICK_LEAVE, manilaDateKey(submittedAt))) {
        return NextResponse.json({ error: SICK_LEAVE_MESSAGE, code: "sick_leave_window", earliest_start: earliestStartFor(SICK_LEAVE, manilaDateKey(submittedAt)) }, { status: 400 });
      }
    } else if (halfDay) {
      const settings = await readRequestSettings(getServiceClient());
      const days = daysAhead;
      if (days < settings.file_days_before) {
        if (days < -settings.late_filing_days_after) {
          return NextResponse.json({ error: `A half day is filed at least ${settings.file_days_before} day${settings.file_days_before === 1 ? "" : "s"} before, or up to ${settings.late_filing_days_after} days after as a late filing. ${startDate} is past that.` }, { status: 400 });
        }
        lateFiling = true;
      }
    } else if (leaveType === BEREAVEMENT_LEAVE) {
      // Bereavement (school policy, 2026-11-26): not filed 7 days ahead; the date of death decides.
      const refused = bereavementRefusal({ relationship: eventRelationship, eventDate, startDate, today: manilaDateKey(submittedAt) });
      if (refused) return NextResponse.json({ error: refused, code: "bereavement_details" }, { status: 400 });
    } else if (!meetsAdvanceRule(startDate, submittedAt)) {
      return NextResponse.json(
        { error: LEAVE_ADVANCE_MESSAGE, code: "leave_advance_notice", earliest_start: earliestLeaveStart(manilaDateKey(submittedAt)) },
        { status: 400 },
      );
    }

    const allRequests = await readLeaveRequestsWithoutProof({ employeeId });
    const hasDuplicatePending = allRequests.some((row) => {
      const isSameEmployee = employeeId
        ? row.employee_id === employeeId
        : row.employee_name.toLowerCase() === employeeName.toLowerCase();

      if (!isSameEmployee) return false;
      if (row.status === "pending_accountant" || row.status === "pending_admin") {
        return row.leave_type === leaveType && row.start_date === startDate && row.end_date === endDate;
      }
      return false;
    });

    if (hasDuplicatePending) {
      return NextResponse.json(
        { error: "This leave request is already submitted and awaiting approval." },
        { status: 409 },
      );
    }

    // Overlapping dates (fix 2026-11-05): HR can never approve a request that
    // overlaps an approved one (hr/leave-requests), so one filed over another
    // pending or approved leave only sat in HR's queue. Refused here instead,
    // whatever the leave type or pay status.
    const overlapping = allRequests.find((row) => {
      const isSameEmployee = employeeId
        ? row.employee_id === employeeId
        : String(row.employee_name || "").toLowerCase() === employeeName.toLowerCase();
      if (!isSameEmployee) return false;
      if (!["pending_accountant", "pending_admin", "approved"].includes(row.status)) return false;
      return startDate <= (row.end_date || row.start_date) && (row.start_date || "") <= endDate;
    });
    if (overlapping) {
      const state = overlapping.status === "approved" ? "an approved" : "a pending";
      return NextResponse.json(
        {
          error: `These dates overlap ${state} leave request (${overlapping.start_date} to ${overlapping.end_date || overlapping.start_date}). Cancel or change that one first.`,
          code: "leave_overlap",
        },
        { status: 409 },
      );
    }

    // Half-day leave WITH pay uses 0.5 credit and is refused without it (Part B);
    // "without pay" is deducted at the half-day rate.
    if (halfDay && payStatus === "with_pay") {
      const balance = (await leaveBalances(getServiceClient(), [employeeId], Number(startDate.slice(0, 4))))[employeeId];
      const left = balance?.by_type?.[leaveType]?.remaining;
      if (left !== undefined && left < 0.5) {
        return NextResponse.json({ error: `Not enough ${leaveType} left for a half day with pay (${left} day${left === 1 ? "" : "s"} left). File it without pay instead.`, code: "half_day_no_credit" }, { status: 400 });
      }
    }

    // Statutory leave (maternity, paternity, …): filed per event, only when eligible (Part A).
    const statutory = (await loadStatutoryLeaves(getServiceClient())).find((t) => t.leave_type === leaveType);
    if (statutory) {
      const refusal = statutoryRefusal(statutory, await personOf(employeeId), {
        days: countLeaveDays(startDate, endDate), priorEvents: eventsOf(allRequests, leaveType),
      });
      if (refusal) return NextResponse.json({ error: refusal, code: "statutory_leave_refused" }, { status: 400 });
    }

    // The submission date and time the 7-day rule was checked against.
    const nowIso = submittedAt.toISOString();

    const uploaded = await uploadProofs(getServiceClient(), employeeId, proofs.files);
    if (uploaded.error) return NextResponse.json({ error: uploaded.error }, { status: 500 });
    const proofPath = uploaded.paths[0];

    const newRequest = normalizeLeaveRequest({
      id: crypto.randomUUID(),
      employee_id: employeeId,
      employee_name: employeeName,
      position,
      leave_type: leaveType,
      pay_status: payStatus,
      start_date: startDate,
      end_date: endDate,
      half_day: halfDay,
      ...(leaveType === BEREAVEMENT_LEAVE ? { event_relationship: eventRelationship, event_date: eventDate } : {}),
      reason: lateFiling ? `${reason} (Late filing)` : reason,
      proof_url: "",
      proof_path: proofPath,
      proof_paths: uploaded.paths,
      status: "pending_admin",
      submitted_at: nowIso,
      decided_at: null,
      updated_at: nowIso,
    });

    let saved;
    try {
      saved = await insertLeaveRequest(newRequest);
    } catch (error) {
      // No request, no file: remove the upload rather than leave an orphan.
      await getServiceClient().storage.from(LEAVE_PROOF_BUCKET).remove(uploaded.paths).catch(() => {});
      throw error;
    }
    // HR's bell (2026-10-20 audit): a new request is waiting for a decision.
    // Never the requester's own bell (an HR filing their own leave); when no
    // OTHER HR is active it goes to the Super Admin (fallback, 2026-11-09).
    try {
      const supabase = getServiceClient();
      const deciders = (await hrAccountIds(supabase)).filter((id) => id !== employeeId);
      const ownerRole = (await supabase.from("profiles").select("role").eq("id", employeeId).maybeSingle()).data?.role;
      if (ownerRole === "hr" && !(await otherActiveHrIds(supabase, employeeId)).length) {
        await recordFallback(supabase, { actor: guard, ownerId: employeeId, ownerName: employeeName, itemType: "leave_request", itemId: saved?.id, what: "leave request" });
      } else {
        await notify(supabase, deciders, {
          kind: "leave_filed",
          title: `Leave request · ${employeeName || "Employee"}`,
          body: `${leaveType}, ${startDate} to ${endDate}. Waiting for HR's decision.`,
          link_page: "hr-leaves",
        });
      }
    } catch { /* the request is saved either way */ }
    // Part E step 4: the system fills the branch Admin's recommendation (never fails the filing).
    if (saved?.id) await logLeaveRecommendation(getServiceClient(), { ...saved, employee_id: saved.employee_id || newRequest.employee_id }).catch(() => null);
    return NextResponse.json({ success: true, request: saved }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: sanitizeError(error) }, { status: 500 });
  }
}

/**
 * PATCH { id, action: "cancel" } — the requester cancels their OWN request
 * while it still waits for a decision (2026-11-09 Part B). A decided request
 * is HR's to cancel (/api/hr/leave-requests).
 */
export async function PATCH(request) {
  try {
    const guard = await requirePermission(request, "leave_approval", "create");
    if (guard.denied) return guard.denied;
    const body = await request.json().catch(() => ({}));
    const id = String(body.id || "").trim();
    if (String(body.action || "") !== "cancel" || !UUID_PATTERN.test(id)) {
      return NextResponse.json({ error: "Send { id, action: \"cancel\" }." }, { status: 400 });
    }
    const supabase = getServiceClient();
    const current = (await supabase.from("leave_requests").select("id,employee_id,status,leave_type,start_date,end_date").eq("id", id).maybeSingle()).data;
    // Only one's own request: another person's is "not found", never confirmed.
    if (!current || current.employee_id !== guard.userId) return NextResponse.json({ error: "Leave request not found." }, { status: 404 });
    if (!["pending_admin", "pending_accountant"].includes(current.status)) {
      return NextResponse.json({ error: "Only a request still waiting for a decision can be cancelled here.", code: "not_pending" }, { status: 409 });
    }
    const nowIso = new Date().toISOString();
    const updated = await supabase.from("leave_requests")
      .update({ status: "cancelled", cancelled_at: nowIso, cancelled_by: guard.userId, cancelled_by_name: String(guard.session?.full_name || guard.session?.email || ""), updated_at: nowIso })
      .eq("id", id).in("status", ["pending_admin", "pending_accountant"]).select("*").maybeSingle();
    if (updated.error) return NextResponse.json({ error: sanitizeError(updated.error) }, { status: 400 });
    if (!updated.data) return NextResponse.json({ error: "This request was decided meanwhile. Refresh to see it." }, { status: 409 });
    await supabase.from("hr_queue_claims").delete().eq("item_type", "leave_request").eq("item_id", id);
    return NextResponse.json({ success: true, request: normalizeLeaveRequest(updated.data) });
  } catch (error) {
    return NextResponse.json({ error: sanitizeError(error) }, { status: 500 });
  }
}
