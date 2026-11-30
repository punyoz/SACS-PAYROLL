"use client";

import * as React from "react";
import { toast } from "sonner";
import { BarsLoader } from "@/components/vengeance/bars-loader";
import { AUTH_CONTEXT_KEY, ROLE_ROUTES, readAuthContext } from "@/app/login/auth-context";
import { systemName } from "@/lib/org-name-format";
import { apiFetch, clearLocalSession, endServerSession, hardNavigate, replaceNavigate, requirePasswordChange } from "@/lib/portal/api";

/**
 * The signed-in person, for a React portal. The same checks the legacy
 * portals run at boot and while open (public/legacy/js/app.js initApp() and
 * js/rbac.js):
 *
 *   - no stored sign-in context -> /login
 *   - /api/rbac/me says another role -> that role's portal
 *   - the account must replace its issued password -> the existing
 *     change-password screen (the legacy one, in a frame) until it is done
 *   - a 10-second heartbeat while the tab is visible, and on focus, so a
 *     sign-in elsewhere ends this one within seconds
 *   - the context follows edits made in another tab
 *
 * The stored context is display-only; the signed HttpOnly cookie is what the
 * API authorizes by (src/proxy.js).
 */

const SessionContext = React.createContext(null);

const HEARTBEAT_MS = 10000;
const MAX_HISTORY = 30;
const ACTIVITY_RENEW_MS = 60000;

/**
 * Leave for /login with the server session ended first: /login sends a live
 * session straight back to its portal (src/proxy.js), so it must be gone
 * before the sign-in page is requested.
 */
async function leaveToLogin(options) {
  clearLocalSession();
  await endServerSession(options);
  replaceNavigate("/login");
}

function persistContext(next) {
  try {
    if (next) localStorage.setItem(AUTH_CONTEXT_KEY, JSON.stringify(next));
    else localStorage.removeItem(AUTH_CONTEXT_KEY);
  } catch {
    // storage blocked: this tab keeps its copy
  }
}

export function PortalSessionProvider({ role, children, gate: Gate }) {
  const [ctx, setCtx] = React.useState(null);
  const [me, setMe] = React.useState(null);
  const [ready, setReady] = React.useState(false);
  const [notifications, setNotifications] = React.useState([]);
  const [unread, setUnread] = React.useState(0);

  // Boot: the stored context first (instant names), then the signed session.
  React.useEffect(() => {
    let stored = readAuthContext();
    if (!stored || !stored.role) {
      leaveToLogin();
      return;
    }
    // The proxy already verified the cookie owns this portal; repair a stale
    // local role instead of bouncing between portals on it.
    if (stored.role !== role) {
      stored = { ...stored, role };
      persistContext(stored);
    }
    setCtx(stored);
    setReady(true);

    let cancelled = false;
    apiFetch("/api/rbac/me", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((data) => {
        if (cancelled || !data?.user) return;
        if (data.user.role !== role) {
          hardNavigate(ROLE_ROUTES[data.user.role] || "/login");
          return;
        }
        setMe(data);
        // The session is authoritative for the password gate too.
        const mustChange = Boolean(data.user.must_change_password);
        const latest = readAuthContext() || stored;
        if (Boolean(latest.must_change_password) !== mustChange) {
          const next = { ...latest, must_change_password: mustChange };
          persistContext(next);
          setCtx(next);
        }
      });
    return () => { cancelled = true; };
  }, [role]);

  // Heartbeat: a newer sign-in elsewhere, or a reset to the issued password.
  React.useEffect(() => {
    if (!ready) return undefined;
    let inFlight = false;
    const check = () => {
      if (inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      apiFetch("/api/legacy-auth/session", { method: "GET", cache: "no-store", credentials: "same-origin" })
        .then((res) => (res.ok ? res.json().catch(() => null) : null))
        .then((body) => {
          if (body?.must_change_password && !readAuthContext()?.must_change_password) requirePasswordChange();
        })
        .catch(() => {})
        .finally(() => { inFlight = false; });
    };
    const timer = setInterval(check, HEARTBEAT_MS);
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
    };
  }, [ready]);

  // Typing or clicking is activity too. A long form never reaches the server
  // until it is saved, so the idle timeout used to end the session under
  // someone filling it in, and the save then lost every field (scenario X-03,
  // 2026-10-22). Real input renews the session at most once a minute, the way
  // the RFID terminal's keep-alive does; the 8-hour limit still applies.
  React.useEffect(() => {
    if (!ready) return undefined;
    let last = Date.now();
    const onInput = () => {
      if (Date.now() - last < ACTIVITY_RENEW_MS) return;
      last = Date.now();
      fetch("/api/legacy-auth/session", { headers: { "x-sacs-activity": "1" }, cache: "no-store", credentials: "same-origin" }).catch(() => {});
    };
    window.addEventListener("keydown", onInput, true);
    window.addEventListener("pointerdown", onInput, true);
    return () => {
      window.removeEventListener("keydown", onInput, true);
      window.removeEventListener("pointerdown", onInput, true);
    };
  }, [ready]);

  // Another tab (or the password-gate frame) changed the stored context.
  React.useEffect(() => {
    const onStorage = (event) => {
      if (event.key !== AUTH_CONTEXT_KEY) return;
      const next = readAuthContext();
      if (!next) {
        leaveToLogin();
        return;
      }
      setCtx(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Restored from the back/forward cache (Back after signing out): re-check
  // the sign-in before anything cached stays on screen.
  React.useEffect(() => {
    const onPageShow = (event) => {
      if (!event.persisted) return;
      if (!readAuthContext()) {
        replaceNavigate("/login");
        return;
      }
      fetch("/api/rbac/me", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null)
        .then((data) => {
          if (!data?.user) replaceNavigate("/login");
          else if (data.user.role !== role) replaceNavigate(ROLE_ROUTES[data.user.role] || "/login");
        });
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [role]);

  const updateContext = React.useCallback((patch) => {
    setCtx((current) => {
      const next = typeof patch === "function" ? patch(current) : { ...current, ...patch };
      persistContext(next);
      return next;
    });
  }, []);

  const logout = React.useCallback(async () => {
    persistContext(null);
    try {
      Object.keys(ROLE_ROUTES).forEach((r) => localStorage.removeItem(`sacs-active-page-${r}`));
    } catch {
      // private mode
    }
    // The person chose to sign out: end the sign-in on the server too.
    await leaveToLogin({ signOut: true });
  }, []);

  /**
   * Toast + the bell's history (pushNotification, app.js). Colours (alpha
   * test B4): success green, error red, warning amber, info blue. The same
   * message again replaces the one on screen instead of stacking (its id),
   * and only once in the bell.
   */
  const notify = React.useCallback((title, description, type = "success") => {
    const show = type === "error" ? toast.error : type === "warning" ? toast.warning : type === "info" ? toast.info : toast.success;
    const id = `${type}|${title}|${description || ""}`;
    show(title, { id, ...(description ? { description } : {}) });
    let repeated = false;
    setNotifications((list) => {
      const first = list[0];
      repeated = Boolean(first && first.title === title && first.description === description && first.type === type && Date.now() - first.time.getTime() < 10000);
      return repeated ? [{ ...first, time: new Date() }, ...list.slice(1)] : [{ title, description, type, time: new Date() }, ...list].slice(0, MAX_HISTORY);
    });
    setUnread((n) => (repeated ? n : n + 1));
  }, []);

  const can = React.useCallback((module, action = "read") => {
    const perms = me?.permissions?.[module];
    // Until /api/rbac/me answers, show the portal's own modules; the API
    // guards still decide every request.
    if (!me) return true;
    return Boolean(perms?.actions?.includes(String(action).toLowerCase()));
  }, [me]);

  const value = React.useMemo(() => ({
    role,
    ctx,
    me,
    updateContext,
    logout,
    can,
    notify,
    notifications,
    unread,
    markRead: () => setUnread(0),
  }), [role, ctx, me, updateContext, logout, can, notify, notifications, unread]);

  if (!ready || !ctx) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <BarsLoader label="Loading your portal…" showLabel />
      </div>
    );
  }

  if (ctx.must_change_password && Gate) {
    return <Gate role={role} ctx={ctx} updateContext={updateContext} logout={logout} />;
  }

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/**
 * "<Organization name> Payroll" for the header and payslips (Super Admin →
 * System Configuration → Organization name, via /api/rbac/me). "SACS
 * Payroll" until it answers, and outside a portal.
 */
export function useSystemName() {
  const value = React.useContext(SessionContext);
  return systemName(value?.me?.org_name);
}

export function usePortalSession() {
  const value = React.useContext(SessionContext);
  if (!value) throw new Error("usePortalSession must be used inside <PortalSessionProvider>.");
  return value;
}

/**
 * The page a portal had open, kept per role exactly where the legacy portals
 * keep it (localStorage "sacs-active-page-<role>"), so sign-out clears it.
 */
/**
 * Page ids that no longer exist (the employee-side "My BIR Form 2316",
 * removed 2026-11-12: the BIR forms are the Super Admin's only). An old link
 * to one shows the normal "Page not found" screen, not a quiet redirect.
 */
export const RETIRED_PAGE_IDS = Object.freeze(["emp-bir", "hr-my-bir", "ac-my-bir"]);
/** The page value while a retired page's link is open (AppShell shows the 404 screen). */
export const NOT_FOUND_PAGE = "page-not-found";

/**
 * moved: old page ids and where they open now ({ "old-id": "new-id" } or { "old-id": { page, params } }).
 * Applied when the address is first read, after the first render: rewriting the address while rendering
 * reached the router before it started ("Router action dispatched before initialization", 2026-11-25).
 */
/** Which page to open first: the address (?page=, old ids moved), else the last one opened, else `fallback`. */
function startPage(key, pages, fallback, moved) {
  if (typeof window === "undefined") return fallback;
  try {
    let fromUrl = new URLSearchParams(window.location.search).get("page");
    const to = fromUrl && moved ? moved[fromUrl] : null;
    // A move that adds params (pa_section, ...) waits for the effect to write them, so the page reads them on mount.
    if (to && typeof to !== "string" && Object.keys(to.params || {}).length) return fallback;
    if (to) fromUrl = typeof to === "string" ? to : to.page;
    if (fromUrl && RETIRED_PAGE_IDS.includes(fromUrl)) return NOT_FOUND_PAGE;
    const saved = fromUrl || localStorage.getItem(key);
    return saved && pages.includes(saved) ? saved : fallback;
  } catch {
    return fallback; // storage blocked
  }
}

export function usePersistedPage(role, pages, fallback, moved = null) {
  const key = `sacs-active-page-${role}`;
  // The page in the address from the first render (2026-11-29): the portal mounts only on the client, after the
  // session is ready, so reading it here is safe; starting on `fallback` mounted the dashboard first on every page
  // and fired its API calls too. The effect below still rewrites moved addresses and stamps the history entry.
  const [page, setPageState] = React.useState(() => startPage(key, pages, fallback, moved));
  const pageRef = React.useRef(page);

  const urlWithPage = (next) => {
    const params = new URLSearchParams(window.location.search);
    params.set("page", next);
    return `${window.location.pathname}?${params.toString()}`;
  };

  React.useEffect(() => {
    try {
      let fromUrl = new URLSearchParams(window.location.search).get("page");
      const to = fromUrl && moved ? moved[fromUrl] : null;
      if (to) {
        const target = typeof to === "string" ? { page: to, params: {} } : to;
        const params = new URLSearchParams(window.location.search);
        params.set("page", target.page);
        Object.entries(target.params || {}).forEach(([k, v]) => params.set(k, v));
        window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params.toString()}`);
        fromUrl = target.page;
      }
      if (fromUrl && RETIRED_PAGE_IDS.includes(fromUrl)) {
        setPageState(NOT_FOUND_PAGE);
        pageRef.current = NOT_FOUND_PAGE;
      }
      const saved = fromUrl || localStorage.getItem(key);
      if (pageRef.current !== NOT_FOUND_PAGE && saved && pages.includes(saved)) {
        setPageState(saved);
        pageRef.current = saved;
      }
    } catch {
      // storage blocked
    }
    // Stamp the first entry with its page, so Back can return to it (an old
    // link to a retired page keeps its own address).
    if (pageRef.current !== NOT_FOUND_PAGE) window.history.replaceState(window.history.state, "", urlWithPage(pageRef.current));

    // Back / Forward between portal pages: show the page the entry names.
    const onPopState = () => {
      const fromUrl = new URLSearchParams(window.location.search).get("page");
      const next = fromUrl && RETIRED_PAGE_IDS.includes(fromUrl) ? NOT_FOUND_PAGE : fromUrl && pages.includes(fromUrl) ? fromUrl : fallback;
      pageRef.current = next;
      setPageState(next);
      if (next !== NOT_FOUND_PAGE) {
        try { localStorage.setItem(key, next); } catch { /* storage blocked */ }
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
    // pages is a constant list per portal
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  /** A new page is a new history entry; { replace: true } for redirects. */
  const setPage = React.useCallback((next, { replace = false } = {}) => {
    const same = next === pageRef.current;
    pageRef.current = next;
    setPageState(next);
    try { localStorage.setItem(key, next); } catch { /* storage blocked */ }
    // ?page= keeps a refresh or a shared link on the same page.
    if (replace || same) window.history.replaceState(window.history.state, "", urlWithPage(next));
    else window.history.pushState(null, "", urlWithPage(next));
    window.scrollTo?.({ top: 0 });
  }, [key]);

  return [page, setPage];
}
