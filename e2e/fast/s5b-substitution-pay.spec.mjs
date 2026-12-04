// Scenario 5, part 2 (after payroll): Fiona's December 1-15 payslip pays the
// substitution as overtime (her own payslip PDF).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { pdfText } from "../support/pdf-text.mjs";
import { FAST_DIR, expectNoServerErrors, main, open } from "./lib.mjs";

test("5b. Fiona's December 1-15 payslip has the substitution (overtime) line", async ({ browser }) => {
  const page = await open(browser, "faculty", "emp-payslips");
  const row = main(page).getByRole("row").filter({ hasText: "December 1-15" }).first();
  if (!(await row.getByRole("button", { name: "Showing" }).count())) await row.getByRole("button", { name: "View" }).click();
  await expect(main(page)).toContainText(/Substitut/i);
  const download = page.waitForEvent("download");
  await main(page).getByRole("button", { name: "Download PDF" }).click();
  const file = join(FAST_DIR, "payslip-fiona-dec-1-15.pdf");
  await (await download).saveAs(file);
  expect(await pdfText(readFileSync(file))).toMatch(/Substitut[^₱]*₱[\d,]+\.\d\d/i);
  expectNoServerErrors();
});
