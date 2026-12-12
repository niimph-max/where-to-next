// where to next? — เปิดหน้าชำระเงินของ Stripe
// deploy:  supabase functions deploy stripe-checkout
// secrets: STRIPE_SECRET_KEY, STRIPE_PRICE_TRIP, STRIPE_PRICE_YEAR, APP_URL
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
    const auth = req.headers.get("Authorization") || "";
    const sb = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: auth } } },
    );
    const { data: { user } } = await sb.auth.getUser();
    if (!user) { console.error("no user · auth header len=" + auth.length); return json({ error: "ต้องล็อกอินก่อน" }, 401); }
    console.log("uid=" + user.id);

    const { plan } = await req.json();
    const kind = plan === "year" ? "year" : "trip";
    const isYear = kind === "year";
    const price = isYear ? Deno.env.get("STRIPE_PRICE_YEAR") : Deno.env.get("STRIPE_PRICE_TRIP");
    if (!price) { console.error("missing price secret for " + kind); return json({ error: "ยังไม่ได้ตั้งราคาใน Stripe" }, 500); }
    console.log("plan=" + kind + " price=" + price + " key=" + (KEY || "").slice(0, 8));

    // ใช้ customer เดิมถ้าเคยจ่ายแล้ว จะได้ผูกประวัติไว้ที่เดียว
    const { data: prof } = await sb.from("profiles")
      .select("stripe_customer").eq("id", user.id).maybeSingle();
    let customer: string | undefined = prof?.stripe_customer || undefined;
    // customer ที่สร้างไว้ตอน test mode ใช้กับคีย์ live ไม่ได้ → เช็คก่อน ไม่เจอค่อยสร้างใหม่
    if (customer) {
      try {
        const got = await stripeApi("customers/" + customer, undefined, "GET");
        if (got.deleted) customer = undefined;
      } catch (e) {
        console.log("customer เดิมใช้ไม่ได้ (" + ((e as Error).message || e) + ") → สร้างใหม่");
        customer = undefined;
      }
    }
    if (!customer) {
      const made = await stripeApi("customers", { email: user.email || undefined, metadata: { uid: user.id } });
      customer = made.id;
      const admin = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      );
      await admin.from("profiles").update({ stripe_customer: customer }).eq("id", user.id);
    }

    const app = Deno.env.get("APP_URL") || "https://onevela.net";
    const session = await stripeApi("checkout/sessions", {
      mode: isYear ? "subscription" : "payment",
      customer,
      line_items: [{ price, quantity: 1 }],
      allow_promotion_codes: true,
      locale: "th",
      client_reference_id: user.id,
      metadata: { uid: user.id, plan: kind },
      ...(isYear ? { subscription_data: { metadata: { uid: user.id, plan: "year" } } } : {}),
      success_url: `${app}/?paid=1`,
      cancel_url: `${app}/?paid=0`,
    });
    return json({ url: session.url });
  } catch (e) {
    console.error("checkout failed:", (e as Error).message || e);
    return json({ error: String((e as Error).message || e) }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "content-type": "application/json" },
  });
}
