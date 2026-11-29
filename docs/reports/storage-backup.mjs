// Downloads every object of every bucket on live into <out>/storage/<bucket>/<path>; writes storage-manifest.json.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
// Run from the repo root: node docs/reports/storage-backup.mjs <out-dir>. Keys come from .env.live.local (never in this file).
const repo = process.cwd();
const require = createRequire(repo + "/package.json");
require("dotenv").config({ path: repo + "/.env.live.local", quiet: true });
const { createClient } = require("@supabase/supabase-js");
const out = process.argv[2];
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
async function walk(bucket, prefix = "") {
  const files = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await sb.storage.from(bucket).list(prefix, { limit: 1000, offset });
    if (error) throw error;
    for (const e of data) {
      const p = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.id === null) files.push(...await walk(bucket, p)); else files.push(p);
    }
    if (data.length < 1000) break;
  }
  return files;
}
const manifest = [];
const { data: buckets, error } = await sb.storage.listBuckets();
if (error) throw error;
for (const b of buckets) {
  for (const p of await walk(b.name)) {
    const { data, error: e } = await sb.storage.from(b.name).download(p);
    if (e) throw new Error(`${b.name}/${p}: ${e.message}`);
    const buf = Buffer.from(await data.arrayBuffer());
    const file = path.join(out, "storage", b.name, ...p.split("/"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, buf);
    manifest.push({ bucket: b.name, path: p, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") });
  }
}
writeFileSync(path.join(out, "storage-manifest.json"), JSON.stringify(manifest, null, 1));
console.log(`buckets ${buckets.map((b) => b.name).join(",")}; files ${manifest.length}; bytes ${manifest.reduce((s, m) => s + m.bytes, 0)}`);
