/**
 * RBAC proxy (Next.js 16's replacement for middleware.js) — the first thing
 * every request passes through.
 *
 * Two jobs:
 *
 *   1. API routes — map each /api/** path to a module, map the HTTP verb to an
 *      action, and reject the request with 401/403 before the handler runs if
 *      the caller's role has no such permission in the matrix.
 *
 *   2. Portal pages — keep a signed-in user out of another role's portal
 *      (/admin, /super-admin, ...) on the server, not from anything the
 *      browser could edit.
 *
 * This is the coarse, uniform layer: "may this role touch this module at all".
 * Branch scoping and the User Management role ceiling need to look at the
 * request body or the rows involved, so they are enforced inside the handlers
 * via src/lib/rbac/guard.js. Both layers read the same matrix.
 *
 * Two account-wide rules sit in front of both:
 *
 *   - One sign-in per account. A cookie whose session id is no longer the
 *     account's active one (a newer login happened elsewhere) is rejected with
 *     code "session_replaced", which the portals turn into an automatic
 *     sign-out (src/lib/auth/active-session.js).
 *   - A password still at its issued default can reach nothing but the
 *     change-password flow (code "password_change_required").
 *
 * Session verification uses node:crypto, which needs the Node.js runtime —
 * that's the default for this file (Next.js's middleware/proxy layer runs on
 * Node.js unless told otherwise), so nothing has to opt into it. Setting
 * `runtime` explicitly in this config is invalid in Next.js 16 and throws on
 * every request, which is worse than not setting it at all: don't add it back.
 */

import { NextResponse } from "next/server";
import { readSession, clearSession, reissueSession } from "@/lib/rbac/session";
import { can, isKnownRole } from "@/lib/rbac/permissions";
import { checkActiveSession } from "@/lib/auth/active-session";
import { loadSecuritySettings } from "@/lib/auth/security-settings";
import { KIOSK_HEADER, clearKioskSession, kioskRefusal, readKioskSession } from "@/lib/auth/kiosk-session";

export const config = {
  matcher: [
    "/api/:path*",
    "/super-admin/:path*",
    "/admin/:path*",
    "/hr/:path*",
    "/accountant/:path*",
    "/employee/:path*",
    "/rfid-terminal/:path*",
    "/login",
  ],
};

/** Paths that must stay reachable without a session. */
const PUBLIC_PATHS = [
  "/api/legacy-auth/login",
  "/api/legacy-auth/logout",
  "/api/legacy-auth/reset-password",
  // Login's second factor. Neither route has a sacs-session cookie to check
  // yet — they authenticate the caller from the signed pending-login cookie
  // instead (src/lib/auth/pending-login.js), which is not this proxy's cookie
  // to read. Reaching either without a valid pending-login cookie is refused
  // inside the route itself, not here.
  "/api/legacy-auth/verify-login-otp",
  "/api/legacy-auth/resend-login-otp",
  // Development-only mail.tm test inbox reader, used on the sign-in code
  // screen before any session exists. The route answers 404 unless
  // USE_MAILTM=true outside production (src/app/api/dev/mailtm/route.js).
  "/api/dev/mailtm",
  // Liveness check for the uptime monitor: up or down only,
  // no data (src/app/api/health/route.js).
  "/api/health",
  // The daily AWOL notice delivery (2026-11-24): called by Vercel Cron with the
  // CRON_SECRET bearer; refused inside the route without it (or when it is unset).
  "/api/cron/awol-notices",
  "/api/cron/demo-taps",           // the defense's daily taps (checks CRON_SECRET itself; off by a setting)
  "/api/cron/recompute-period",    // the defense's Nov 16-30 recompute (checks CRON_SECRET itself; off by a setting)
];

/**
 * API path prefix -> module. Longest prefix wins, so a more specific entry can
 * override a broader one.
 */
const API_MODULES = [
  ["/api/rbac/me", null],                                  // session-derived, self-guarding
  ["/api/legacy-auth/session", null],                      // session heartbeat
  ["/api/legacy-auth/change-password", "profile"],
  // Emails the OTP the change above now needs (every role).
  ["/api/legacy-auth/change-password-otp", "profile"],
  ["/api/legacy-auth/update-profile", "profile"],
  ["/api/admin/users", "user_management"],
  ["/api/admin/employees", "employee_information"],
  ["/api/admin/employee-info", "employee_info_readonly"],
  // Creating a Super Admin / Admin / HR account. The module check here is
  // the coarse gate; the route itself additionally requires the caller to
  // BE a super_admin, because HR also holds user_management.
  ["/api/admin/staff-accounts", "user_management"],
  ["/api/admin/transfer-requests", "transfer_requests"],
  ["/api/admin/attendance", "attendance"],
  // Unlocking the RFID Terminal: a device function of Admin / Super Admin
  // (rfid_devices), not attendance management, which is HR's.
  ["/api/admin/attendance/verify-password", "rfid_devices"],
  // RFID cards (2026-10-21): HR, Super Admin, branch Admin. Registered
  // terminals and /api/rfid/terminals were removed 2026-10-27.
  ["/api/rfid/cards", "rfid_devices"],
  ["/api/admin/audit-logs", "audit_logs"],
  ["/api/admin/branch-employees", "branch_assignment"],
  ["/api/admin/branch-reports", "branch_reports"],
  // Branch oversight (20261020020000): the Admin recommends, HR decides.
  ["/api/admin/branch-oversight", "branch_oversight"],
  ["/api/hr/branch-requests", "branch_oversight"],
  // Substitute teaching (Part C, 2026-11-22): the Admin files, HR decides, the Accountant reads.
  ["/api/substitutions", "branch_oversight"],
  ["/api/automation", "branch_oversight"],
  // HR <-> branch Admin messages on an item (2026-11-24).
  ["/api/branch-messages", "branch_oversight"],
  ["/api/announcements", "announcements"],
  // Preset remarks and the reasons report (Part H, 2026-11-22): every staff role has "profile";
  // the routes check the role themselves (HR / Super Admin manage; branch Admin reads its own branch).
  ["/api/remark-presets", "profile"],
  ["/api/reports/remark-reasons", "profile"],
  ["/api/reports/substitutions", "profile"],
  // Special working days (2026-11-23): attendance readers list them; the route lets only HR / Super Admin declare or cancel.
  ["/api/hr/special-days", "profile"],
  ["/api/admin/branches", "branch_management"],
  ["/api/admin/config", "system_configuration"],
  // Effective-dated payroll rates: Super Admin's System Configuration.
  ["/api/admin/payroll-rates", "system_configuration"],
  // Monthly withholding tax table and contribution amounts (semi-monthly payroll).
  ["/api/admin/payroll-settings", "system_configuration"],
  // Holidays and suspensions (attendance_holidays). Read by every portal's
  // calendar and dashboard; the route itself decides who may change them
  // (Super Admin every type, HR suspensions), so the session is the
  // requirement here.
  ["/api/admin/holidays", null],
  // Holiday duty (20261102010000): read like attendance (an employee their
  // own duty); only HR assigns, which the route checks itself.
  ["/api/holiday-duty", null],
  // Status board (every role that can see attendance; employees their own).
  ["/api/attendance/logs", "attendance"],
  ["/api/attendance/corrections", "attendance_corrections"],
  // One employee's attendance record page; the handler also requires
  // attendance_corrections "update" (HR / Admin / Super Admin).
  ["/api/attendance/employee", "attendance_corrections"],
  // Overtime approval: listing is attendance "read", deciding (PATCH) "update".
  ["/api/attendance/overtime", "attendance"],
  ["/api/admin/system", "system_maintenance"],
  // Backup & Recovery exports (2026-11-08): the Super Admin only; the
  // database checks the actor again (20261108010000).
  ["/api/admin/backup", "backup_recovery"],
  ["/api/admin/dashboard", "dashboard"],
  ["/api/hr/employees", "employee_information"],
  // Positions HR picks from and adds to (alpha test B3).
  ["/api/hr/positions", "employee_information"],
  ["/api/hr/attendance", "attendance"],
  ["/api/hr/leave-requests", "leave_approval"],
  // Overtime requests (Part B, 2026-11-22): HR lists ("read") and decides (PATCH, "update").
  ["/api/hr/overtime-requests", "leave_approval"],
  // The shared HR queue's claim lock (2026-11-09).
  ["/api/hr/queue-claims", "leave_approval"],
  ["/api/hr/reports", "hr_reports"],
  ["/api/hr/dashboard", "dashboard"],
  ["/api/accountant/payroll", "process_payroll"],
  ["/api/accountant/pay-types", "process_payroll"],  // the Accountant's own Additional Pay types (2026-11-26)
  // Payslip schedule, loans, AWOL, licensed-teacher subsidy (20261009010000).
  ["/api/accountant/loans", "loans"],
  // SSS / Pag-IBIG loans HR encodes (2026-11-25).
  ["/api/hr/government-loans", "government_loans"],
  ["/api/accountant/final-pay", "process_payroll"],
  ["/api/accountant/approved-overtime", "process_payroll"],  // read-only: HR-approved overtime & substitutions (2026-11-26)
  ["/api/hr/awol-cases", "awol_cases"],
  ["/api/hr/teacher-license", "teacher_license"],
  ["/api/admin/approvals", "payroll_approvals"],
  ["/api/admin/payslip-schedule", "system_configuration"],
  // Processing window enforcement (testing switch, 20261106090000): Super Admin only.
  ["/api/admin/window-enforcement", "system_configuration"],
  ["/api/admin/teacher-subsidy", "system_configuration"],
  // Per-employee work schedules (Super Admin edits; Admin and HR read).
  ["/api/admin/work-schedules", "work_schedules"],
  // Early Bird threshold, eligibility and amount, and the period winners.
  ["/api/admin/early-bird", "early_bird_incentive"],
  // Payroll Approval: HR reviews / approves (and its live stream); the
  // Accountant submits through process_payroll.
  ["/api/hr/payroll-runs", "payroll_run_approval"],
  // Final pay approvals (20261120010000): HR decides, Super Admin stand-in.
  ["/api/hr/final-pay-approvals", "payroll_run_approval"],
  ["/api/accountant/payroll-runs", "process_payroll"],
  // Payroll corrections after approval (20261022020000): the Accountant files
  // (process_payroll), HR decides (payroll_run_approval). The route checks the
  // right one per method, so the session is the requirement here.
  ["/api/payroll/corrections", null],
  // Final-payslip overrides (20261029040000): their log is read by the Super
  // Admin and HR (payroll_override "read"; only the Super Admin has "update",
  // which runs one); the review flags they raise are read and marked by
  // the Accountant (own branch), HR (run flags) and the Super Admin, which
  // the route checks per role.
  ["/api/payroll/overrides", "payroll_override"],
  ["/api/payroll/review-flags", null],
  // BIR Form 2316, the 1604-C alphalist, the generated BIR files and the
  // year-end tax annualization: the Super Admin only (bir_forms, decision
  // 2026-11-12). Every other role is refused here, again in the routes
  // (src/lib/payroll/bir-access.js) and again in the database functions.
  ["/api/payroll/bir-forms", "bir_forms"],
  ["/api/payroll/year-end-tax", "bir_forms"],
  ["/api/payroll/bir-exports", "bir_forms"],
  // Government deduction tables, read-only (2026-10-26): the Super Admin,
  // the Accountant and HR. Any write is refused (the Super Admin edits them
  // in System Configuration, /api/admin/payroll-*).
  ["/api/payroll/government-rates", "government_rates"],
  // HR / Super Admin add government rate and daily rate versions (alpha test
  // Part E); the route checks each rate type (government_rates / pay_rates).
  ["/api/payroll/rates", "government_rates"],
  // HR / Super Admin: SSS salary credit table and contribution amounts (decision 2026-11-09 #4).
  ["/api/payroll/settings", "government_rates"],
  // Unused leave conversion in final pay: read by rate readers, switched by HR / Super Admin (decision #1).
  ["/api/payroll/leave-conversion", "government_rates"],
  // Pay rates, read-only (2026-11-08): HR / Super Admin every branch, Accountant and Admin their own.
  ["/api/payroll/pay-rates", "pay_rates"],
  // Remittance (employee + employer shares, withholding tax), read-only:
  // the Accountant's branch, HR every branch (payroll_records scope).
  ["/api/payroll/remittance", "payroll_records"],
  // Basic salary changes (2026-10-26): HR only; the route also checks the role.
  ["/api/hr/salary-changes", "employee_information"],
  // Category / status / type and the leave and pay rules (Part A, 20261121010000): HR and Super Admin.
  ["/api/hr/employee-classification", "user_management"],
  ["/api/hr/classification-rules", "user_management"],
  // Incentives, overload and loans waiting for HR (20261027020000): HR decides,
  // the Accountant follows its own branch's items.
  ["/api/hr/adjustment-approvals", "payroll_approvals"],
  // Processed payslips, read-only (HR every branch; Admin its own). The route
  // also requires "payslips" to open a single payslip.
  ["/api/hr/payroll-records", "payroll_records"],
  // Tenure Pay Protection: policy, break dates, grants (HR, Admin, Super Admin).
  ["/api/hr/tenure-protection", "tenure_protection"],
  // The session's own stored notifications (every role).
  ["/api/notifications", "profile"],
  // Profile pictures (20261102020000): every role, own picture only (the
  // route takes the user from the session).
  ["/api/profile-photo", "profile"],
  // The school's Administrative Manual (2026-12-04): every role reads; the route lets only the Super Admin upload.
  ["/api/documents", "profile"],
  // "My Account" (2026-11-09): the caller's own records, every role on payroll.
  ["/api/me", "my_account"],
  // My Notices (AWOL, 2026-11-24): "profile", which a separated account keeps, so they can always reply and see the outcome.
  ["/api/me/awol-notices", "profile"],
  // Items waiting on the Super Admin as the fallback approver.
  ["/api/super-admin/fallback", "fallback_approvals"],
  ["/api/employee/payslips", "payslips"],
  ["/api/employee/timesheet", "timesheet"],
  ["/api/employee/leave-requests", "leave_approval"],
  // An employee's own overtime requests; the portal uses /api/me/overtime-requests
  // (my_account), whose PATCH (cancel) every role on payroll may send.
  ["/api/employee/overtime-requests", "leave_approval"],
  ["/api/employee/stats", "dashboard"],
];

/**
 * Reads are reads; every mutation verb maps to a write action. PATCH is
 * treated as "update" here — an archive (which the matrix calls delete) is
 * sent as PATCH { action: 'archive' }, and the handler checks that separately,
 * because only the body says which it is.
 */
const METHOD_ACTIONS = {
  GET: "read",
  HEAD: "read",
  OPTIONS: "read",
  POST: "create",
  PUT: "update",
  PATCH: "update",
  DELETE: "delete",
};

/**
 * Routes whose POST is not a creation but an action on existing data, so the
 * matrix's "update" permission is the right one to require.
 */
const POST_IS_UPDATE = [
  "/api/me/awol-notices",        // a reply to one's own AWOL notice (profile: update)
  "/api/admin/attendance",       // recording/correcting a scan
  "/api/admin/branch-employees", // assigning staff to a branch
];

/**
 * Appending to your own activity trail is not a privileged write — every role
 * that can see the Audit Logs module also records into it as it navigates
 * (src/lib/portal/audit.js). Requiring "read" keeps that working while the
 * matrix still decides who has the module at all.
 */
const POST_IS_READ = [
  "/api/admin/audit-logs",
  // A message on an item is information, never a change (2026-11-24): HR and the Admin both write it.
  "/api/branch-messages",
];

/** Portal path -> the role allowed to open it. */
const PORTAL_ROLES = {
  "/super-admin": "super_admin",
  "/admin": "admin",
  "/hr": "hr",
  "/accountant": "accountant",
  "/employee": "employee",
};

const ROLE_HOME = {
  super_admin: "/super-admin",
  admin: "/admin",
  hr: "/hr",
  accountant: "/accountant",
  employee: "/employee",
};

function moduleForPath(pathname) {
  let match = null;
  let matchedPrefix = "";

  for (const [prefix, module] of API_MODULES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      if (prefix.length > matchedPrefix.length) {
        matchedPrefix = prefix;
        match = module;
      }
    }
  }

  return { module: match, matched: Boolean(matchedPrefix) };
}

function actionForRequest(pathname, method) {
  const action = METHOD_ACTIONS[method] || "update";
  if (action === "create" && POST_IS_READ.some((p) => pathname.startsWith(p))) {
    return "read";
  }
  if (action === "create" && POST_IS_UPDATE.some((p) => pathname.startsWith(p))) {
    return "update";
  }
  return action;
}

/**
 * Reading the branch list is a label lookup every portal needs — Admin and HR
 * both render branch names on their Branch Assignment screens. Only creating,
 * editing and closing branch records is Branch Management, and that stays
 * Super Admin exclusive through the normal matrix check below.
 */
function isBranchLabelRead(pathname, method) {
  return pathname.startsWith("/api/admin/branches") && METHOD_ACTIONS[method] === "read";
}

/**
 * What an account that still has to replace its issued password may call:
 * the change itself, the session/permission lookups the change-password screen
 * makes, and nothing else. (Logout is public and never reaches this check.)
 */
const PASSWORD_CHANGE_ALLOWED = [
  "/api/legacy-auth/change-password",
  "/api/legacy-auth/change-password-otp",
  "/api/legacy-auth/session",
  "/api/rbac/me",
];

const SESSION_REJECTIONS = {
  expired: {
    code: "session_expired",
    reason: "session_expired",
    message: "Your session has expired. Please sign in again.",
  },
  replaced: {
    code: "session_replaced",
    reason: "signed_in_elsewhere",
    message: "You were signed out because your account signed in on another device or browser.",
  },
  revoked: {
    code: "session_revoked",
    reason: "account_changed",
    message: "Your account's role or branch was changed by an administrator. Please sign in again.",
  },
  archived: {
    code: "account_archived",
    reason: "account_archived",
    message: "This account has been archived and can no longer sign in.",
  },
};

/**
 * A signed cookie is only half the story: it must also still be the account's
 * active sign-in. Cookies minted before session ids existed carry none and are
 * treated as expired, so every browser signs in once more under the new rules.
 */
async function sessionRejection(session) {
  if (!session.sid) return SESSION_REJECTIONS.expired;
  const state = await checkActiveSession(session.sub, session.sid);
  return SESSION_REJECTIONS[state] || null;
}

/**
 * Requests that are not the person doing something, so they never keep an
 * idle session alive: the portals' 10-second heartbeat, and polls marked
 * with an "x-sacs-background: 1" header. The RFID terminal's keep-alive asks
 * for renewal explicitly with "x-sacs-activity: 1".
 */
const BACKGROUND_PATHS = ["/api/legacy-auth/session"];

/**
 * Routes that re-issue the session cookie themselves (change-password lifts
 * the "must change password" claim); renewing here as well could put the old
 * claim back.
 */
const SELF_ISSUING_PATHS = ["/api/legacy-auth/change-password"];

function isActivity(request, pathname) {
  if (request.headers.get("x-sacs-background") === "1") return false;
  if (BACKGROUND_PATHS.includes(pathname)) return request.headers.get("x-sacs-activity") === "1";
  return true;
}

/**
 * Idle timeout (Super Admin → Security → Session Timeout): activity pushes the
 * cookie's expiry out to "now + timeout" again, never past 8 hours from
 * sign-in (src/lib/rbac/session.js). Renewed at most once a minute, or at once
 * when the timeout setting changed.
 */
async function withRenewedSession(request, response, session, pathname) {
  if (!isActivity(request, pathname)) return response;
  if (SELF_ISSUING_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return response;

  const security = await loadSecuritySettings();
  const idle = security.session * 60;
  const remaining = Number(session.exp || 0) - Math.floor(Date.now() / 1000);
  if (Number(session.idl) === idle && remaining > idle - 60) return response;

  return reissueSession(response, session, { idle_seconds: idle });
}

/**
 * Cross-site request refusal for the API. The session cookie is SameSite=Lax,
 * which already keeps it off cross-site POST/PATCH/DELETE, but Lax still
 * sends it on a top-level cross-site GET -- and some GETs have side effects
 * (GET /api/attendance/logs closes past attendance days). Browsers label
 * every request with Sec-Fetch-Site; only a request another site started is
 * refused. A client that sends no such header (curl, tests) is unaffected,
 * and the portals' own calls are "same-origin".
 */
function isCrossSiteApiRequest(request, pathname) {
  if (!pathname.startsWith("/api/")) return false;
  return String(request.headers.get("sec-fetch-site") || "").toLowerCase() === "cross-site";
}

/**
 * Signed-in pages and API replies must never be served from the browser's
 * cache, so Back after a sign-out cannot show account data.
 */
const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
};

/** Live event streams keep "no-transform" so compression cannot buffer them. */
const STREAM_PATHS = ["/api/hr/payroll-runs/stream"];

function withNoStore(response, pathname) {
  for (const [key, value] of Object.entries(NO_STORE_HEADERS)) response.headers.set(key, value);
  if (STREAM_PATHS.includes(pathname)) {
    response.headers.set("Cache-Control", `${NO_STORE_HEADERS["Cache-Control"]}, no-transform`);
  }
  return response;
}

export async function proxy(request) {
  return withNoStore(await route(request), request.nextUrl.pathname);
}

async function route(request) {
  const { pathname } = request.nextUrl;

  if (isCrossSiteApiRequest(request, pathname)) {
    return NextResponse.json({ error: "Cross-site requests are not allowed." }, { status: 403 });
  }

  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.next();
  }

  const session = readSession(request);

  // ── Sign-in page (guest only) ──
  // A live session goes straight to its own portal, so Back, a bookmark or a
  // typed /login never shows the sign-in form to someone already signed in.
  if (pathname === "/login") {
    if (!session || !isKnownRole(session.role) || !ROLE_HOME[session.role]) {
      return NextResponse.next();
    }
    if (await sessionRejection(session)) return clearSession(NextResponse.next());
    return NextResponse.redirect(new URL(ROLE_HOME[session.role], request.url));
  }

  // ── RFID Terminal (Admin / Super Admin kiosk page) ──
  if (pathname === "/rfid-terminal" || pathname.startsWith("/rfid-terminal/")) {
    if (!session || !isKnownRole(session.role)) {
      return NextResponse.redirect(new URL("/login", request.url));
    }
    const rejection = await sessionRejection(session);
    if (rejection) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("reason", rejection.reason);
      return clearSession(NextResponse.redirect(loginUrl));
    }
    // HR, the Super Admin and the branch Admin run terminals (2026-10-21).
    if (!can(session.role, "rfid_devices", "update")) {
      return NextResponse.redirect(new URL(ROLE_HOME[session.role] || "/login", request.url));
    }
    return withRenewedSession(request, NextResponse.next(), session, pathname);
  }

  // ── Portal pages ──
  const portal = Object.keys(PORTAL_ROLES).find(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );

  if (portal) {
    if (!session || !isKnownRole(session.role)) {
      return NextResponse.redirect(new URL("/login", request.url));
    }
    const rejection = await sessionRejection(session);
    if (rejection) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("reason", rejection.reason);
      return clearSession(NextResponse.redirect(loginUrl));
    }
    if (session.role !== PORTAL_ROLES[portal]) {
      // Signed in, but this is not their portal — send them to their own.
      return NextResponse.redirect(new URL(ROLE_HOME[session.role] || "/login", request.url));
    }
    return withRenewedSession(request, NextResponse.next(), session, pathname);
  }

  // ── API routes ──
  if (!pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  // An RFID terminal tap on the kiosk's own session (src/lib/auth/kiosk-session.js):
  // it outlives the unlocking Admin's 8-hour sign-in and is not replaced by
  // that Admin signing in elsewhere. Without a valid one, the tap falls
  // through to the ordinary session check below.
  const kiosk = readKioskSession(request);
  if (kiosk) {
    const refusal = await kioskRefusal(kiosk);
    if (refusal) {
      return clearKioskSession(NextResponse.json(
        { error: "The RFID terminal was signed out. Unlock it again.", code: refusal },
        { status: 401 },
      ));
    }
    // The terminal is a device (Admin / Super Admin): its taps need
    // rfid_devices, not attendance management, which is HR's (2026-10-20).
    if (!can(kiosk.role, "rfid_devices", "update")) {
      return NextResponse.json({ error: "You do not have permission to perform this action." }, { status: 403 });
    }
    return NextResponse.next();
  }

  if (!session || !isKnownRole(session.role)) {
    return NextResponse.json(
      { error: "Your session has expired. Please sign in again." },
      { status: 401 },
    );
  }

  const rejection = await sessionRejection(session);
  if (rejection) {
    return clearSession(
      NextResponse.json({ error: rejection.message, code: rejection.code }, { status: 401 }),
    );
  }

  if (session.pwd && !PASSWORD_CHANGE_ALLOWED.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.json(
      {
        error: "Change your default password before using the system.",
        code: "password_change_required",
      },
      { status: 403 },
    );
  }

  const mapped = moduleForPath(pathname);
  const { matched } = mapped;
  // A tap from the RFID Terminal (it always sends the kiosk header) is a
  // device action of the Admin / Super Admin running it, not attendance
  // management, which is HR's (2026-10-20). The route never treats such a
  // tap as manual entry.
  const routeModule = pathname === "/api/admin/attendance" && request.method === "POST" && request.headers.get(KIOSK_HEADER) === "1"
    ? "rfid_devices"
    // Appending one's own UI movement is every role's (the route stamps the branch).
    : pathname === "/api/admin/audit-logs" && request.method === "POST"
      ? "profile"
      // The Super Admin's override of an approved Final payslip
      // (2026-10-29) is a PATCH of the payroll route; the route accepts only
      // action "override_final" from payroll_override, every other action
      // still needs process_payroll.
      : pathname === "/api/accountant/payroll" && request.method === "PATCH"
          && !can(session.role, "process_payroll", "update") && can(session.role, "payroll_override", "update")
        ? "payroll_override"
        : mapped.module;

  // An unmapped /api path is a mistake, not a free pass: fail closed so a new
  // route cannot ship unguarded by accident.
  if (!matched) {
    return NextResponse.json(
      { error: "You do not have permission to perform this action." },
      { status: 403 },
    );
  }

  // module === null means "authenticated session is the whole requirement"
  // (currently just /api/rbac/me, which derives everything from the cookie).
  if (routeModule === null) {
    return withRenewedSession(request, NextResponse.next(), session, pathname);
  }

  if (isBranchLabelRead(pathname, request.method)) {
    return withRenewedSession(request, NextResponse.next(), session, pathname);
  }

  const action = actionForRequest(pathname, request.method);

  if (!can(session.role, routeModule, action)) {
    return NextResponse.json(
      { error: "You do not have permission to perform this action." },
      { status: 403 },
    );
  }

  return withRenewedSession(request, NextResponse.next(), session, pathname);
}
