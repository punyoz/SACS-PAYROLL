/**
 * Proof documents in the request forms (panel revision 2026-12-04): required for every
 * request, one or more files, PDF / PNG / JPEG under 2 MB each. Client-safe; the server
 * checks again (src/lib/leave-requests/proof.js checkProofs).
 */
export const PROOF_ACCEPT = ".pdf,.png,.jpg,.jpeg";
export const PROOF_TYPES = ["application/pdf", "image/png", "image/jpeg"];
export const PROOF_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const PROOF_FILES_MAX = 5;

const LEAVE_HINTS = {
  "Sick Leave": "a medical certificate or a doctor's note",
  "Bereavement Leave": "the death certificate or a death notice",
  "Maternity Leave": "a medical certificate (or the birth certificate)",
  "Paternity Leave": "the child's birth certificate or the spouse's medical certificate",
  "Solo Parent Leave": "the solo parent ID",
  "Emergency Leave": "a document or note about the emergency",
  "Vacation Leave": "a letter or document supporting the request",
};

/** What to attach, in words: kind "leave" (with the leave type), "overtime" or "correction". */
export function proofHint(kind, leaveType = "") {
  if (kind === "overtime") return "a task or approval note (e.g. the memo or message asking for the extra work)";
  if (kind === "correction") return "a photo of the logbook, or a note from the person who saw you at work";
  return LEAVE_HINTS[leaveType] || "a document supporting the request";
}

/** Why the chosen files cannot be sent, or "" (none chosen counts: proof is required). */
export function proofFilesError(files) {
  const list = Array.from(files || []);
  if (!list.length) return "Attach a proof document: every request needs at least one.";
  if (list.length > PROOF_FILES_MAX) return `Attach at most ${PROOF_FILES_MAX} files.`;
  const bad = list.find((f) => !PROOF_TYPES.includes(String(f.type).toLowerCase()));
  if (bad) return `${bad.name}: only PDF, PNG or JPEG files.`;
  const big = list.find((f) => f.size > PROOF_FILE_MAX_BYTES);
  if (big) return `${big.name} is 2 MB or more: each file must be under 2 MB.`;
  return "";
}

/** The files as data URLs, in order (what the server's `proofs` field takes). */
export function readProofFiles(files) {
  return Promise.all(Array.from(files || []).map((file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  })));
}
