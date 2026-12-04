// Panel revision 2026-12-04: proof documents on the DEMO people's pending requests (leave, overtime,
// attendance correction) that were filed before proof became required. Real accounts are never touched,
// and nothing is rejected.
//
//   node scripts/demo/demo-proofs-2026-12-04.mjs --target production            dry run: lists the rows
//   node scripts/demo/demo-proofs-2026-12-04.mjs --target production --apply    uploads one demo PDF per row
//
// Production needs SUPABASE_ACCESS_TOKEN (SQL) and SUPABASE_SERVICE_ROLE_KEY in .env.live.local (Storage).
// The file goes to the private leave-proofs bucket, in the employee's own folder, as the app stores it.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { database, lit } from "./db.mjs";
import { PRODUCTION } from "./config.mjs";

const args = process.argv.slice(2);
const target = args[args.indexOf("--target") + 1] || "local";
const apply = args.includes("--apply");
const db = database(target);

const ROWS = `
  SELECT 'leave' AS kind, l.id::TEXT AS id, l.employee_id, p.full_name, l.leave_type AS what, l.start_date::TEXT AS day
  FROM leave_requests l JOIN profiles p ON p.id = l.employee_id
  WHERE p.is_demo AND l.status IN ('pending_admin', 'pending_accountant') AND l.proof_path IS NULL AND COALESCE(l.proof_url, '') = ''
  UNION ALL
  SELECT 'overtime', o.id::TEXT, o.employee_id, p.full_name, 'Overtime', o.request_date::TEXT
  FROM overtime_requests o JOIN profiles p ON p.id = o.employee_id
  WHERE p.is_demo AND o.status = 'pending' AND o.proof_paths IS NULL
  UNION ALL
  SELECT 'correction', a.id::TEXT, a.employee_id, p.full_name, 'Attendance correction', a.log_date::TEXT
  FROM attendance_corrections a JOIN profiles p ON p.id = a.employee_id
  WHERE p.is_demo AND a.status = 'pending' AND a.attachment_path IS NULL AND a.proof_paths IS NULL
  ORDER BY 4, 1`;

/** A one-page PDF that says what it is. */
function demoPdf(title) {
  const text = `(${title.replace(/[()\\]/g, "")}) Tj`;
  const stream = `BT /F1 14 Tf 60 760 Td (Demo proof document - not a real record) Tj 0 -24 Td ${text} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => { const at = body.length; body += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

function storageTarget() {
  if (target === "production") {
    const line = readFileSync(".env.live.local", "utf8").split(/\r?\n/).find((l) => l.startsWith("SUPABASE_SERVICE_ROLE_KEY="));
    return { url: PRODUCTION.url, key: line?.slice("SUPABASE_SERVICE_ROLE_KEY=".length).trim() };
  }
  const line = readFileSync(".env.local", "utf8").split(/\r?\n/);
  const get = (k) => line.find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1).trim();
  return { url: get("NEXT_PUBLIC_SUPABASE_URL"), key: get("SUPABASE_SERVICE_ROLE_KEY") };
}

const rows = await db.rows(ROWS);
console.log(`${target}: ${rows.length} demo request(s) without a proof${apply ? "" : " (dry run; --apply to attach)"}`);
for (const r of rows) console.log(`  ${r.kind.padEnd(10)} ${r.full_name} · ${r.what} · ${r.day}`);
if (!apply || !rows.length) process.exit(0);

const { url, key } = storageTarget();
if (!url || !key) throw new Error("No Storage URL / service key for this target.");
for (const r of rows) {
  const path = `${r.employee_id}/${randomUUID()}.pdf`;
  const res = await fetch(`${url}/storage/v1/object/leave-proofs/${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/pdf", "x-upsert": "false" },
    body: demoPdf(`${r.what}, ${r.day}: ${r.full_name}`),
  });
  if (!res.ok) throw new Error(`Upload for ${r.full_name} (${r.kind}) failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const sql = r.kind === "leave"
    ? `UPDATE leave_requests SET proof_path = ${lit(path)}, proof_paths = ARRAY[${lit(path)}] WHERE id = ${lit(r.id)} AND proof_path IS NULL`
    : r.kind === "overtime"
      ? `UPDATE overtime_requests SET proof_paths = ARRAY[${lit(path)}] WHERE id = ${lit(r.id)} AND proof_paths IS NULL`
      : `UPDATE attendance_corrections SET attachment_path = ${lit(path)}, proof_paths = ARRAY[${lit(path)}] WHERE id = ${lit(r.id)} AND attachment_path IS NULL`;
  await db.exec(sql);
  console.log(`  attached: ${r.full_name} · ${r.what} · ${path}`);
}
