/**
 * Emergency contact: the person to reach if something happens to the account
 * holder at work. Collected when any account is created -- HR's Add Employee
 * (POST /api/admin/employees) and Super Admin's Add Staff Account
 * (POST /api/admin/staff-accounts) -- and stored on profiles
 * (supabase/migrations/20260924134806_profiles_emergency_contact.sql, whose
 * CHECK constraints repeat these rules).
 *
 * It is corrected through HR's Edit Employee (PATCH /api/hr/employees) and
 * Super Admin's Edit Account (PATCH /api/admin/users), and by the account
 * holder through their own Profile page's Edit Account
 * (POST /api/legacy-auth/update-profile), all via
 * validateEmergencyContactUpdate(); every portal's Profile page shows it
 * (GET /api/legacy-auth/update-profile).
 *
 *   emergency_contact_name          1-100 chars, letters, spaces, - ' .
 *   emergency_contact_relationship  one of EMERGENCY_RELATIONSHIP_OPTIONS; "Others" is
 *                                   stored as "Others: <who>" (2-60 chars, sent as
 *                                   emergency_contact_relationship_other)
 *   emergency_contact_address       5-200 chars
 *   emergency_contact_number        11-digit PH mobile, 09XXXXXXXXX, not the
 *                                   account holder's own number
 *
 * The option list must match the <select> options in hr.html and
 * super-admin.html.
 */

import { normalizeDigits, normalizeText } from "@/lib/auth/normalize";
import { PERSON_NAME_PATTERN } from "@/lib/person-name";
import { digitsOrNull } from "@/lib/input-limits";

// Panel revision 2026-12-04: Relative, Partner and Friend became "Others (specify)".
export const EMERGENCY_RELATIONSHIP_OPTIONS = ["Spouse", "Parent", "Child", "Sibling", "Guardian", "Others"];
export const RELATIONSHIP_OTHERS = "Others";
export const RELATIONSHIP_OTHER_MAX = 60;
const RETIRED_RELATIONSHIPS = ["Relative", "Partner", "Friend"];
const OTHER_PATTERN = /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ .,'()/-]*$/;

/** A stored relationship as the form's two fields: "Others: Cousin" -> { relationship: "Others", other: "Cousin" }. */
export function splitRelationship(value) {
  const text = String(value ?? "").trim();
  const m = /^others?\s*:\s*(.*)$/i.exec(text);
  if (m) return { relationship: RELATIONSHIP_OTHERS, other: m[1].trim() };
  const fixed = EMERGENCY_RELATIONSHIP_OPTIONS.find((o) => o.toLowerCase() === text.toLowerCase());
  if (fixed) return { relationship: fixed, other: "" };
  if (/^others?$/i.test(text)) return { relationship: RELATIONSHIP_OTHERS, other: "" };
  // A retired word shows as Others with the word kept; any other word is not a relationship.
  const retired = RETIRED_RELATIONSHIPS.find((w) => w.toLowerCase() === text.toLowerCase());
  return retired ? { relationship: RELATIONSHIP_OTHERS, other: retired } : { relationship: "", other: "" };
}

/** The four request / profiles fields, in form order. */
export const EMERGENCY_CONTACT_FIELDS = [
  "emergency_contact_name",
  "emergency_contact_relationship",
  "emergency_contact_address",
  "emergency_contact_number",
];

export const EMERGENCY_NAME_MAX = 100;
export const EMERGENCY_ADDRESS_MIN = 5;
export const EMERGENCY_ADDRESS_MAX = 200;

// The shared rule for a person's name (src/lib/person-name.js).
const NAME_PATTERN = PERSON_NAME_PATTERN;
const MOBILE_PATTERN = /^09\d{9}$/;

function collapseSpaces(value) {
  return normalizeText(value).replace(/\s+/g, " ");
}

/** Normalised emergency-contact fields from a request body. */
export function normalizeEmergencyContact(body = {}) {
  const raw = normalizeText(body.emergency_contact_relationship);
  const split = raw ? splitRelationship(raw) : { relationship: "", other: "" };
  const other = collapseSpaces(body.emergency_contact_relationship_other) || split.other;
  // "Others" with no text stays "Others" so the check can ask for it.
  const relationship = split.relationship === RELATIONSHIP_OTHERS && other ? `${RELATIONSHIP_OTHERS}: ${other}` : split.relationship;
  return {
    emergency_contact_name: collapseSpaces(body.emergency_contact_name),
    emergency_contact_relationship: relationship,
    emergency_contact_address: collapseSpaces(body.emergency_contact_address),
    // Letters are kept, so the number check refuses them instead of dropping them.
    emergency_contact_number: digitsOrNull(body.emergency_contact_number) ?? normalizeText(body.emergency_contact_number),
  };
}

/**
 * Returns the first problem as a user-facing message, or null. `ownNumber` is
 * the account holder's contact number: the emergency number must differ.
 */
export function validateEmergencyContact(contact, ownNumber = "") {
  const name = contact.emergency_contact_name;
  if (!name) return "Emergency contact name is required.";
  if (name.length > EMERGENCY_NAME_MAX) return `Emergency contact name must be at most ${EMERGENCY_NAME_MAX} characters.`;
  if (!NAME_PATTERN.test(name)) {
    return "Emergency contact name may contain letters, spaces, hyphens, apostrophes and periods only.";
  }

  if (!contact.emergency_contact_relationship) {
    return `Select the emergency contact's relationship: ${EMERGENCY_RELATIONSHIP_OPTIONS.join(", ")}.`;
  }
  const relationshipError = relationshipOtherError(contact.emergency_contact_relationship);
  if (relationshipError) return relationshipError;

  const address = contact.emergency_contact_address;
  if (!address) return "Emergency contact address is required.";
  if (address.length < EMERGENCY_ADDRESS_MIN) return "Enter the emergency contact's complete address.";
  if (address.length > EMERGENCY_ADDRESS_MAX) {
    return `Emergency contact address must be at most ${EMERGENCY_ADDRESS_MAX} characters.`;
  }

  const number = contact.emergency_contact_number;
  if (!number) return "Emergency contact number is required.";
  if (!MOBILE_PATTERN.test(number)) {
    return "Emergency contact number must be an 11-digit PH mobile number starting with 09.";
  }
  if (ownNumber && number === normalizeDigits(ownNumber)) {
    return "Emergency contact number must be different from the account holder's own number.";
  }
  return null;
}

/** Why an "Others" relationship is incomplete, or null (fixed options pass). */
export function relationshipOtherError(value) {
  const { relationship, other } = splitRelationship(value);
  if (relationship !== RELATIONSHIP_OTHERS) return null;
  if (!other) return "Specify the relationship (Others), e.g. Cousin or Friend.";
  if (other.length < 2 || other.length > RELATIONSHIP_OTHER_MAX) return `Specify the relationship in 2 to ${RELATIONSHIP_OTHER_MAX} characters.`;
  if (!OTHER_PATTERN.test(other)) return "The relationship may contain letters, spaces and . , ' ( ) / - only.";
  return null;
}

function isEmpty(contact) {
  return !contact.emergency_contact_name
    && !contact.emergency_contact_relationship
    && !contact.emergency_contact_address
    && !contact.emergency_contact_number;
}

/**
 * The rule for an Edit dialog (HR's Edit Employee, Super Admin's Edit
 * Account). Accounts created before the contact was collected have none, so
 * all four fields blank is accepted -- unless one is already on file
 * (`hasExisting`), which may be changed but not removed. Otherwise the same
 * rules as creation apply.
 */
export function validateEmergencyContactUpdate(contact, ownNumber = "", hasExisting = false) {
  if (isEmpty(contact)) {
    return hasExisting
      ? "The emergency contact cannot be removed. Update it with the new details instead."
      : null;
  }
  return validateEmergencyContact(contact, ownNumber);
}

/** The profiles columns for a validated contact. */
export function emergencyContactColumns(contact) {
  return {
    emergency_contact_name: contact.emergency_contact_name || null,
    emergency_contact_relationship: contact.emergency_contact_relationship || null,
    emergency_contact_address: contact.emergency_contact_address || null,
    emergency_contact_number: contact.emergency_contact_number || null,
  };
}
