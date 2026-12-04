// Shared by the fast scenarios (e2e/fast): the people scenario 1 creates, a
// sign-in once per account (saved session), and a context per role.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { TEST_OTP } from "../accounts.mjs";
import { plantOtp } from "../support/db.mjs";

export const FAST_DIR = join(process.cwd(), "test-results", "fast");
const AUTH = join(FAST_DIR, "auth");
const PEOPLE = join(FAST_DIR, "people.json");

export const BOOT_SA = { email: "sa.fast@e2e.test", password: "Fast-SuperAdmin#2026", portal: "/super-admin" };
export const NEW_PASSWORD = "Fast-Changed#2026x";
const PORTAL = { super_admin: "/super-admin", admin: "/admin", hr: "/hr", accountant: "/accountant", employee: "/employee" };

/** One run's tag, letters only (names refuse digits). Kept in people.json so reruns reuse the same people. */
export function people() {
  if (!existsSync(PEOPLE)) return {};
  return JSON.parse(readFileSync(PEOPLE, "utf8"));
}
export function savePerson(key, value) {
  mkdirSync(FAST_DIR, { recursive: true });
  const all = people();
  all[key] = { ...(all[key] || {}), ...value };
  writeFileSync(PEOPLE, JSON.stringify(all, null, 2));
  return all[key];
}
export function person(key) {
  const p = people()[key];
  if (!p) throw new Error(`scenario 1 has not created "${key}" yet`);
  return p;
}

const stateFile = (key) => join(AUTH, `${key}.json`);
function sessionUsable(key) {
  try {
    const state = JSON.parse(readFileSync(stateFile(key), "utf8"));
    const cookie = state.cookies.find((c) => c.name === "sacs-session");
    const payload = JSON.parse(Buffer.from(String(cookie?.value || "").split(".")[0], "base64url").toString("utf8"));
    return Number(payload.exp || 0) - Date.now() / 1000 > 5 * 60;
  } catch {
    return false;
  }
}

/** The real login screen: password, then the emailed code (planted locally); a first sign-in changes the password. */
export async function signInThroughUi(page, { email, password, role }) {
  await plantOtp(email);
  await page.goto("/login");
  await page.locator("#login-identity").fill(email);
  await page.locator("#login-password").fill(password);
  await expect(page.locator("#login-password")).toHaveValue(password);
  await page.locator("form button[type=submit]").first().click();
  await page.locator("#login-code").click();
  await page.keyboard.type(TEST_OTP);
  const portal = PORTAL[role];
  const where = await Promise.race([
    page.locator("#cp-current").waitFor({ timeout: 20000 }).then(() => "change"),
    page.locator("#portal-main").waitFor({ timeout: 20000 }).then(() => "portal"),
  ]);
  expect(new URL(page.url()).pathname.startsWith(portal), `lands in ${portal}`).toBe(true);
  if (where === "change") {
    await page.fill("#cp-current", password);
    await page.fill("#cp-new", NEW_PASSWORD);
    await page.fill("#cp-confirm", NEW_PASSWORD);
    await page.locator("form button[type=submit]").first().click();
    await page.waitForURL((u) => u.pathname.startsWith(portal), { timeout: 20000 });
  }
  await page.locator("#portal-main").waitFor({ timeout: 20000 });
}

/**
 * A page signed in as `key` ("sa" or a person scenario 1 made), on `pageId`.
 * Signs in through the UI only when no usable saved session exists.
 */
export async function open(browser, key, pageId) {
  const who = key === "sa" ? { ...BOOT_SA, role: "super_admin" } : person(key);
  const context = await browser.newContext(sessionUsable(key) ? { storageState: stateFile(key) } : {});
  const page = await context.newPage();
  watch(page);
  if (!sessionUsable(key)) {
    await signInThroughUi(page, { email: who.email, password: who.changed ? NEW_PASSWORD : who.password, role: who.role });
    if (key !== "sa") savePerson(key, { changed: true });
    mkdirSync(AUTH, { recursive: true });
    await context.storageState({ path: stateFile(key) });
  }
  if (pageId) await go(page, PORTAL[who.role], pageId);
  else if (page.url() === "about:blank") { await page.goto(PORTAL[who.role]); await page.locator("#portal-main").waitFor(); }
  return page;
}

/** Open a portal page by id and wait for it to settle. */
export async function go(page, portal, pageId) {
  await page.goto(`${portal}?page=${pageId}`);
  await page.locator("#portal-main").waitFor();
  await settle(page);
}

/** No spinner / skeleton left in the main area. */
export async function settle(page) {
  const busy = page.locator('#portal-main [aria-busy="true"], #portal-main .animate-spin, #portal-main [data-slot="skeleton"]');
  await expect(busy).toHaveCount(0, { timeout: 15000 }).catch(() => {});
}

/** Server errors fail the scenario (a 5xx is always a bug); console noise is only logged. */
export const serverErrors = [];
function watch(page) {
  page.on("response", (r) => {
    if (r.status() >= 500 && new URL(r.url()).pathname.startsWith("/api/")) serverErrors.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
}
export function expectNoServerErrors() {
  const seen = serverErrors.splice(0);
  expect(seen, "server errors (5xx)").toEqual([]);
}

export const main = (page) => page.locator("#portal-main");

/** Radix Select by its trigger. */
export async function choose(page, trigger, option) {
  await trigger.click();
  await page.getByRole("option", { name: option }).first().click();
}

/** Letters only, from the clock: names refuse digits. */
export function letters(n = Date.now()) {
  return String(n).slice(-6).replace(/\d/g, (d) => "bcdfghjklm"[d]);
}

/** Today in Manila plus `days`, "YYYY-MM-DD". */
export function manilaDay(days = 0) {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  now.setUTCDate(now.getUTCDate() + days);
  return now.toISOString().slice(0, 10);
}

/** "2026-11-26" -> "Nov 26, 2026" (how tables show dates). */
export function shownDay(key) {
  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const [y, m, d] = String(key).slice(0, 10).split("-").map(Number);
  return `${M[m - 1]} ${d}, ${y}`;
}

/** HR > Incentives & cash advances: decide every item shown (or only `who`'s), one by one, with the first preset. */
export async function hrDecidesAdjustments(page, { decision = "Approve", who = null } = {}) {
  await go(page, "/hr", "hr-adjustment-approvals");
  const esc = (t) => t.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  const name = new RegExp("^" + decision + " .* for " + (who ? esc(who) : ".+") + "$", "i");
  for (let i = 0; i < 30; i += 1) {
    const button = main(page).getByRole("button", { name }).first();
    if (!(await button.count())) break;
    await button.click();
    const d = page.getByRole("dialog");
    await d.locator("#adj-remark-preset").click();
    await page.getByRole("option").filter({ hasNotText: /^Other/ }).first().click();
    await d.getByRole("button", { name: decision, exact: true }).click();
    await expect(d).toBeHidden();
    await settle(page);
  }
}

/** Searchable select (paged list): type the name in its search box, then click the option. */
export async function chooseSearch(page, trigger, text) {
  await trigger.click();
  await page.locator('input[placeholder^="Search"]:visible').last().fill(text);
  await page.getByRole("option", { name: new RegExp(text, "i") }).first().click();
}
