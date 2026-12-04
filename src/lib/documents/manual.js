/**
 * The school's Administrative and Employee Manual (2026-12-04): versions in public.school_documents,
 * files in the private "school-documents" bucket (20261204030000). Every signed-in role reads it;
 * only the Super Admin uploads a new version. Old versions are kept.
 */

export const DOCUMENT_BUCKET = "school-documents";
export const MANUAL_KIND = "administrative_manual";
export const MANUAL_MAX_BYTES = 20 * 1024 * 1024;
export const SIGNED_URL_SECONDS = 300;
const PATH = /^administrative_manual\/[0-9a-f-]{36}\.pdf$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "administrative_manual/<uuid>.pdf" */
export const manualPath = (uuid) => `${MANUAL_KIND}/${uuid}.pdf`;
export const isManualPath = (path) => PATH.test(String(path || ""));

/**
 * The version in effect on `todayKey`: the latest effective date on or before it (ties: the latest upload).
 * When every version starts later, the earliest one. Null when there is none.
 */
export function currentVersion(rows = [], todayKey) {
  const byDate = [...rows].sort((a, b) => String(b.effective_on).localeCompare(String(a.effective_on))
    || String(b.uploaded_at).localeCompare(String(a.uploaded_at)));
  return byDate.find((r) => String(r.effective_on) <= todayKey) || byDate[byDate.length - 1] || null;
}

/** Why an upload's details cannot be saved, or null. */
export function versionError({ version_label, effective_on, note }) {
  const label = String(version_label || "").trim();
  if (!label || label.length > 60) return "Give the version label (1 to 60 characters), e.g. \"SY 2026-2027\".";
  if (!DATE.test(String(effective_on || "")) || Number.isNaN(Date.parse(`${effective_on}T00:00:00Z`))) return "Choose the effective date.";
  if (note && String(note).length > 300) return "Keep the note under 300 characters.";
  return null;
}

/** True when the bytes start like a PDF file. */
export const looksLikePdf = (bytes) => Buffer.from(bytes.slice(0, 5)).toString("latin1") === "%PDF-";

/** The download name: "SACS-Administrative-Manual-SY-2026-2027.pdf". */
export const downloadName = (label) => `SACS-Administrative-Manual-${String(label || "current").replace(/[^A-Za-z0-9.-]+/g, "-").replace(/^-|-$/g, "")}.pdf`;
