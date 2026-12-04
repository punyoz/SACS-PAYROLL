/**
 * Employee category, employment status and employment type (Part A,
 * 20261121010000): the values in effect on a date, leave credits per
 * classification, and the pay rules per classification. Pure functions
 * (client-safe); the loaders are in classification-server.js.
 */

export const CATEGORY_OPTIONS = ["Teaching", "Non-Teaching"];
// Panel revision 2026-12-04: Regular or Probationary only. Old Provisional / Contractual values stay in the history.
export const EMPLOYMENT_STATUS_OPTIONS = ["Regular", "Probationary"];
// The school has no part-time employees (2026-11-23): everyone is Full-time; the field is not shown.
export const EMPLOYMENT_TYPE_OPTIONS = ["Full-time"];
// Yearly credits. Maternity, paternity and other statutory leaves are filed per
// event (statutory_leave_types), never granted yearly.
export const CREDIT_LEAVE_TYPES = ["Vacation Leave", "Sick Leave", "Emergency Leave"];
// The paid leave that counts toward the 5-day service incentive leave (Labor Code Art. 95).
export const SIL_LEAVE_TYPES = ["Vacation Leave", "Sick Leave", "Emergency Leave"];
export const SIL_MIN_DAYS = 5;
/**
 * 2026-11-24: leave credits are ONE pool per employee per year, shared by
 * Vacation, Sick and Emergency leave (they stay leave types for the reason and
 * reports). The pool's rule: leave_credit_rules rows of this leave_type.
 */
export const POOL_LEAVE_TYPE = "Leave Credits";
export const PAY_BASIS_LABELS = { monthly: "Monthly salary" };
/** HR settings (system_config, section "hr"), pending the policy manual. */
export const HR_SETTINGS = {
  // Non-teaching only (Labor Code Art. 296: 6 months); teachers serve TEACHING_PROBATION_YEARS.
  probation_months: { label: "Non-teaching probation length (months)", min: 1, max: 24, fallback: 6 },
  probation_reminder_days: { label: "Remind HR before probation ends (days)", min: 1, max: 120, fallback: 30 },
  contract_reminder_days: { label: "Remind HR before a teacher's yearly contract renewal (days)", min: 1, max: 120, fallback: 30 },
};

/**
 * Panel revision 2026-12-04 (school manual, "Probationary period"): a teacher's probation is
 * not more than three consecutive years, on a contract renewed every year; then Regular.
 */
export const TEACHING_PROBATION_YEARS = 3;

/**
 * Where a probationary employee is in the probation, from the start (the date hired, or the
 * latest change to Probationary). Teaching: { year: 1..3, ends_on, renewal_on }; Non-Teaching: { ends_on }.
 * Null when not Probationary or the start is unknown.
 */
export function probationInfo({ employee_type, employment_status, probation_start }, todayKey, probationMonths = 6) {
  if (employment_status !== "Probationary" || !/^\d{4}-\d{2}-\d{2}/.test(String(probation_start || ""))) return null;
  const start = String(probation_start).slice(0, 10);
  if (employee_type !== "Teaching") return { ends_on: addMonths(start, probationMonths) };
  let done = 0;
  while (done < TEACHING_PROBATION_YEARS && addMonths(start, 12 * (done + 1)) <= todayKey) done += 1;
  const year = Math.min(done + 1, TEACHING_PROBATION_YEARS);
  // The next yearly contract renewal (the anniversaries before the end): HR renews the contract then.
  return { year, ends_on: addMonths(start, 12 * TEACHING_PROBATION_YEARS), renewal_on: year < TEACHING_PROBATION_YEARS ? addMonths(start, 12 * year) : null };
}

/** "Probationary: Year 2" for a teacher, "Probationary" otherwise; other statuses as they are. */
export function statusLabel(c, todayKey, probationMonths) {
  const info = probationInfo(c, todayKey, probationMonths);
  return info?.year ? `Probationary: Year ${info.year}` : (c?.employment_status || "");
}

export const CLASSIFICATION_FIELDS = ["employee_type", "employment_status", "on_payroll", "contract_end_date"];
/** Refusal for an edit that changes them silently: they change with a date and a reason. */
export const CHANGE_WITH_DATE = 'Category and employment status change with an effective date and a reason: use "Change status".';

/** The classification fields `next` changes compared with `current` (blank values ignored). */
export function changedClassification(current = {}, next = {}) {
  return ["employee_type", "employment_status"].filter((f) => next[f] && current[f] && String(next[f]) !== String(current[f]));
}

export const FIELD_LABELS = {
  employee_type: "Category",
  employment_status: "Employment status",
  employment_type: "Employment type",
  on_payroll: "On payroll",
  contract_end_date: "Contract end date",
};

const DAY = 864e5;
const dayNumber = (key) => Math.round(Date.parse(`${key}T00:00:00Z`) / DAY);
const keyOf = (n) => new Date(n * DAY).toISOString().slice(0, 10);
/** The date N months after `key` (a day missing in that month: its last day). */
const addMonths = (key, months) => {
  const [y, m, d] = key.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
};

/** "Teaching · Regular" (blank parts left out). */
export function classificationLabel(c = {}) {
  return [c.employee_type, c.employment_status].filter(Boolean).join(" · ");
}

/**
 * The value of each field in effect on `dateKey`. `current` is the profile
 * now; `changes` the employee's classification changes (cancelled ones are
 * ignored). On a date before the first change of a field, the value is that
 * change's old value; after the last one, its new value; with no change, the
 * current value.
 */
export function classificationOn(current = {}, changes = [], dateKey) {
  const out = {};
  for (const field of CLASSIFICATION_FIELDS) {
    const rows = changes.filter((c) => c.field === field && !c.cancelled_at)
      .sort((a, b) => String(a.effective_on).localeCompare(String(b.effective_on)) || String(a.created_at || "").localeCompare(String(b.created_at || "")));
    const before = rows.filter((c) => String(c.effective_on) <= dateKey);
    let value;
    if (before.length) value = before[before.length - 1].new_value;
    else if (rows.length) value = rows[0].old_value;
    else value = current[field];
    out[field] = field === "on_payroll" ? value !== false && value !== "false" : (value ?? null);
  }
  return out;
}

/** Dates (inclusive ranges) between `from` and `to` where the classification stays the same. */
export function classificationSegments(current, changes, from, to) {
  const cuts = [...new Set(changes.filter((c) => !c.cancelled_at && c.effective_on > from && c.effective_on <= to).map((c) => String(c.effective_on)))].sort();
  const starts = [from, ...cuts];
  return starts.map((start, i) => ({
    from: start,
    to: i + 1 < starts.length ? keyOf(dayNumber(starts[i + 1]) - 1) : to,
    classification: classificationOn(current, changes, start),
  }));
}

/** The rule row in effect on `dateKey` for a leave type and classification, or null. */
export function leaveRuleFor(rules, leaveType, c, dateKey) {
  return (rules || [])
    // Category × Status: only the Full-time rows count (no part-time employees, 2026-11-23).
    .filter((r) => r.leave_type === leaveType && r.employee_type === c.employee_type && r.employment_status === c.employment_status
      && (r.employment_type || "Full-time") === "Full-time" && String(r.effective_from) <= dateKey)
    .sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0] || null;
}

/** The pay rule in effect on `dateKey` for a classification, or null. */
export function payRuleFor(rules, c, dateKey) {
  return (rules || [])
    .filter((r) => r.employee_type === c.employee_type && r.employment_status === c.employment_status
      && (r.employment_type || "Full-time") === "Full-time" && String(r.effective_from) <= dateKey)
    .sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0] || null;
}

const halfDown = (n) => Math.floor(n * 2 + 1e-9) / 2;

/**
 * Leave credits for one employee and year, per leave type.
 *
 * The year is cut where the classification changes (and starts on the hire
 * date): each part earns its rule's days × (days in the part / days in the
 * year).
 * Rounded down to the half day. The grant is automatic: nothing is stored,
 * the credits follow the rules and the status history (Regular 5, Probationary 3;
 * no per-employee override since 2026-12-04, and no early Regular credits: an
 * employee earns the Regular rule from the day they become Regular).
 *
 * @returns {{ [leaveType]: { days, computed, override: object|null, parts: object[] } }}
 */
export function leaveEntitlement({ rules, current, changes = [], year, dateHired = null, separatedOn = null, regularAfterMonths = null }) {
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const yearDays = dayNumber(yearEnd) - dayNumber(yearStart) + 1;
  const from = dateHired && dateHired > yearStart ? dateHired : yearStart;
  const to = separatedOn && separatedOn < yearEnd ? separatedOn : yearEnd;
  // From the service anniversary (hire date + N months) a non-Regular employee earns the Regular rule.
  const anniversary = dateHired && regularAfterMonths ? addMonths(String(dateHired).slice(0, 10), regularAfterMonths) : null;
  const parts = (from > to ? [] : classificationSegments(current, changes, from, to)).flatMap((part) => (
    anniversary && anniversary > part.from && anniversary <= part.to
      ? [{ ...part, to: keyOf(dayNumber(anniversary) - 1) }, { ...part, from: anniversary }]
      : [part]))
    .map((part) => ({ ...part, served: Boolean(anniversary && part.from >= anniversary) }));
  const out = {};
  // The pool's rule when the rules have one (2026-11-24), else the old per-type rules (each type its own).
  const pooled = (rules || []).some((r) => r.leave_type === POOL_LEAVE_TYPE);
  for (const leaveType of pooled ? [POOL_LEAVE_TYPE] : CREDIT_LEAVE_TYPES) {
    let total = 0;
    const lines = parts.map((part) => {
      // A record with no status / type on file earns the defaults the app shows
      // (Teaching, Regular, Full-time) rather than nothing.
      const c = {
        employee_type: part.classification.employee_type || "Teaching",
        employment_status: part.served ? "Regular" : part.classification.employment_status || "Regular",
        employment_type: part.classification.employment_type || "Full-time",
      };
      const rule = leaveRuleFor(rules, leaveType, c, part.from);
      const days = dayNumber(part.to) - dayNumber(part.from) + 1;
      const hoursFactor = 1; // no part-time pro-ration (2026-11-23)
      const earned = (Number(rule?.days_per_year) || 0) * (days / yearDays) * hoursFactor;
      total += earned;
      return { from: part.from, to: part.to, classification: part.classification, rule_days: Number(rule?.days_per_year) || 0, hours_factor: hoursFactor, earned };
    });
    const computed = halfDown(total);
    out[leaveType] = { days: computed, computed, override: null, parts: lines };
  }
  return out;
}

/**
 * Classifications whose paid leave (vacation + sick + emergency) adds up to
 * less than the 5-day service incentive leave (Labor Code Art. 95), from the
 * rules in effect on `dateKey`.
 */
export function legalMinimumWarnings(rules, dateKey) {
  const out = [];
  for (const employee_type of CATEGORY_OPTIONS) {
    for (const employment_status of EMPLOYMENT_STATUS_OPTIONS) {
      for (const employment_type of EMPLOYMENT_TYPE_OPTIONS) {
        const c = { employee_type, employment_status, employment_type };
        // The pool (2026-11-24): 5 days after 1 year of service, i.e. the Regular rule; new staff earn the Regular rule
        // from their 1-year anniversary, so only a Regular pool under 5 is below the minimum.
        const pool = leaveRuleFor(rules, POOL_LEAVE_TYPE, c, dateKey);
        if (pool) {
          if (employment_status === "Regular" && Number(pool.days_per_year) < SIL_MIN_DAYS) out.push({ ...c, total: Number(pool.days_per_year) });
          continue;
        }
        const total = SIL_LEAVE_TYPES.reduce((sum, t) => sum + (Number(leaveRuleFor(rules, t, c, dateKey)?.days_per_year) || 0), 0);
        if (total < SIL_MIN_DAYS) out.push({ ...c, total });
      }
    }
  }
  return out;
}

/** Plain-word refusal when a classification's pay rule does not allow `what`, else null. */
export function eligibilityError(rule, what, c) {
  const key = { loan: "loan_eligible", incentive: "incentive_eligible", subsidy: "subsidy_eligible", overtime: "overtime_allowed" }[what];
  if (!rule || !key || rule[key] !== false) return null;
  const noun = { loan: "loans", incentive: "incentives", subsidy: "subsidies", overtime: "overtime" }[what];
  return `${classificationLabel(c)} employees are not eligible for ${noun} (pay rules).`;
}

/**
 * 2026-11-26: Bereavement leave (school policy, not statutory): per event, days from its
 * statutory_leave_types row (default 3), any employee, never from the leave-credits pool. The request
 * names whose death (relationship) and when (event_date); it is not filed 7 days ahead.
 */
export const BEREAVEMENT_LEAVE = "Bereavement Leave";
export const BEREAVEMENT_RELATIONSHIPS = Object.freeze({ spouse: "Spouse", parent: "Parent", child: "Child", sibling: "Sibling" });

/** Why a bereavement request's details are refused, or null. `today` is Manila's date key. */
export function bereavementRefusal({ relationship, eventDate, startDate, today }) {
  if (!BEREAVEMENT_RELATIONSHIPS[relationship]) return "Choose the relationship: spouse, parent, child or sibling.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(eventDate || ""))) return "Enter the date of death.";
  if (eventDate > today) return "The date of death cannot be in the future.";
  if (startDate && startDate < eventDate) return "The leave starts on or after the date of death.";
  return null;
}

/** Which pool a leave type uses, in words for the form (2026-11-26). `type`: a statutory_leave_types row or null. */
export function leavePoolText(type) {
  if (!type) return "Uses your leave credits (one yearly total for vacation, sick and emergency leave).";
  const days = `${Number(type.days)} day${Number(type.days) === 1 ? "" : "s"}`;
  const per = type.basis === "year" ? "a year" : "each time";
  return `${type.source === "school" ? "School policy" : "Statutory"}: up to ${days} ${per}. Not from your leave credits.`;
}

/**
 * Why `person` cannot file a statutory leave, or null. `type` is a
 * statutory_leave_types row; `days` the calendar days asked; `priorEvents` how
 * many of this leave the person already has (approved or pending).
 */
export function statutoryRefusal(type, person = {}, { days, priorEvents = 0 } = {}) {
  if (!type?.enabled) return `${type?.leave_type || "This leave"} is not offered by the school yet.`;
  const sex = String(person.sex || "").toLowerCase();
  const married = String(person.civil_status || "").toLowerCase() === "married";
  if (type.eligibility === "female" && sex !== "female") return `${type.leave_type} is for female employees.`;
  if (type.eligibility === "married_male" && !(sex === "male" && married)) return `${type.leave_type} is for married male employees.`;
  if (type.max_events && priorEvents >= type.max_events) {
    return `${type.leave_type} is granted for the first ${type.max_events} times only; this would be time ${priorEvents + 1}.`;
  }
  if (Number(days) > Number(type.days)) return `${type.leave_type} is at most ${Number(type.days)} days.`;
  return null;
}
