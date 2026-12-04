// The one account not made through the screens: a Super Admin to start from
// (local stack only). Everyone else is created by the scenarios themselves.
import { mkdirSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { localSupabase } from "../local-env.mjs";
import { BOOT_SA, FAST_DIR } from "./lib.mjs";

export default async function globalSetup() {
  mkdirSync(FAST_DIR, { recursive: true });
  const s = localSupabase(); // refuses anything but the local stack
  const sb = createClient(s.url, s.serviceKey, { auth: { persistSession: false } });
  const found = await sb.from("profiles").select("id").eq("email", BOOT_SA.email).maybeSingle();
  if (found.data) return;
  const made = await sb.auth.admin.createUser({
    email: BOOT_SA.email, password: BOOT_SA.password, email_confirm: true,
    user_metadata: { role: "super_admin", full_name: "Fast Test Super Admin", password_changed_at: new Date().toISOString() },
  });
  if (made.error) throw new Error(`bootstrap SA: ${made.error.message}`);
  const p = await sb.from("profiles").upsert({ id: made.data.user.id, email: BOOT_SA.email, role: "super_admin", full_name: "Fast Test Super Admin", first_name: "Fast", last_name: "Admin" });
  if (p.error) throw new Error(`bootstrap SA profile: ${p.error.message}`);
}
