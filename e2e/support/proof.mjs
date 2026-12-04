// A proof document for the E2E suite (2026-12-04: every request needs one or more).
// PROOFS goes in an API body (`proofs`); PROOF_FILE in setInputFiles on a form's proof box.
const PDF = Buffer.from("%PDF-1.4\n%E2E proof\n1 0 obj<<>>endobj\n%%EOF\n");
export const PROOF_FILE = { name: "e2e-proof.pdf", mimeType: "application/pdf", buffer: PDF };
export const PROOFS = [`data:application/pdf;base64,${PDF.toString("base64")}`];
