import { NextResponse } from "next/server";
import { sanitizeError } from "@/lib/api-error";
import { readLeaveRequestsWithoutProof } from "@/lib/leave-requests/store";
import { LEAVE_PROOF_BUCKET, proofMimeOfPath, proofPathsOf } from "@/lib/leave-requests/proof";
import { requirePermission } from "@/lib/rbac/guard";
import { getServiceClient } from "@/lib/supabase/admin";

/**
 * GET /api/hr/leave-requests/proof?id=<request id>[&type=leave|overtime|correction][&n=<file index>]
 *   { proof_url: "data:<type>;base64,...", count, index }
 *
 * One request's proof document from the private leave-proofs bucket
 * (20261105030000), fetched only when the reviewer clicks View, instead of
 * every proof travelling with the list. A request may carry several files
 * (proof_paths, 20261204010000): `n` picks one (0 first), `count` says how many.
 *
 * Proofs are private (panel revision 2026-12-04): HR, the Super Admin (the
 * fallback approver of an HR's own request) and the employee who filed it.
 * Admin and Accountant accounts are refused. Returned as a data URL so the
 * proof viewer (src/components/portal/proof-viewer.jsx) shows it the way it
 * showed the older, inline proofs; the bucket is never exposed to the browser.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const TABLES = {
  overtime: ["overtime_requests", "id,employee_id,proof_paths"],
  correction: ["attendance_corrections", "id,employee_id,attachment_path,proof_paths"],
};

export async function GET(request) {
  try {
    const guard = await requirePermission(request, "dashboard", "read");
    if (guard.denied) return guard.denied;

    const params = new URL(request.url).searchParams;
    const id = String(params.get("id") || "").trim();
    const type = String(params.get("type") || "leave");
    const index = Math.max(0, Number.parseInt(params.get("n") || "0", 10) || 0);
    if (!UUID.test(id)) return json({ error: "A request id is required." }, 400);
    if (type !== "leave" && !TABLES[type]) return json({ error: "Unknown request type." }, 400);

    let row;
    if (type === "leave") {
      [row] = await readLeaveRequestsWithoutProof({ id });
    } else {
      const [table, columns] = TABLES[type];
      const result = await getServiceClient().from(table).select(columns).eq("id", id).maybeSingle();
      if (result.error) throw new Error(result.error.message);
      row = result.data;
    }
    if (!row) return json({ error: "Request not found." }, 404);

    const reviewer = guard.role === "hr" || guard.role === "super_admin";
    if (!reviewer && String(row.employee_id) !== String(guard.userId)) {
      return json({ error: "Proof documents are seen only by HR, the Super Admin and the employee who filed them." }, 403);
    }

    const paths = proofPathsOf(row);
    const path = paths[index];
    const mime = proofMimeOfPath(path);
    if (!path || !mime) return json({ error: "No proof document attached to this request." }, 404);

    const download = await getServiceClient().storage.from(LEAVE_PROOF_BUCKET).download(path);
    if (download.error || !download.data) throw new Error(download.error?.message || "The proof document could not be read.");
    const bytes = Buffer.from(await download.data.arrayBuffer());
    return json({ proof_url: `data:${mime};base64,${bytes.toString("base64")}`, count: paths.length, index });
  } catch (error) {
    return json({ error: sanitizeError(error) }, 500);
  }
}
