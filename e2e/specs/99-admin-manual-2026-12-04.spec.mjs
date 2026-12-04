// The Administrative and Employee Manual (2026-12-04): My Account → Administrative Manual for every role,
// the PDF loads from a private bucket through a signed URL; signed out is refused; only the Super Admin
// uploads (System → Documents) and earlier versions stay listed. Screenshots go to screenshots/2026-12-04-manual/.
//
// Needs a version on the local stack first:
//   node scripts/documents/upload-manual.mjs --target local --label "SY 2022-2023" --effective 2026-12-04 --apply
//   E2E_RESET=0 E2E_HEADLESS=1 E2E_SLOWMO=0 npx playwright test e2e/specs/99-admin-manual-2026-12-04.spec.mjs --project=desktop
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "../support/test.mjs";
import { as } from "../support/auth.mjs";
import { step } from "../support/banner.mjs";
import { main, settle } from "../support/portal.mjs";
import { api } from "../support/flow.mjs";
import { db } from "../support/db.mjs";

test.describe.configure({ mode: "serial" });

const OUT = join(process.cwd(), "screenshots", "2026-12-04-manual");
mkdirSync(OUT, { recursive: true });
const PAGES = { employee: "emp-manual", hr: "hr-manual", accountant: "ac-manual", admin: "adm-manual", super_admin: "sa-manual" };

test("every role: My Account → Administrative Manual shows the current version and the PDF", async ({ page }) => {
  const { data: versions } = await db().from("school_documents").select("id").limit(1);
  if (!versions?.length) {
    // A fresh local stack: the manual as the initial version (scripts/documents/upload-manual.mjs does the same).
    const pdf = existsSync("docs/manual/ADMINISTRATIVE-MANUAL.pdf") ? readFileSync("docs/manual/ADMINISTRATIVE-MANUAL.pdf") : Buffer.from("%PDF-1.4\n%e2e\n");
    const path = `administrative_manual/${crypto.randomUUID()}.pdf`;
    const up = await db().storage.from("school-documents").upload(path, pdf, { contentType: "application/pdf" });
    expect(up.error).toBeNull();
    const row = await db().from("school_documents").insert({ kind: "administrative_manual", version_label: "SY 2022-2023", effective_on: "2026-12-04", storage_path: path, file_name: "ADMINISTRATIVE-MANUAL.pdf", size_bytes: pdf.length, uploaded_by_name: "System (initial upload)" });
    expect(row.error).toBeNull();
  }
  for (const [role, pageId] of Object.entries(PAGES)) {
    await step(page, `${role} > My Account > Administrative Manual`, async () => {
      await as(page, role, pageId);
      await settle(page);
      await expect(page.locator(`a[data-tab="${pageId}"][aria-current="page"]`)).toHaveText("Administrative Manual");
      await expect(main(page).getByTestId("manual-version")).toContainText("effective");
      await expect(main(page).getByTestId("manual-frame")).toBeVisible({ timeout: 30000 });
      await expect(main(page).getByTestId("manual-download")).toHaveAttribute("href", /school-documents.*download=/);
      if (role === "employee") await page.screenshot({ path: join(OUT, "employee-manual-tab.png") });
    });
  }
});

test("the leave form and the leave credits card link to the manual", async ({ page }) => {
  await as(page, "employee", "emp-leave");
  await settle(page);
  const link = main(page).getByTestId("manual-link").first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/page=emp-manual/);
});

test("signed out is refused; only the Super Admin uploads; a new version shows and the old one stays", async ({ page }) => {
  const signedOut = await page.request.get("/api/documents/manual", { headers: { cookie: "" } });
  expect([401, 403]).toContain(signedOut.status());

  await as(page, "hr", "hr-manual");
  const refused = await api(page, "POST", "/api/documents/manual", { action: "prepare", file_name: "m.pdf", size: 100 });
  expect(refused.status).toBe(403);

  await as(page, "super_admin", "sa-documents");
  await settle(page);
  const before = (await api(page, "GET", "/api/documents/manual")).data.versions.length;
  await step(page, "Super Admin > System > Documents > upload a new version", async () => {
    const pdf = existsSync("docs/manual/ADMINISTRATIVE-MANUAL.pdf") ? readFileSync("docs/manual/ADMINISTRATIVE-MANUAL.pdf") : Buffer.from("%PDF-1.4\n%e2e\n");
    const label = `E2E ${Date.now()}`;
    await main(page).locator("#doc-file").setInputFiles({ name: "manual-e2e.pdf", mimeType: "application/pdf", buffer: pdf });
    await main(page).locator("#doc-label").fill(label);
    await main(page).getByRole("button", { name: "Upload new version" }).click();
    await expect(main(page).getByTestId("manual-versions")).toContainText(label, { timeout: 30000 });
    const after = (await api(page, "GET", "/api/documents/manual")).data.versions;
    expect(after).toHaveLength(before + 1);
    expect(after.find((v) => v.version_label === label).current).toBe(true);
    await page.screenshot({ path: join(OUT, "super-admin-documents.png"), fullPage: true });
    // Leave the local stack as it was: the test version goes (a test row only; the app never deletes).
    const { data: row } = await db().from("school_documents").select("id,storage_path").eq("version_label", label).single();
    await db().storage.from("school-documents").remove([row.storage_path]);
    await db().from("school_documents").delete().eq("id", row.id);
  });
});
