// Helpers for the business-flow specs.
import { expect } from "@playwright/test";
import { settle } from "./portal.mjs";

/** Answer the open confirmation (AlertDialog) with its action button. */
export async function confirm(page, label) {
  const dialog = page.locator('[role="alertdialog"]:visible, [role="dialog"]:visible').last();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: label, exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 30000 });
  await settle(page);
}

/** JSON from an API route with this page's session. */
export async function api(page, method, path, body) {
  const res = await page.request.fetch(path, { method, data: body, headers: body ? { "Content-Type": "application/json" } : {} });
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  return { status: res.status(), ok: res.ok(), data };
}

/** Reload and wait for the page to settle again. */
export async function refresh(page) {
  await page.reload();
  await page.locator("#portal-main").waitFor();
  await settle(page);
}

/** The latest toast text (sonner). */
export async function lastToast(page) {
  const toasts = page.locator("[data-sonner-toast]");
  await toasts.first().waitFor({ timeout: 15000 }).catch(() => {});
  return (await toasts.allInnerTexts()).join(" | ");
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * Pick a "YYYY-MM-DD" day in a DatePicker (a button that opens a calendar
 * with month / year dropdowns).
 */
export async function pickDate(page, trigger, key) {
  const [y, m, d] = key.split("-").map(Number);
  // A Select chosen just before may still be closing and swallow the click
  // (flaky in the full run 2026-10-22): wait for it, and click again if the
  // calendar did not open.
  await expect(page.getByRole("listbox")).toHaveCount(0);
  const pop = page.locator("[data-radix-popper-content-wrapper]:visible").last();
  await trigger.click();
  if (!(await pop.waitFor({ timeout: 3000 }).then(() => true, () => false))) {
    await trigger.click();
    await pop.waitFor();
  }
  const selects = pop.locator("select");
  if (await selects.count() >= 2) {
    await selects.nth(1).selectOption(String(y)).catch(() => {});
    await selects.nth(0).selectOption({ label: MONTHS[m - 1].slice(0, 3) }).catch(async () => {
      await selects.nth(0).selectOption(String(m - 1)).catch(() => {});
    });
  }
  const label = new RegExp(`${MONTHS[m - 1]} ${d}(st|nd|rd|th)?, ${y}`);
  await pop.getByRole("button", { name: label }).first().click();
  await expect(pop).toBeHidden();
}

/** Today in Manila plus `days`, as "YYYY-MM-DD". */
export function manilaDay(days = 0) {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  now.setUTCDate(now.getUTCDate() + days);
  return now.toISOString().slice(0, 10);
}

/** Choose an option in a Radix Select by its trigger. */
export async function choose(page, trigger, option) {
  await trigger.click();
  await page.getByRole("option", { name: option }).first().click();
}

/**
 * Part H (2026-11-22): write a decision's remark in a RemarkField (`prefix` is
 * its id, e.g. "pa-remark"): a preset by its label, or "Other" with the text.
 */
export async function writeRemark(page, prefix, text, { preset = null } = {}) {
  await choose(page, page.locator(`#${prefix}-preset`), preset || "Other (write your own)");
  if (text) await page.locator(`#${prefix}-extra`).fill(text);
}

/**
 * Leave & Overtime (2026-11-22): open "New request", choose the type
 * ("leave" | "half" | "overtime") and return the dialog's form.
 */
// Attendance correction is no longer a New request type (2026-12-04): My Attendance > Request correction.
const REQUEST_TYPE = { leave: "Leave (whole days)", half: "Half day", overtime: "Overtime" };
export async function newRequest(page, type = "leave") {
  const dialog = page.getByRole("dialog", { name: "New request" });
  await page.locator("#portal-main").getByTestId("new-request").click();
  // The lists load just after the page: a click that lands mid re-render is clicked once more.
  if (!(await dialog.isVisible().catch(() => false))) {
    await page.waitForTimeout(800);
    if (!(await dialog.isVisible().catch(() => false))) await page.locator("#portal-main").getByTestId("new-request").click();
  }
  await expect(dialog).toBeVisible();
  await choose(page, dialog.locator("#new-request-type"), REQUEST_TYPE[type]);
  return dialog.locator("form").first();
}

/** Leave & Overtime: show a tab ("Leave" | "Half day" | "Overtime"; its pending count follows the name). */
export async function requestTab(page, name) {
  await page.locator("#portal-main").getByRole("tab", { name: new RegExp(`^${name}`) }).click();
  await settle(page);
}

/** A date key as the tables show it (b978d69): "2026-11-26" -> "Nov 26, 2026". */
const SHOWN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function shownDay(key) {
  const [y, m, d] = String(key || "").slice(0, 10).split("-").map(Number);
  return y && m && d ? `${SHOWN_MONTHS[m - 1]} ${d}, ${y}` : String(key || "");
}
