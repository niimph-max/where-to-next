// where to next? — รับผลการชำระเงินจาก Stripe แล้วอัปเดตสิทธิ์พรีเมียม
// deploy:  supabase functions deploy stripe-webhook --no-verify-jwt
// secrets: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
// events:  checkout.session.completed, invoice.paid, customer.subscription.deleted
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const DAY = 86400000;
const CREDITS: Record<string, number> = { trip: 60, year: 100 };

// ---------- เรียก Stripe ตรงๆ ไม่ผ่าน SDK ----------
// (SDK ของ Stripe ใช้ node-compat ที่ Supabase Edge Runtime รุ่นใหม่ไม่รองรับ — พังที่ Deno.core.runMicrotasks)
const KEY = Deno.env.get("STRIPE_SECRET_KEY")!;

function form(obj: Record<string, unknown>, prefix = ""): string[][] {
  const out: string[][] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item && typeof item === "object") out.push(...form(item as Record<string, unknown>, `${key}[${i}]`));
        else out.push([`${key}[${i}]`, String(item)]);
      });
    } else if (typeof v === "object") {
      out.push(...form(v as Record<string, unknown>, key));
    } else {
      out.push([key, String(v)]);
    }
  }
  return out;
}

async function stripeApi(path: string, body?: Record<string, unknown>, method = "POST") {
  const res = await fetch("https://api.stripe.com/v1/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + KEY,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": "2024-06-20",
    },
    body: body ? new URLSearchParams(form(body)).toString() : undefined,
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j?.error?.message || ("Stripe " + res.status));
  return j;
}

// ตรวจลายเซ็นเองด้วย Web Crypto (ไม่พึ่ง SDK)
async function verify(raw: string, sigHeader: string, secret: string) {
  const parts = Object.fromEntries(
    sigHeader.split(",").map((p) => p.split("=") as [string, string]),
  );
  const t = parts["t"], v1 = parts["v1"];
  if (!t || !v1) throw new Error("ไม่มีลายเซ็น");
  if (Math.abs(Date.now() / 1000 - Number(t)) > 600) throw new Error("ลายเซ็นหมดอายุ");
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(t + "." + raw));
  const hex = Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hex !== v1) throw new Error("ลายเซ็นไม่ตรง");
}

Deno.serve(async (req) => {
  const raw = await req.text();
  let ev: { type: string; data: { object: Record<string, any> } };
  try {
    await verify(raw, req.headers.get("stripe-signature") || "", Deno.env.get("STRIPE_WEBHOOK_SECRET")!);
    ev = JSON.parse(raw);
  } catch (e) {
    return new Response("bad signature: " + (e as Error).message, { status: 400 });
  }

  try {
    switch (ev.type) {
      case "checkout.session.completed": {
        const s = ev.data.object;
        if (s.payment_status !== "paid" && s.status !== "complete") break;
        const uid = await uidOf(s.metadata?.uid, s.client_reference_id, s.customer);
        if (!uid) break;
        const plan = s.metadata?.plan === "year" ? "year" : "trip";
        let until: number;
        if (plan === "year" && s.subscription) {
          const sub = await stripeApi("subscriptions/" + s.subscription, undefined, "GET");
          until = sub.current_period_end * 1000;
        } else {
          until = (await currentUntil(uid)) + 30 * DAY;
        }
        await grant(uid, plan, until, s.customer ? String(s.customer) : null);
        await record(s.id, uid, plan, (s.amount_total || 0) / 100, s.currency || "thb");
        break;
      }
      case "invoice.paid": {
        const inv = ev.data.object;
        if (!inv.subscription) break;
        const sub = await stripeApi("subscriptions/" + inv.subscription, undefined, "GET");
        const uid = await uidOf(sub.metadata?.uid, null, inv.customer);
        if (!uid) break;
        await grant(uid, "year", sub.current_period_end * 1000, String(inv.customer || ""));
        await record(inv.id, uid, "year", (inv.amount_paid || 0) / 100, inv.currency || "thb");
        break;
      }
      case "customer.subscription.deleted": {
        const sub = ev.data.object;
        const uid = await uidOf(sub.metadata?.uid, null, sub.customer);
        if (!uid) break;
        // ให้ใช้จนจบรอบที่จ่ายไว้แล้ว แค่ไม่ต่อให้อีก
        await admin.from("profiles").update({ plan: null }).eq("id", uid);
        break;
      }
    }
  } catch (e) {
    console.error(ev.type, e);
    return new Response("handler error", { status: 500 });
  }
  return new Response("ok");
});

async function uidOf(metaUid?: string | null, ref?: string | null, customer?: unknown) {
  if (metaUid) return metaUid;
  if (ref) return ref;
  if (customer) {
    const { data } = await admin.from("profiles")
      .select("id").eq("stripe_customer", String(customer)).maybeSingle();
    if (data?.id) return data.id;
  }
  return null;
}

async function currentUntil(uid: string) {
  const { data } = await admin.from("profiles").select("premium_until").eq("id", uid).maybeSingle();
  const t = data?.premium_until ? new Date(data.premium_until).getTime() : 0;
  return Math.max(t, Date.now());
}

async function grant(uid: string, plan: string, until: number, customer?: string | null) {
  const patch: Record<string, unknown> = {
    premium: true, plan, premium_until: new Date(until).toISOString(),
    ai_credits: CREDITS[plan] ?? 5,
    credits_month: new Date().toISOString().slice(0, 7),
  };
  if (customer) patch.stripe_customer = customer;
  await admin.from("profiles").upsert({ id: uid, ...patch });
}

async function record(id: string, uid: string, plan: string, amount: number, currency: string) {
  await admin.from("payments").upsert({
    id, user_id: uid, plan, amount, currency, status: "paid",
  }, { onConflict: "id" });
}
