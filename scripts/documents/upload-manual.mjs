// Upload the Administrative Manual as a new version (2026-12-04), the same way the Super Admin's
// System > Documents page does: the file into the private "school-documents" bucket, then a row in
// public.school_documents and an audit entry. Earlier versions are kept. The PDF is never committed.
//
//   node scripts/documents/upload-manual.mjs --target local|production --file docs/manual/ADMINISTRATIVE-MANUAL.pdf \
//        --label "SY 2022-2023" --effective 2026-12-04 [--apply]
// Without --apply it only checks the file and lists the versions already there.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { database, lit } from "../demo/db.mjs";
import { PRODUCTION } from "../demo/config.mjs";

const arg = (name, fallback = "") => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const target = arg("target", "local");
const file = arg("file", "docs/manual/ADMINISTRATIVE-MANUAL.pdf");
const label = arg("label");
const effective = arg("effective");
const apply = process.argv.includes("--apply");
const db = database(target);

const bytes = readFileSync(file);
if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error(`${file} is not a PDF.`);
if (bytes.length > 20 * 1024 * 1024) throw new Error("The PDF must be under 20 MB.");
if (!label || !/^\d{4}-\d{2}-\d{2}$/.test(effective)) throw new Error("Give --label and --effective YYYY-MM-DD.");

const existing = await db.rows("select version_label, effective_on::text, uploaded_at::text from school_documents where kind = 'administrative_manual' order by uploaded_at");
console.log(`${target}: ${basename(file)}, ${(bytes.length / 1024).toFixed(0)} KB → "${label}", effective ${effective}. Versions already there: ${existing.length}`);
existing.forEach((v) => console.log(`  ${v.version_label} · effective ${v.effective_on} · uploaded ${v.uploaded_at}`));
if (!apply) process.exit(0);

const env = readFileSync(target === "production" ? ".env.live.local" : ".env.local", "utf8").split(/\r?\n/);
const get = (k) => env.find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1).trim();
const url = target === "production" ? PRODUCTION.url : get("NEXT_PUBLIC_SUPABASE_URL");
const key = get("SUPABASE_SERVICE_ROLE_KEY");
const path = `administrative_manual/${randomUUID()}.pdf`;
const res = await fetch(`${url}/storage/v1/object/school-documents/${path}`, {
  method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/pdf", "x-upsert": "false" }, body: bytes,
});
if (!res.ok) throw new Error(`Upload failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
await db.exec(`BEGIN;
INSERT INTO school_documents (kind, version_label, effective_on, storage_path, file_name, size_bytes, uploaded_by_name)
VALUES ('administrative_manual', ${lit(label)}, ${lit(effective)}, ${lit(path)}, ${lit(basename(file))}, ${bytes.length}, 'System (initial upload)');
INSERT INTO audit_logs (module, action, entity_type, entity_id, description, status, source, metadata, is_system_event, actor_name)
VALUES ('system_configuration', 'manual_version_uploaded', 'school_document', ${lit(path)},
  ${lit(`Administrative Manual "${label}" (effective ${effective}) uploaded (initial upload); earlier versions kept.`)}, 'success', 'script',
  ${lit({ version_label: label, effective_on: effective, size_bytes: bytes.length })}, TRUE, 'System');
COMMIT;`, { retry: false });
console.log(`uploaded: ${path}`);
