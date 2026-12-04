/**
 * The Administrative and Employee Manual (2026-12-04).
 *
 *   GET  [?version=<id>]   every signed-in role: the versions, the current one, and 5-minute signed URLs
 *                          for the chosen version (view and download). The bucket is private.
 *   POST { action: "prepare", file_name, size }                          Super Admin: a signed upload URL
 *   POST { action: "register", path, version_label, effective_on, note?, file_name? }
 *                                                                         Super Admin: save the uploaded file as a version
 * Versions are never changed or deleted. Uploads are audited.
 */
import { NextResponse } from "next/server";
import { sanitizeError } from "@/lib/api-error";
import { normalizeText } from "@/lib/auth/normalize";
import { appendAuditLog } from "@/lib/audit/store";
import { requirePermission } from "@/lib/rbac/guard";
import { getServiceClient } from "@/lib/supabase/admin";
import { manilaDateKey } from "@/lib/payroll/periods";
import {
  DOCUMENT_BUCKET, MANUAL_KIND, MANUAL_MAX_BYTES, SIGNED_URL_SECONDS, currentVersion, downloadName, isManualPath, looksLikePdf, manualPath, versionError,
} from "@/lib/documents/manual";

const COLUMNS = "id,version_label,effective_on,file_name,size_bytes,note,uploaded_by_name,uploaded_at,storage_path";
const json = (body, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request) {
  try {
    const guard = await requirePermission(request, "profile", "read");
    if (guard.denied) return guard.denied;
    const supabase = getServiceClient();
    const { data, error } = await supabase.from("school_documents").select(COLUMNS).eq("kind", MANUAL_KIND)
      .order("effective_on", { ascending: false }).order("uploaded_at", { ascending: false });
    if (error) throw new Error(error.message);
    const rows = data || [];
    const current = currentVersion(rows, manilaDateKey());
    const wanted = new URL(request.url).searchParams.get("version");
    const chosen = wanted ? rows.find((r) => r.id === wanted) : current;
    if (wanted && !chosen) return json({ error: "That version was not found." }, 404);
    let urls = null;
    if (chosen) {
      const storage = supabase.storage.from(DOCUMENT_BUCKET);
      const [view, download] = await Promise.all([
        storage.createSignedUrl(chosen.storage_path, SIGNED_URL_SECONDS),
        storage.createSignedUrl(chosen.storage_path, SIGNED_URL_SECONDS, { download: downloadName(chosen.version_label) }),
      ]);
      if (view.error) throw new Error(view.error.message);
      urls = { view: view.data?.signedUrl, download: download.data?.signedUrl || view.data?.signedUrl, expires_in: SIGNED_URL_SECONDS };
    }
    const shape = ({ storage_path: _path, ...r }) => ({ ...r, current: r.id === current?.id });
    return json({
      versions: rows.map(shape), current_id: current?.id || null, chosen: chosen ? shape(chosen) : null, urls,
      can_upload: guard.role === "super_admin",
    });
  } catch (error) {
    return json({ error: sanitizeError(error) }, 500);
  }
}

export async function POST(request) {
  try {
    const guard = await requirePermission(request, "profile", "update");
    if (guard.denied) return guard.denied;
    if (guard.role !== "super_admin") return json({ error: "Only the Super Admin uploads the Administrative Manual." }, 403);
    const body = await request.json().catch(() => ({}));
    const supabase = getServiceClient();
    const storage = supabase.storage.from(DOCUMENT_BUCKET);

    if (body.action === "prepare") {
      const size = Number(body.size);
      if (!/\.pdf$/i.test(String(body.file_name || ""))) return json({ error: "Choose a PDF file." }, 400);
      if (!(size > 0) || size > MANUAL_MAX_BYTES) return json({ error: "The PDF must be under 20 MB." }, 400);
      const path = manualPath(crypto.randomUUID());
      const { data, error } = await storage.createSignedUploadUrl(path);
      if (error) throw new Error(error.message);
      return json({ path, upload_url: data.signedUrl });
    }

    if (body.action === "register") {
      const path = String(body.path || "");
      if (!isManualPath(path)) return json({ error: "Upload the file first." }, 400);
      const invalid = versionError(body);
      if (invalid) return json({ error: invalid }, 400);
      const file = await storage.download(path);
      if (file.error || !file.data) return json({ error: "The uploaded file was not found. Upload it again." }, 400);
      const bytes = Buffer.from(await file.data.arrayBuffer());
      if (!bytes.length || bytes.length > MANUAL_MAX_BYTES || !looksLikePdf(bytes)) {
        await storage.remove([path]).catch(() => {});
        return json({ error: "That file is not a PDF under 20 MB." }, 400);
      }
      const by = normalizeText(guard.session?.full_name, guard.session?.email);
      const row = {
        kind: MANUAL_KIND, version_label: String(body.version_label).trim(), effective_on: body.effective_on, storage_path: path,
        file_name: String(body.file_name || "").slice(0, 200) || null, size_bytes: bytes.length, note: normalizeText(body.note).slice(0, 300) || null,
        uploaded_by: UUID.test(String(guard.userId)) ? guard.userId : null, uploaded_by_name: by,
      };
      const { data, error } = await supabase.from("school_documents").insert(row).select(COLUMNS).single();
      if (error) {
        if (error.code === "23505") return json({ error: "That file is already saved as a version." }, 409);
        throw new Error(error.message);
      }
      await appendAuditLog({
        actor: guard, module: "system_configuration", action: "manual_version_uploaded", entity_type: "school_document", entity_id: data.id,
        description: `Administrative Manual "${row.version_label}" (effective ${row.effective_on}) uploaded by ${by}; earlier versions kept.`,
        status: "success", source: "api", metadata: { version_label: row.version_label, effective_on: row.effective_on, size_bytes: row.size_bytes, file_name: row.file_name },
      });
      return json({ version: (({ storage_path: _p, ...r }) => r)(data) }, 201);
    }

    return json({ error: "Unknown action." }, 400);
  } catch (error) {
    return json({ error: sanitizeError(error) }, 500);
  }
}
