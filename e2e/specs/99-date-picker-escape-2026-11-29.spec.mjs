// Escape in a date picker (owner's check, 2026-11-29): Escape closes only the
// open calendar; the dialog or date-range box around it stays open and every
// value already entered (typed text, picked dates) stays.
//   1. a form dialog: HR > Edit employee (typed address + date of birth)
//   2. a filter bar: HR > Attendance > the date range box (From picked, not applied yet)
import { test, expect } from "../support/test.mjs";
import { as } from "../support/auth.mjs";
import { step } from "../support/banner.mjs";
import { main, settle } from "../support/portal.mjs";
import { pickDate } from "../support/flow.mjs";

const calendars = (page) => page.locator('[data-radix-popper-content-wrapper] [data-slot="calendar"]');
const label = (key) => { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }); };

test("Escape closes only the calendar: in a dialog and in the filter-bar date range", async ({ page, monitor }) => {
  await step(page, "HR > Edit employee: type the address, pick a birth date, open the calendar again, press Escape", async () => {
    monitor.at("HR > Edit employee > Escape in the date picker");
    await as(page, "hr", "hr-employees");
    await main(page).locator("tr", { hasText: "Ana" }).first().getByRole("button", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog");
    const address = dialog.locator("#emp-form-address");
    await address.fill("E2E Escape check, Antipolo");
    const birth = dialog.locator("#emp-form-date_of_birth");
    await pickDate(page, birth, "1991-03-01");
    await expect(birth).toContainText(label("1991-03-01"));
    await birth.click();
    await expect(calendars(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(calendars(page)).toHaveCount(0);
    await expect(dialog, "Escape in the calendar closed the dialog").toBeVisible();
    await expect(address, "Escape lost the typed address").toHaveValue("E2E Escape check, Antipolo");
    await expect(birth, "Escape lost the picked birth date").toContainText(label("1991-03-01"));
    // A second Escape (no calendar open) is the dialog's own: it closes the dialog.
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  await step(page, "HR > Attendance > date range: pick From, open the calendar again, press Escape", async () => {
    monitor.at("HR > Attendance > Escape in the range's date picker");
    await as(page, "hr", "hr-attendance");
    await settle(page);
    const rangeButton = main(page).locator("#hr_att-range-range");
    await rangeButton.click();
    const box = page.locator("[data-radix-popper-content-wrapper]").filter({ has: page.locator("#hr_att-range-from") });
    await expect(box).toBeVisible();
    const from = box.locator("#hr_att-range-from");
    const day = (await from.innerText()).trim();
    await from.click();
    await expect(calendars(page)).toHaveCount(1);
    // Pick another day than the one shown (the 3rd or the 4th of the month on screen), so the draft differs from the filter.
    const target = calendars(page).locator('td[data-day]:not([data-outside]):not([data-disabled]):not([data-selected]) button').first();
    const iso = await target.locator("xpath=..").getAttribute("data-day");
    await target.click();
    await expect(calendars(page)).toHaveCount(0);
    await expect(from).toContainText(label(iso));
    expect(label(iso)).not.toBe(day);
    await from.click();
    await expect(calendars(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(calendars(page)).toHaveCount(0);
    await expect(box, "Escape in the calendar closed the date range box").toBeVisible();
    await expect(from, "Escape lost the picked From date").toContainText(label(iso));
    // Escape again (no calendar open) is the range box's: it closes and the unapplied draft is dropped (Cancel).
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();
  });
});
