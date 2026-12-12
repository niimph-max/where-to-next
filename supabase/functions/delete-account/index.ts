// where to next? — ลบบัญชีจริง (12 ธ.ค. 2569)
// deploy:  supabase functions deploy delete-account
// secrets: STRIPE_SECRET_KEY (ชื่อเดียวกับที่ stripe-checkout ใช้ — ⚠ เช็กชื่อจริงในแดชบอร์ดก่อน deploy)
//          SUPABASE_URL · SUPABASE_ANON_KEY · SUPABASE_SERVICE_ROLE_KEY มีให้อัตโนมัติ
//
// แอปเรียกสองครั้ง (ดู deleteAccount ใน app/wtn-backend.js)
//   1) { stage: "billing" } — ยกเลิก subscription ใน Stripe อย่างเดียว ยังไม่ลบอะไร
//      ไม่มีกุญแจ Stripe ทั้งที่ผู้ใช้มี stripe_customer → ตอบ error และไม่ทำอะไรต่อ
//   2) (แอปสั่ง Worker ลบรูปบน R2 ระหว่างนี้ — ต้องทำตอนบัญชียังอยู่ เพราะ Worker ตรวจ token)
//   3) { stage: "final" } — ยกเลิก Stripe ซ้ำ (ไม่มีอะไรค้างก็ผ่าน) · ลบแถวทุกตาราง · ลบรูปใน Supabase Storage · ลบผู้ใช้
//
// ⚠ ตาราง payments เก็บไว้ทำบัญชี ไม่ลบ
//   ถ้า payments.user_id อ้าง auth.users แบบไม่มี on delete → ลบผู้ใช้จะล้ม (ข้อความ error จะบอก)
//   แก้ใน SQL: เปลี่ยน FK เป็น on delete set null
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

// ตาราง → คอลัมน์ที่ชี้เจ้าของ (ดูจาก app/wtn-backend.js + supabase/*.sql)
// ลำดับ: ลูกก่อนแม่ (chapters ก่อน stories · trip_items ก่อน trips)
const TABLES: [string, string][] = [
  ["chapters", "owner"],
  ["stories", "owner"],
  ["trip_items", "owner"],
  ["trips", "owner"],
  ["moments", "owner"],
  ["books", "owner"],
  ["comments", "uid"],
  ["backup_versions", "user_id"],
  ["backups", "user_id"],
  ["backup_meta", "user_id"],
  ["push_subs", "user_id"],
  ["support_tickets", "user_id"],
  ["profiles", "id"],
];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = req.headers.get("Authorization") || "";
    const sb = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: auth } } },
    );
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return json({ error: "ต้องล็อกอินก่อน" }, 401);
    const uid = user.id;

    const body = await req.json().catch(() => ({}));
    const stage = body?.stage === "final" ? "final" : "billing";

    // 1) Stripe ก่อนเสมอ — ลบบัญชีแล้วยังโดนตัดเงินรายปี = เรื่องที่แย่ที่สุด
    const bill = await cancelStripe(uid);
    if (!bill.ok) return json({ error: bill.error, code: "billing" }, 500);
    if (stage === "billing") return json({ ok: true, stage, canceled: bill.canceled });

    // 2) แถวในตาราง
    const failed: string[] = [];
    for (const [t, col] of TABLES) {
      const { error } = await admin.from(t).delete().eq(col, uid);
      if (!error) continue;
      // ไม่มีตาราง/คอลัมน์นี้ในฐานข้อมูลจริง = ข้าม (โค้ดเดาชื่อจากฝั่งแอป)
      if (error.code === "42P01" || error.code === "42703" || /does not exist|schema cache/i.test(error.message || "")) {
        console.warn("[delete-account] skip", t, error.message);
        continue;
      }
      failed.push(t + ": " + error.message);
    }
    if (failed.length) return json({ error: "ลบข้อมูลไม่ครบ: " + failed.join(" · "), code: "rows" }, 500);

    // 3) รูปใน Supabase Storage (bucket media, โฟลเดอร์ users/<uid>/)
    //    ⚠ ต้องลบ — Worker รูปจะดึงจาก Supabase มาเก็บใน R2 ใหม่ถ้ายังเจอไฟล์ที่นี่
    try { await purgeStorage("users/" + uid); }
    catch (e) { return json({ error: "ลบรูปไม่สำเร็จ: " + String((e as Error)?.message || e), code: "storage" }, 500); }

    // 4) ผู้ใช้
    const { error: delErr } = await admin.auth.admin.deleteUser(uid);
    if (delErr) return json({ error: "ลบผู้ใช้ไม่สำเร็จ: " + delErr.message, code: "user" }, 500);

    return json({ ok: true, stage, canceled: bill.canceled });
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});

async function cancelStripe(uid: string): Promise<{ ok: boolean; error?: string; canceled: number }> {
  const { data: prof, error } = await admin.from("profiles").select("stripe_customer").eq("id", uid).maybeSingle();
  if (error && !/does not exist/i.test(error.message || "")) return { ok: false, error: "อ่านข้อมูลบิลไม่ได้: " + error.message, canceled: 0 };
  const cust = prof?.stripe_customer;
  if (!cust) return { ok: true, canceled: 0 };           // ไม่เคยจ่ายผ่าน Stripe
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) return { ok: false, error: "ยังยกเลิกการต่ออายุอัตโนมัติให้ไม่ได้ (ระบบไม่มีกุญแจ Stripe) — ยังไม่ได้ลบอะไร กรุณาติดต่อเรา", canceled: 0 };

  const H = { authorization: "Bearer " + key };
  let canceled = 0;
  for (const status of ["active", "trialing", "past_due", "unpaid"]) {
    const r = await fetch(`https://api.stripe.com/v1/subscriptions?customer=${encodeURIComponent(cust)}&status=${status}&limit=100`, { headers: H });
    if (!r.ok) return { ok: false, error: "Stripe ตอบ " + r.status + " — ยังไม่ได้ลบอะไร", canceled };
    const j = await r.json();
    for (const s of (j.data || [])) {
      const d = await fetch("https://api.stripe.com/v1/subscriptions/" + encodeURIComponent(s.id), { method: "DELETE", headers: H });
      if (!d.ok) return { ok: false, error: "ยกเลิก subscription ไม่สำเร็จ (" + d.status + ") — ยังไม่ได้ลบอะไร", canceled };
      canceled++;
    }
  }
  return { ok: true, canceled };
}

// เดินลงทุกชั้นใต้ prefix แล้วลบทีละชุด (list คืนทีละชั้น: มี id = ไฟล์ · ไม่มี id = โฟลเดอร์)
async function purgeStorage(prefix: string): Promise<void> {
  const files: string[] = [];
  const walk = async (p: string) => {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await admin.storage.from("media").list(p, { limit: 1000, offset });
      if (error) throw error;
      const rows = data || [];
      for (const it of rows) {
        const full = p + "/" + it.name;
        if (it.id) files.push(full); else await walk(full);
      }
      if (rows.length < 1000) break;
    }
  };
  await walk(prefix);
  for (let i = 0; i < files.length; i += 500) {
    const { error } = await admin.storage.from("media").remove(files.slice(i, i + 500));
    if (error) throw error;
  }
}

function json(o: unknown, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { ...cors, "content-type": "application/json; charset=utf-8" } });
}
