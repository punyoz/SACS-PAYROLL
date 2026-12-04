// Scenario 10: the Super Admin uploads a manual version (the local copy has no
// stored files); it opens in My Account for every role; the main exports open
// (a real PDF / Excel file each).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { pickDate } from "../support/flow.mjs";
import { db, rows } from "../support/db.mjs";
import { FAST_DIR, expectNoServerErrors, main, manilaDay, open, people } from "./lib.mjs";

test.describe.configure({ mode: "serial" });
const LABEL = `Fast run ${people().tag.v}`;
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

test("10a. the Super Admin uploads a manual version; it opens in My Account for every role", async ({ browser }) => {
  if (!(await rows(db().from("school_documents").select("id").eq("version_label", LABEL))).length) {
    const sa = await open(browser, "sa", "sa-documents");
    const file = join(FAST_DIR, "manual.pdf");
    writeFileSync(file, PDF);
    await main(sa).locator("#doc-file").setInputFiles(file);
    await main(sa).locator("#doc-label").fill(LABEL);
    await pickDate(sa, main(sa).locator("#doc-effective"), manilaDay(0));
    await main(sa).getByRole("button", { name: "Upload new version" }).click();
    await expect.poll(async () => (await rows(db().from("school_documents").select("id").eq("version_label", LABEL))).length).toBe(1);
  }
  for (const [key, pageId] of [["sa", "sa-manual"], ["hr", "hr-manual"], ["acct", "ac-manual"], ["admin", "adm-manual"], ["staff", "emp-manual"]]) {
    const page = await open(browser, key, pageId);
    await expect(main(page).getByTestId("manual-version"), `${key}: the current version`).toContainText(LABEL);
    await expect(main(page).getByTestId("manual-frame"), `${key}: the PDF shows`).toBeVisible({ timeout: 15000 });
    await page.context().close();
  }
  expectNoServerErrors();
});

test("10b. the main exports open (PDF and Excel)", async ({ browser }) => {
  for (const [key, pageId] of [["hr", "hr-reports"], ["acct", "ac-records"], ["admin", "adm-payroll"]]) {
    const page = await open(browser, key, pageId);
    for (const [format, magic] of [["PDF", "%PDF"], ["Excel", "PK"]]) {
      const button = main(page).getByRole("button", { name: new RegExp(`^Export .* to ${format}$`) }).first();
      await expect(button, `${pageId}: ${format}`).toBeEnabled({ timeout: 15000 });
      const download = page.waitForEvent("download", { timeout: 30000 });
      await button.click();
      const file = join(FAST_DIR, `export-${pageId}.${format === "PDF" ? "pdf" : "xlsx"}`);
      await (await download).saveAs(file);
      expect(readFileSync(file).subarray(0, magic.length).toString("latin1"), `${pageId}: a real ${format} file`).toBe(magic);
    }
    await page.context().close();
  }
  expectNoServerErrors();
});
