"use client";

import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EMERGENCY_RELATIONSHIP_OPTIONS, RELATIONSHIP_OTHERS, RELATIONSHIP_OTHER_MAX, splitRelationship } from "@/lib/employees/emergency-contact";

const NONE = "__none__";

/**
 * Emergency contact relationship (panel revision 2026-12-04): Spouse, Parent, Child, Sibling,
 * Guardian or Others; "Others" opens a box for who. `value` / `onChange` carry the stored
 * form: "Spouse", or "Others: Cousin" ("Others" alone until the box is filled).
 */
export function RelationshipField({ id, value, onChange, onBlur, placeholder = "Select relationship", allowNone = false, invalid, describedBy }) {
  const { relationship, other: parsed } = splitRelationship(value);
  // Read the box's text untrimmed, so a space typed between words stays.
  const other = /^Others: /.test(String(value || "")) ? String(value).slice(8) : parsed;
  const compose = (rel, text) => (rel === RELATIONSHIP_OTHERS ? (text ? `${RELATIONSHIP_OTHERS}: ${text}` : RELATIONSHIP_OTHERS) : rel);
  return (
    <div className="space-y-2">
      <Select value={relationship || (allowNone ? NONE : "")} onValueChange={(v) => onChange(v === NONE ? "" : compose(v, other))}>
        <SelectTrigger id={id} className="w-full" aria-invalid={invalid || undefined} aria-describedby={describedBy} onBlur={onBlur}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {allowNone ? <SelectItem value={NONE}>{placeholder}</SelectItem> : null}
          {EMERGENCY_RELATIONSHIP_OPTIONS.map((o) => <SelectItem key={o} value={o}>{o === RELATIONSHIP_OTHERS ? "Others (specify)" : o}</SelectItem>)}
        </SelectContent>
      </Select>
      {relationship === RELATIONSHIP_OTHERS ? (
        <Input id={`${id}-other`} aria-label="Specify the relationship" maxLength={RELATIONSHIP_OTHER_MAX} placeholder="Specify, e.g. Cousin, Friend"
          value={other} onChange={(e) => onChange(compose(RELATIONSHIP_OTHERS, e.target.value.replace(/^\s+/, "")))} onBlur={onBlur}
          aria-invalid={invalid || undefined} />
      ) : null}
    </div>
  );
}
