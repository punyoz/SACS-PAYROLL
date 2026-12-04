/**
 * The Administrative and Employee Manual (2026-12-04): every signed-in role reads it through short-lived
 * signed URLs from a private bucket; only the Super Admin uploads a version; old versions stay listed.
 */
import { readFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { resetDb, table, users, storage } from "./helpers/fake-supabase.js";
import { currentVersion, downloadName, isManualPath, versionError } from "@/lib/documents/manual";

vi.mock("@supabase/supabase-js", async () => (await import("./helpers/fake-supabase.js")).supabaseModule);

const PDF = Buffer.from("%PDF-1.7\n%manual\n");
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const who = {
  employee: { user_id: "33333333-0000-4000-8000-0000000000a1", role: "employee", branch_id: A, full_name: "Ana Reyes" },
  hr: { user_id: "22222222-0000-4000-8000-000000000001", role: "hr", branch_id: null, full_name: "Hana HR" },
  accountant: { user_id: "22222222-0000-4000-8000-0000000000c1", role: "accountant", branch_id: A, full_name: "Acel Accountant" },
  admin: { user_id: "11111111-0000-4000-8000-0000000000a1", role: "admin", branch_id: A, full_name: "Ado Admin" },
  super_admin: { user_id: "00000000-0000-4000-8000-0000000000aa", role: "super_admin", branch_id: null, full_name: "Sam Super" },
};
let createSessionToken;
let SESSION_COOKIE;
function req(as, path, method = "GET", body = null) {
  const headers = { "Content-Type": "application/json" };
  if (as) headers.cookie = `${SESSION_COOKIE}=${createSessionToken({ ...as, email: `${as.user_id}@sacs.test`, session_id: `s-${as.user_id}` })}`;
  const request = new Request(`https://sacs.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  request.nextUrl = new URL(request.url);
  return request;
}
const json = async (p) => { const r = await p; return { status: r.status, body: await r.json().catch(() => ({})) }; };
const version = (over) => ({ id: crypto.randomUUID(), kind: "administrative_manual", version_label: "SY 2022-2023", effective_on: "2022-06-01",
  storage_path: `administrative_manual/${crypto.randomUUID()}.pdf`, size_bytes: PDF.length, uploaded_at: "2026-12-04T01:00:00Z", uploaded_by_name: "Sam Super", ...over });

describe("the manual's rules", () => {
  it("the current version is the latest effective on or before today", () => {
    const old = { id: "a", effective_on: "2022-06-01", uploaded_at: "2026-01-01" };
    const now = { id: "b", effective_on: "2026-06-01", uploaded_at: "2026-02-01" };
    const later = { id: "c", effective_on: "2027-06-01", uploaded_at: "2026-03-01" };
    expect(currentVersion([old, now, later], "2026-12-04").id).toBe("b");
    expect(currentVersion([later], "2026-12-04").id).toBe("c");
    expect(currentVersion([], "2026-12-04")).toBeNull();
  });
  it("checks the version details and the stored path", () => {
    expect(versionError({ version_label: "", effective_on: "2026-12-04" })).toMatch(/version label/);
    expect(versionError({ version_label: "SY 2026-2027", effective_on: "x" })).toMatch(/effective date/);
    expect(versionError({ version_label: "SY 2026-2027", effective_on: "2026-12-04" })).toBeNull();
    expect(isManualPath("administrative_manual/0b7c6a1e-1f2d-4c3b-9a8e-123456789abc.pdf")).toBe(true);
    expect(isManualPath("../leave-proofs/x.pdf")).toBe(false);
    expect(downloadName("SY 2022-2023")).toBe("SACS-Administrative-Manual-SY-2022-2023.pdf");
  });
  it("the PDF is never committed and the bucket is private, PDF only", () => {
    expect(readFileSync(".gitignore", "utf8")).toMatch(/^docs\/manual\/$/m);
    if (existsSync(".git")) expect(execSync("git ls-files docs/manual", { encoding: "utf8" }).trim()).toBe("");
    const sql = readFileSync("supabase/migrations/20261204030000_school_documents.sql", "utf8");
    expect(sql).toContain("VALUES ('school-documents', 'school-documents', FALSE, 20971520, ARRAY['application/pdf'])");
    expect(sql).toMatch(/AS RESTRICTIVE FOR ALL TO anon, authenticated/);
    expect(sql).not.toMatch(/DELETE|UPDATE ON public\.school_documents/);
  });
});

describe("GET / POST /api/documents/manual", () => {
  beforeEach(async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.SESSION_SECRET = "test-secret-admin-manual";
    resetDb();
    table("profiles").push(...Object.values(who).map((w) => ({ id: w.user_id, role: w.role, branch_id: w.branch_id, full_name: w.full_name, archived: false })));
    users.push(...Object.values(who).map((w) => ({ id: w.user_id, email: `${w.user_id}@sacs.test`, user_metadata: { role: w.role, full_name: w.full_name } })));
    const v = version();
    table("school_documents").push(v);
    storage.set(`school-documents/${v.storage_path}`, { bytes: PDF, contentType: "application/pdf" });
    ({ createSessionToken, SESSION_COOKIE } = await import("@/lib/rbac/session"));
  });

  it("every role sees the current version with short-lived view and download links", async () => {
    const { GET } = await import("@/app/api/documents/manual/route");
    for (const [role, w] of Object.entries(who)) {
      const r = await json(GET(req(w, "/api/documents/manual")));
      expect(r.status, role).toBe(200);
      expect(r.body.chosen).toMatchObject({ version_label: "SY 2022-2023", current: true });
      expect(r.body.chosen).not.toHaveProperty("storage_path");
      expect(r.body.urls.view).toMatch(/^https:\/\/storage\.test\/school-documents\/administrative_manual\//);
      expect(r.body.urls.download).toContain("download=SACS-Administrative-Manual-SY-2022-2023.pdf");
      expect(r.body.urls.expires_in).toBe(300);
      expect(r.body.can_upload).toBe(role === "super_admin");
    }
  });

  it("refuses a signed-out request", async () => {
    const { GET } = await import("@/app/api/documents/manual/route");
    expect((await GET(req(null, "/api/documents/manual"))).status).toBe(401);
  });

  it("only the Super Admin uploads", async () => {
    const { POST } = await import("@/app/api/documents/manual/route");
    for (const role of ["employee", "hr", "accountant", "admin"]) {
      const r = await json(POST(req(who[role], "/api/documents/manual", "POST", { action: "prepare", file_name: "m.pdf", size: 1000 })));
      expect(r.status, role).toBe(403);
    }
    expect(table("school_documents")).toHaveLength(1);
  });

  it("a new version becomes current; the old one stays listed and viewable; logged", async () => {
    const { GET, POST } = await import("@/app/api/documents/manual/route");
    const prep = await json(POST(req(who.super_admin, "/api/documents/manual", "POST", { action: "prepare", file_name: "manual-2026.pdf", size: PDF.length })));
    expect(prep.status).toBe(200);
    expect(isManualPath(prep.body.path)).toBe(true);
    storage.set(`school-documents/${prep.body.path}`, { bytes: PDF, contentType: "application/pdf" }); // the browser's PUT
    const saved = await json(POST(req(who.super_admin, "/api/documents/manual", "POST", { action: "register", path: prep.body.path, version_label: "SY 2026-2027", effective_on: "2026-12-01", file_name: "manual-2026.pdf" })));
    expect(saved.status).toBe(201);
    const list = await json(GET(req(who.employee, "/api/documents/manual")));
    expect(list.body.versions.map((v) => [v.version_label, v.current])).toEqual([["SY 2026-2027", true], ["SY 2022-2023", false]]);
    const old = list.body.versions.find((v) => !v.current);
    const viewOld = await json(GET(req(who.employee, `/api/documents/manual?version=${old.id}`)));
    expect(viewOld.body.chosen).toMatchObject({ version_label: "SY 2022-2023", current: false });
    expect(table("audit_logs").some((l) => l.action === "manual_version_uploaded" && /SY 2026-2027/.test(l.description))).toBe(true);
  });

  it("refuses a file that is not a PDF, and a missing upload", async () => {
    const { POST } = await import("@/app/api/documents/manual/route");
    const prep = await json(POST(req(who.super_admin, "/api/documents/manual", "POST", { action: "prepare", file_name: "x.pdf", size: 10 })));
    storage.set(`school-documents/${prep.body.path}`, { bytes: Buffer.from("<html>"), contentType: "application/pdf" });
    const bad = await json(POST(req(who.super_admin, "/api/documents/manual", "POST", { action: "register", path: prep.body.path, version_label: "X", effective_on: "2026-12-04" })));
    expect(bad.status).toBe(400);
    expect(storage.has(`school-documents/${prep.body.path}`)).toBe(false);
    const missing = await json(POST(req(who.super_admin, "/api/documents/manual", "POST", { action: "register", path: "administrative_manual/0b7c6a1e-1f2d-4c3b-9a8e-123456789abc.pdf", version_label: "X", effective_on: "2026-12-04" })));
    expect(missing.status).toBe(400);
    expect((await json(POST(req(who.super_admin, "/api/documents/manual", "POST", { action: "prepare", file_name: "x.docx", size: 10 })))).status).toBe(400);
  });

  it("every portal has the tab, and the Super Admin has System → Documents", () => {
    for (const [file, id] of [["src/app/employee/employee-portal.jsx", "emp-manual"], ["src/app/hr/hr-portal.jsx", "hr-manual"], ["src/app/accountant/accountant-portal.jsx", "ac-manual"],
      ["src/app/admin/admin-portal.jsx", "adm-manual"], ["src/app/super-admin/super-admin-portal.jsx", "sa-manual"]]) {
      const src = readFileSync(file, "utf8");
      expect(src.includes(`"${id}"`) || src.includes("${prefix}-manual"), file).toBe(true);
      expect(src).toContain("<ManualPage");
    }
    expect(readFileSync("src/components/portal/my-account.jsx", "utf8")).toContain('label: "Administrative Manual"');
    expect(readFileSync("src/app/super-admin/super-admin-portal.jsx", "utf8")).toContain('{ id: "sa-documents", label: "Documents", module: "system_configuration" }');
  });
});
