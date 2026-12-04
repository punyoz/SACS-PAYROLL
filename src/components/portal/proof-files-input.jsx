"use client";

import { Input } from "@/components/ui/input";
import { PROOF_ACCEPT } from "@/lib/leave-requests/proof-hints";

/**
 * "Proof document (required)" (2026-12-04): one or more PDF / PNG / JPEG files under
 * 2 MB each. `value` is the chosen File[]; `hint` says what to attach for this request.
 */
export function ProofFilesInput({ id, value = [], onChange, onBlur, inputRef, hint, error, resetKey, name }) {
  const files = Array.from(value || []);
  return (
    <div className="space-y-1.5">
      <Input key={resetKey} id={id} ref={inputRef} name={name} type="file" multiple accept={PROOF_ACCEPT} onBlur={onBlur}
        aria-invalid={error ? true : undefined} aria-describedby={`${id}-hint`}
        onChange={(event) => onChange(Array.from(event.target.files || []))} className="file:mr-3 file:text-primary" />
      {files.length > 1 ? <p className="text-xs text-muted-foreground" data-testid="proof-chosen">{files.length} files: {files.map((f) => f.name).join(", ")}</p> : null}
      <p id={`${id}-hint`} className="text-xs text-muted-foreground" data-testid="proof-hint">
        Attach {hint}. PDF, PNG or JPEG, under 2 MB each; you can choose several files.
      </p>
    </div>
  );
}
