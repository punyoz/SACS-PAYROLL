import { afterLeaveDecision, recommendationsFor } from "@/lib/automation/leave-recommendations";
import { NextResponse } from "next/server";
import {
  readAllLeaveRequests,
  readLeaveRequestsWithoutProof,
  updateLeaveRequestStatus,
  applyBalanceSplit,
  leaveBalancesFor,
  findOverlappingApprovedLeave,
  cancelApprovedLeaveRequest,
  syncLeaveAttendance,
} from "@/lib/leave-requests/store";
import { sanitizeError } from "@/lib/api-error";
import { proofPathsOf } from "@/lib/leave-requests/proof";
import { REASON_MAX } from "@/lib/input-limits";
import { appendAuditLog } from "@/lib/audit/store";
import { remarkClient, resolveRemark } from "@/lib/remarks/presets";
import { requirePermission, denyForeignBranch, denySelfScopeList } from "@/lib/rbac/guard";
import { manilaDateKey } from "@/lib/payroll/periods";
import { notify, notifyEndorsers } from "@/lib/branch-requests-server";
import { getServiceClient as getAdminClient } from "@/lib/supabase/admin";
import { claimView, claimsFor, refuseClaimedByOther, refuseOwnItem, routingErrorResponse } from "@/lib/rbac/routing";
import { rangeLabel } from "@/lib/date-label";

export async function GET(request) {
  try {
    const guard = await requirePermission(request, "leave_approval", "read");
    if (guard.denied) return guard.denied;
    // Employees (own records only) never list colleagues here.
    const selfDenied = denySelfScopeList(guard);
    if (selfDenied) return selfDenied;

    const url = new URL(request.url);
    const status = String(url.searchParams.get("status") || "pending").trim().toLowerCase();

    // Narrowed in the query itself for a branch-scoped caller, instead of
    // downloading every branch's requests (and their proof documents) first.
    // Every pending request, however old, and the decided ones of the last
    // 12 months (all of them at once was every request ever filed; past
    // 1,000 the oldest pending ones vanished from this queue).
    // pending_accountant is a legacy status from before Leave Approval moved to HR —
    // treat it the same as pending_admin so any request stuck in that state (submitted
    // before this fix) still surfaces here instead of being invisible.
    const PENDING = ["pending_admin", "pending_accountant"];
    const scope = guard.branchExempt ? {} : { branchId: guard.branchId };
    const since = new Date(Date.now() - 366 * 86400000).toISOString();
    // A stored proof (20261105030000) is not sent with the list: the page asks
    // GET /api/hr/leave-requests/proof?id= for it when HR clicks View. The
    // list only says there is one. Older requests still carry proof_url.
    const withProofFlag = ({ proof_path: proofPath, proof_paths: proofPaths, ...row }) => ({
      ...row, has_stored_proof: Boolean(proofPath), proof_count: proofPathsOf({ proof_path: proofPath, proof_paths: proofPaths }).length,
    });
    const [pending, history] = (await Promise.all([
      readAllLeaveRequests({ ...scope, statuses: PENDING }),
      status === "pending" ? [] : readAllLeaveRequests({ ...scope, excludeStatuses: PENDING, submittedSince: since }),
    ])).map((rows) => rows.map(withProofFlag));
    // The viewer's own requests never appear in their queue (2026-11-09):
    // another HR, or the Super Admin as the fallback, decides them.
    const notMine = (row) => row.employee_id !== guard.userId;
    const supabase = getAdminClient();
    const claims = await claimsFor(supabase, "leave_request", pending.map((r) => r.id));
    const withClaim = (row) => ({ ...row, claim: claimView(claims.get(row.id), guard) });
    pending.splice(0, pending.length, ...pending.filter(notMine).map(withClaim));
    history.splice(0, history.length, ...history.filter(notMine));
    const allRequests = [...pending, ...history];

    let requests;
    if (status === "all") {
      requests = allRequests;
    } else if (status === "history") {
      requests = history;
    } else if (status === "pending") {
      requests = pending;
    } else {
      requests = allRequests.filter((r) => r.status === status);
    }

    // Part E step 4: the system's recommendation (and the Admin's check) on each request.
    // 2026-11-24: on the pending list too (HR's page reads it; it had none, so HR never saw the recommendation).
    const recs = await recommendationsFor(getAdminClient(), [...new Set([...requests, ...pending].map((r) => r.id))]);
    const withRec = (r) => ({ ...r, system_recommendation: recs.get(String(r.id)) || null });
    requests = requests.map(withRec);
    return NextResponse.json({
      requests,
      // Read-only paid-leave balance of the people waiting (2026-11-12).
      balances: await leaveBalancesFor(pending.map((r) => r.employee_id)),
      pending_requests: pending.map(withRec),
      history_requests: history,
      generated_at: new Date().toISOString(),
    });
  } catch (error) {
    return NextResponse.json({ error: sanitizeError(error) }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const guard = await requirePermission(request, "leave_approval", "update");
    if (guard.denied) return guard.denied;

    const body = await request.json();
    const id = String(body.id || "").trim();
    const action = String(body.action || "").trim().toLowerCase();

    if (!id) return NextResponse.json({ error: "id is required." }, { status: 400 });
    if (action !== "approve" && action !== "reject" && action !== "cancel") {
      return NextResponse.json({ error: "action must be approve, reject or cancel." }, { status: 400 });
    }

    const [current] = await readLeaveRequestsWithoutProof({ id });

    if (!current) {
      return NextResponse.json({ error: "Leave request not found." }, { status: 404 });
    }

    const foreignBranch = denyForeignBranch(guard, current.branch_id);
    if (foreignBranch) return foreignBranch;

    const deciderName = String(guard.session?.full_name || guard.session?.email || "").trim();

    // Nobody decides or cancels their own leave (2026-11-09); the database
    // refuses it too (leave_requests_decision_guard). An item another HR
    // claimed is theirs until released or expired (the shared HR queue).
    if (current.employee_id === guard.userId) {
      return refuseOwnItem(guard, { module: "leave", entityType: "leave_request", entityId: id, what: "leave request" });
    }
    const claimed = await refuseClaimedByOther(getAdminClient(), guard, "leave_request", id);
    if (claimed) return claimed;

    // A rejection needs a reason the employee sees (decision 2026-11-06), as a
    // payroll rejection does: 5-500 characters.
    // Part H: a preset remark (or "Other"); its code + text are audited with the decision itself.
    const remark = action === "cancel" ? null : await resolveRemark(getAdminClient(), body.remark, { decision: action, entityType: "leave_request", fallbackText: body.reason });
    if (remark?.error) return NextResponse.json({ error: remark.error, code: "remark_invalid" }, { status: 400 });
    const rejectReason = String(remark?.text || body.reason || "").trim().replace(/\s+/g, " ");
    if (action === "reject") {
      if (rejectReason.length < 5) {
        return NextResponse.json({ error: "Write the reason for rejecting (at least 5 characters). The employee sees it.", code: "reason_required" }, { status: 400 });
      }
      if (rejectReason.length > REASON_MAX) {
        return NextResponse.json({ error: `The reason can be at most ${REASON_MAX} characters.`, code: "reason_too_long" }, { status: 400 });
      }
    }

    // Cancelling approved leave releases its On Leave days (the database
    // trigger archives them), so the employee can tap on those days again.
    // Only while the leave is not over: past leave days may already be paid.
    if (action === "cancel") {
      if (current.status !== "approved") {
        return NextResponse.json({ error: "Only an approved leave request can be cancelled." }, { status: 409 });
      }
      if ((current.end_date || current.start_date) < manilaDateKey()) {
        return NextResponse.json({ error: "This leave has already ended and can no longer be cancelled." }, { status: 409 });
      }
      const cancelled = await cancelApprovedLeaveRequest(id, {
        cancelledBy: guard.userId || null,
        cancelledByName: deciderName || null,
      });
      if (cancelled.conflict) {
        return NextResponse.json(
          { error: "This leave request was already changed by someone else. Refresh to see its current status." },
          { status: 409 },
        );
      }
      const sync = await syncLeaveAttendance(id);
      // Its open substitution proposals go too (2026-11-24).
      await afterLeaveDecision(getAdminClient(), current, "cancel");

      await appendAuditLog({
        actor: guard,
        module: "leave",
        action: "cancel",
        entity_type: "leave_request",
        entity_id: id,
        branch_id: current.branch_id || null,
        description: `Approved leave for ${current.employee_name} (${current.start_date} to ${current.end_date}) cancelled.`,
        status: "success",
        source: "api",
        metadata: {
          employee_id: current.employee_id,
          leave_type: current.leave_type,
          pay_status: current.pay_status,
          start_date: current.start_date,
          end_date: current.end_date,
          previous_status: current.status,
        },
      });

      try {
        await notify(getAdminClient(), [current.employee_id], {
          kind: "leave_cancelled",
          title: "Your approved leave was cancelled",
          body: `${current.leave_type || "Leave"}, ${rangeLabel(current.start_date, current.end_date)}${deciderName ? ` · ${deciderName}` : ""}`,
          link_page: "emp-leave",
        });
      } catch { /* never fails the cancellation */ }

      return NextResponse.json({ success: true, new_status: "cancelled", attendance: sync });
    }

    if (current.status !== "pending_admin" && current.status !== "pending_accountant") {
      return NextResponse.json(
        { error: `Cannot ${action} a leave request with status: ${current.status}.` },
        { status: 409 },
      );
    }

    if (action === "approve") {
      // Only this employee's approved requests can overlap.
      const employeeApproved = current.employee_id
        ? await readLeaveRequestsWithoutProof({ employeeId: current.employee_id, status: "approved" })
        : [];
      const overlap = findOverlappingApprovedLeave(
        employeeApproved,
        current.employee_id,
        current.start_date,
        current.end_date,
        current.id,
      );
      if (overlap) {
        return NextResponse.json(
          {
            error: `This request overlaps an already-approved leave request (${overlap.start_date} to ${overlap.end_date}). Reject or resolve that one first.`,
          },
          { status: 409 },
        );
      }
    }

    const newStatus = action === "approve" ? "approved" : "rejected";
    // Conditional on the request still being pending, so two reviewers
    // deciding it at once cannot both win; records who decided.
    const result = await updateLeaveRequestStatus(id, newStatus, {
      fromStatuses: ["pending_admin", "pending_accountant"],
      decidedBy: guard.userId || null,
      decidedByName: deciderName || null,
      ...(action === "reject" ? { decisionReason: rejectReason } : {}),
      client: remarkClient(remark, { decision: action, entityType: "leave_request", module: "leave", table: "leave_requests", ids: [id], actor: guard }),
    });
    // The decision is made: the item leaves the shared queue (its claim goes).
    if (!result.conflict) await getAdminClient().from("hr_queue_claims").delete().eq("item_type", "leave_request").eq("item_id", id);
    // Part E step 4: the system's recommendation closes; an approval is logged (and a teacher's substitutes proposed).
    if (!result.conflict) await afterLeaveDecision(getAdminClient(), current, action);
    if (result.conflict) {
      return NextResponse.json(
        { error: "This leave request was already decided by someone else. Refresh to see its current status." },
        { status: 409 },
      );
    }

    // Over the yearly paid balance: the extra days become without pay (re-checked here, at approval).
    const split = action === "approve" ? await applyBalanceSplit(id) : null;
    const splitText = split ? ` · ${split.text} (over the leave credits)` : "";

    // The branch Admin who recommended it learns HR's decision (2026-10-20).
    await notifyEndorsers(getAdminClient(), "leave_endorsement", id, {
      title: `Leave ${newStatus === "approved" ? "approved" : "rejected"} by HR · ${current.employee_name}`,
      body: `${current.leave_type || "Leave"}, ${rangeLabel(current.start_date, current.end_date)}${deciderName ? ` · ${deciderName}` : ""}${action === "reject" ? ` · Reason: ${rejectReason}` : ""}`,
    }).catch(() => 0);

    // The employee's bell (2026-10-20 audit): HR's decision on their request.
    try {
      await notify(getAdminClient(), [current.employee_id], {
        kind: `leave_${newStatus}`,
        title: `Your leave was ${newStatus}`,
        body: `${current.leave_type || "Leave"}, ${rangeLabel(current.start_date, current.end_date)}${splitText}${deciderName ? ` · ${deciderName}` : ""}${action === "reject" ? ` · Reason: ${rejectReason}` : ""}`,
        link_page: "emp-leave",
      });
    } catch { /* never fails the decision */ }

    // Leave decides paid versus unpaid days, so every decision is audited.
    await appendAuditLog({
      actor: guard,
      module: "leave",
      action: action === "approve" ? "approve" : "reject",
      entity_type: "leave_request",
      entity_id: id,
      branch_id: current.branch_id || null,
      description: `Leave request for ${current.employee_name} (${rangeLabel(current.start_date, current.end_date)}, ${current.pay_status === "without_pay" ? "without pay" : "with pay"}) ${newStatus}.${split ? ` Over the paid leave balance (${split.remaining_before} day${split.remaining_before === 1 ? "" : "s"} left): ${split.text}.` : ""}`,
      status: "success",
      source: "api",
      metadata: {
        employee_id: current.employee_id,
        leave_type: current.leave_type,
        pay_status: current.pay_status,
        start_date: current.start_date,
        end_date: current.end_date,
        previous_status: current.status,
        ...(split ? { split } : {}),
        ...(action === "reject" ? { reason: rejectReason } : {}),
      },
    });

    // Approval wrote the On Leave days (database trigger). Days that already
    // have a real tap were left as recorded; HR is told so it can resolve them.
    const sync = action === "approve" ? await syncLeaveAttendance(id) : null;
    if (split?.without_pay_id) await syncLeaveAttendance(split.without_pay_id);

    return NextResponse.json({
      success: true,
      new_status: newStatus,
      split,
      attendance: sync,
      attendance_conflicts: sync?.conflicts || [],
    });
  } catch (error) {
    const routed = routingErrorResponse(error);
    if (routed) return routed;
    return NextResponse.json({ error: sanitizeError(error) }, { status: 500 });
  }
}
