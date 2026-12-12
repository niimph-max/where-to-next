// where to next? — เปิดหน้าจัดการการชำระเงิน/ยกเลิกของ Stripe
// deploy:  supabase functions deploy billing-portal
// secrets: STRIPE_SECRET_KEY, APP_URL
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const sb = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } },
    );
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return json({ error: "ต้องล็อกอินก่อน" }, 401);

    const { data: prof } = await sb.from("profiles")
      .select("stripe_customer").eq("id", user.id).maybeSingle();
    if (!prof?.stripe_customer) return json({ error: "ยังไม่เคยชำระเงิน" }, 400);

    const s = await stripeApi("billing_portal/sessions", {
      customer: prof.stripe_customer,
      return_url: (Deno.env.get("APP_URL") || "https://onevela.net") + "/",
      locale: "th",
    });
    return json({ url: s.url });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...cors, "content-type": "application/json" },
  });
}
