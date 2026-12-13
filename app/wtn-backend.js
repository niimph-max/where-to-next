// where to next? — Supabase data layer (ESM, โหลดจาก CDN ไม่ต้อง build)
// โหลดด้วย: <script type="module" src="wtn-backend.js"></script> ต่อจาก supabase-config.js
// เปิดใช้เมื่อ window.WTN_BACKEND_ENABLED === true และกรอก supabase-config.js จริงแล้ว
//
// โครงข้อมูล (ดู supabase/schema.sql):
//   profiles(id)                       โปรไฟล์ + สถานะพรีเมียม (อ่านสาธารณะ)
//   stories(id) / chapters(story_id,id) เล่ม + ตอน (อ่านสาธารณะเมื่อ published)
//   moments(id)                        โพสต์สั้น (อ่านสาธารณะเมื่อ published)
//   likes(user_id,key) / comments      ถูกใจ / ความคิดเห็น (UI ถอดออกแล้ว แต่คงตารางไว้)
//   backups / backup_versions / backup_meta   ซิงก์ทั้งแอปข้ามเครื่อง
//   Storage bucket "media": users/{uid}/img/{ts}.jpg

async function boot() {
  if (!window.WTN_BACKEND_ENABLED) { console.info("[wtn] backend disabled — โหมด local"); return; }
  const cfg = window.WTN_SUPABASE || {};
  if (!cfg.url || cfg.url === "PASTE_SUPABASE_URL") { console.warn("[wtn] ยังไม่ได้ตั้ง supabase-config.js"); return; }

  const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2.45.4");
  // lock แบบ no-op: navigator.locks ของ supabase-js ค้างถาวรเมื่อเปิดหลายแท็บ/ใน iframe
  // (อาการ: query ทุกตัวไม่ยอม resolve — ซิงก์เงียบหายทั้งระบบ)
  const noLock = async (_name, _timeout, fn) => await fn();
  const SB = createClient(cfg.url, cfg.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce", lock: noLock }
  });

  // กันค้าง: ทุกคำสั่งที่รอผลต้องจบใน 20 วิ ไม่งั้นโยน error ให้ UI เห็น
  const T = (p, ms = 20000, what = "supabase") => Promise.race([
    p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + " timeout")), ms))
  ]);

  // แปลง error ของ Supabase ให้เป็นโค้ดแบบเดิม (ข้อความในแอปยังใช้ชุดเดิมได้)
  const mapErr = e => {
    if (!e) return e;
    const m = (e.message || "").toLowerCase(), s = e.status || 0;
    let code = "";
    if (m.includes("already registered") || m.includes("already been registered")) code = "auth/email-already-in-use";
    else if (m.includes("invalid login credentials")) code = "auth/invalid-credential";
    else if (m.includes("invalid email") || m.includes("unable to validate email")) code = "auth/invalid-email";
    else if (m.includes("password should be") || m.includes("weak password")) code = "auth/weak-password";
    else if (m.includes("email not confirmed")) code = "auth/email-not-confirmed";
    else if (s === 429 || m.includes("rate limit") || m.includes("too many")) code = "auth/too-many-requests";
    else if (m.includes("failed to fetch") || m.includes("network")) code = "auth/network-request-failed";
    else if (m.includes("provider is not enabled")) code = "auth/operation-not-allowed";
    const err = new Error(e.message || "เกิดข้อผิดพลาด");
    if (code) err.code = code;
    return err;
  };
  const ok = ({ data, error }) => { if (error) throw mapErr(error); return data; };

  // ปลายทางลิงก์ในอีเมล: ในแอปเนทีฟ origin เป็น capacitor://localhost / https://localhost
  // ซึ่งไม่อยู่ใน Redirect URLs ของ Supabase → คำขอถูกปฏิเสธ อีเมลไม่ถูกส่ง
  const webBase = () => {
    const fallback = (cfg.webBase || "").replace(/\/?$/, "/");
    try {
      const p = location.protocol, h = location.hostname;
      const isWeb = (p === "https:" || p === "http:") && h && h !== "localhost" && h !== "127.0.0.1";
      if (isWeb) return location.origin + location.pathname;
    } catch (e) {}
    return fallback || "https://onevela.net/app/";
  };

  // ทำให้หน้าตา user เหมือนของเดิม (แอปอ่าน uid / displayName / email / providerData)
  const shapeUser = u => u && ({
    uid: u.id, email: u.email || "",
    displayName: (u.user_metadata && (u.user_metadata.name || u.user_metadata.full_name)) || "",
    photoURL: (u.user_metadata && (u.user_metadata.avatar_url || u.user_metadata.picture)) || "",
    providerData: [{ providerId: (u.app_metadata && u.app_metadata.provider) || "password" }],
    _raw: u
  });
  const secs = t => (t ? { seconds: Math.floor(new Date(t).getTime() / 1000) } : null);
  const dataUrlToBlob = async d => (await fetch(d)).blob();
  // ลายนิ้วมือสั้นของก้อนข้อมูล — ใช้เทียบว่าเนื้อเปลี่ยนจริงไหมก่อนเขียนขึ้นคลาวด์
  const hash32 = (s) => {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  };
  const countsOf = (obj) => {
    const dd = (obj && obj.data) || {};
    const n = (k) => { try { return (JSON.parse(dd[k] || "[]") || []).length; } catch (e) { return 0; } };
    return { trips: n("wtn-trips"), moments: n("wtn-moments") };
  };

  // ---------- เนื้อตอนยาวแยกเก็บ (ข้อ 7 · 12 ธ.ค. 69 · supabase/story-bodies.sql) ----------
  // ก้อนซิงก์ (backups) เก็บแค่ตัวชี้ hRef:'sbh:<hash>' · เนื้อจริงอยู่ตาราง story_bodies แถวละตอน
  // ⚠ ใช้ช่อง hRef เดิมโดยตั้งใจ — แอปรุ่นเก่าเห็น hRef แล้วถือว่า "เนื้อยังโหลดไม่ครบ" → คงเรื่องเล่าฉบับคลาวด์ไว้ ไม่ดันทับ
  //   (prefix ต้องยาว 4 ตัว: แอปเก่าตัด .slice(4) แล้วไปหาใน IDB — หาไม่เจอก็แค่ขึ้นว่าโหลดไม่ได้ ไม่พัง)
  // ⚠ hash ต้องเหมือนกันทุกเครื่องทุกเบราว์เซอร์ → JS ล้วน (ไม่ใช้ crypto.subtle ซึ่งบางที่ไม่มี)
  const BODY_MIN = 4000, BODY_PFX = "sbh:";
  const bodiesOn = () => cfg.cloudBodies !== false;
  const bodyHash = (s) => {   // cyrb128 → 128 บิต + ความยาว
    let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
    for (let i = 0, k; i < s.length; i++) {
      k = s.charCodeAt(i);
      h1 = h2 ^ Math.imul(h1 ^ k, 597399067); h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
      h3 = h4 ^ Math.imul(h3 ^ k, 951274213); h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067); h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213); h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    h1 ^= (h2 ^ h3 ^ h4); h2 ^= h1; h3 ^= h1; h4 ^= h1;
    return [h1, h2, h3, h4].map(x => (x >>> 0).toString(16).padStart(8, "0")).join("") + s.length.toString(36);
  };
  // ที่เก็บในเครื่อง: เนื้อที่ "รู้แน่ว่ามีบนคลาวด์แล้ว" (ดึงมา หรืออัปสำเร็จ) · คีย์ = uid:hash กันสองบัญชีในเครื่องเดียวปนกัน
  let _bdbP = null;
  const bdb = () => _bdbP || (_bdbP = new Promise((res, rej) => {
    const r = indexedDB.open("wtn-bodies", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("b");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const bGet = async (k) => { try { const db = await bdb(); return await new Promise(res => { const q = db.transaction("b").objectStore("b").get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }); } catch (e) { return undefined; } };
  const bPut = async (k, v) => { try { const db = await bdb(); await new Promise(res => { const tx = db.transaction("b", "readwrite"); tx.objectStore("b").put(v, k); tx.oncomplete = res; tx.onerror = res; tx.onabort = res; }); } catch (e) {} };
  const bodyMem = new Map();     // uid:hash → เนื้อ
  const hashMemo = new Map();    // เนื้อ → hash (ไม่ต้องคิดใหม่ทุกรอบ)
  const hashOf = (s) => { let h = hashMemo.get(s); if (!h) { h = bodyHash(s); if (hashMemo.size > 3000) hashMemo.clear(); hashMemo.set(s, h); } return h; };

  const api = {
    _uid: null,
    _sb: SB,

    // ---------- AUTH ----------
    onUser(cb) {
      const handle = async u => {
        this._uid = u ? u.uid : null;
        if (u) await this.ensureUserDoc(u);
        cb(u);
      };
      SB.auth.getSession().then(({ data }) => handle(shapeUser(data && data.session && data.session.user)));
      const { data: sub } = SB.auth.onAuthStateChange((_e, session) =>
        handle(shapeUser(session && session.user)));
      return () => { try { sub.subscription.unsubscribe(); } catch (e) {} };
    },
    async ensureUserDoc(u) {
      if (!u || !this._uid) return;
      try {
        const { data } = await T(SB.from("profiles").select("id").eq("id", this._uid).maybeSingle(), 15000, "ensureUserDoc");
        if (!data) {
          await SB.from("profiles").insert({
            id: this._uid,
            data: {
              name: u.displayName || (u.email ? u.email.split("@")[0] : ""),
              email: u.email || "",
              avatar: u.photoURL || "",
              provider: (u.providerData[0] || {}).providerId || "password"
            }
          });
        }
      } catch (e) { console.warn("[wtn] ensureUserDoc", e && e.message); }
    },
    async emailSignup(email, pass, name) {
      const d = ok(await SB.auth.signUp({ email, password: pass, options: { data: { name: name || email.split("@")[0] } } }));
      if (!d.session) { const e = new Error("ส่งอีเมลยืนยันแล้ว เปิดลิงก์ในอีเมลเพื่อเข้าใช้งาน"); e.code = "auth/confirm-email-sent"; throw e; }
      return shapeUser(d.user);
    },
    async emailLogin(email, pass) {
      return shapeUser(ok(await SB.auth.signInWithPassword({ email, password: pass })).user);
    },
    async google() {
      const redirectTo = location.origin + location.pathname;
      ok(await SB.auth.signInWithOAuth({ provider: "google", options: { redirectTo } }));
      return null; // เบราว์เซอร์จะ redirect ออกไป แล้วกลับมาพร้อม session
    },
    async apple() {
      const redirectTo = location.origin + location.pathname;
      ok(await SB.auth.signInWithOAuth({ provider: "apple", options: { redirectTo } }));
      return null;
    },
    async resetPassword(email) {
      // flowType pkce → ลิงก์กลับมาเป็น ?code=... ไม่มี type=recovery ให้ดู
      // จึงปักธงไว้ในเครื่องที่ขอ (เครื่องเดียวกับที่มี code_verifier อยู่แล้ว)
      try { localStorage.setItem("wtn-pwreset", String(Date.now())); } catch (e) {}
      ok(await SB.auth.resetPasswordForEmail(email, { redirectTo: webBase() }));
      return true;
    },
    async updatePassword(pass) {
      const { data } = await SB.auth.getSession();
      if (!data || !data.session) {
        const e = new Error("ลิงก์หมดอายุหรือถูกใช้ไปแล้ว — ขอลิงก์ตั้งรหัสใหม่อีกครั้ง");
        e.code = "auth/no-recovery-session";
        throw e;
      }
      ok(await SB.auth.updateUser({ password: pass }));
      try { localStorage.removeItem("wtn-pwreset"); } catch (e) {}
      return true;
    },
    // ลิงก์แบบ token_hash (เทมเพลตอีเมลที่ใช้ {{ .TokenHash }}) — แลกเป็น session เอง
    async consumeRecovery() {
      try {
        const p = new URLSearchParams(location.search);
        const h = new URLSearchParams((location.hash || "").replace(/^#/, ""));
        const th = p.get("token_hash") || h.get("token_hash");
        const type = p.get("type") || h.get("type");
        if (th && type === "recovery") { ok(await SB.auth.verifyOtp({ token_hash: th, type: "recovery" })); return true; }
        const code = p.get("code");
        if (code) { await SB.auth.exchangeCodeForSession(code); return true; }
      } catch (e) { console.warn("[wtn] consumeRecovery", e && e.message); }
      return false;
    },
    // มาจากลิงก์รีเซ็ตรหัสผ่านหรือเปล่า (hash แบบ implicit, token_hash, หรือ ?code= ของ pkce)
    isRecoveryLink() {
      try {
        const s = (location.hash || "") + (location.search || "");
        if (/type=recovery/.test(s)) return true;
        if (!/[?&]code=/.test(location.search || "")) return false;
        const t = +(localStorage.getItem("wtn-pwreset") || 0);
        return t > 0 && Date.now() - t < 3600000;
      } catch (e) { return false; }
    },
    logout() { return SB.auth.signOut(); },

    // ---------- PROFILE ----------
    async saveProfile(p) {
      if (!this._uid) return;
      const { data } = await SB.from("profiles").select("data").eq("id", this._uid).maybeSingle();
      const merged = { ...((data && data.data) || {}), ...p };
      ok(await SB.from("profiles").upsert({ id: this._uid, data: merged, updated_at: new Date().toISOString() }));
    },
    async getPremium() {
      if (!this._uid) return null;
      const { data } = await T(SB.from("profiles").select("premium,premium_until,plan").eq("id", this._uid).maybeSingle(), 15000, "getPremium");
      if (!data) return { premium: false, until: null };
      return { premium: data.premium === true, until: data.premium_until ? new Date(data.premium_until).getTime() : null, plan: data.plan || null };
    },

    // ---------- BILLING (Stripe) ----------
    // Supabase ห่อ error ของ function เป็น "non-2xx status code" ซึ่งไม่บอกอะไรเลย
    // → แกะ body จริงออกมาให้ผู้ใช้/เราเห็นสาเหตุ
    async _invoke(name, body, fallback) {
      const { data, error } = await SB.functions.invoke(name, { body: body || {} });
      if (error) {
        let detail = "";
        try {
          const r = error.context;
          if (r && typeof r.text === "function") {
            const t = await r.text();
            try { detail = (JSON.parse(t) || {}).error || t; } catch (e) { detail = t; }
          }
        } catch (e) {}
        throw new Error(detail || error.message || fallback);
      }
      if (data && data.error) throw new Error(data.error);
      return (data && data.url) || null;
    },
    async startCheckout(plan) {
      if (!this._uid) throw new Error("ต้องล็อกอินก่อน");
      return await this._invoke("stripe-checkout", { plan: plan === "year" ? "year" : "trip" }, "เปิดหน้าชำระเงินไม่สำเร็จ");
    },
    async billingPortal() {
      if (!this._uid) throw new Error("ต้องล็อกอินก่อน");
      return await this._invoke("billing-portal", {}, "เปิดหน้าจัดการไม่สำเร็จ");
    },

    // ---------- ลบบัญชีจริง (12 ธ.ค. 69) ----------
    // ลำดับสำคัญ: ① ยกเลิก Stripe (ล้ม = ไม่ลบอะไรเลย) ② ลบรูปบน R2 (ต้องทำตอนบัญชียังอยู่ Worker ตรวจ token)
    //             ③ ลบแถว/รูปใน Supabase/ผู้ใช้ ④ sign out — ฝั่งแอปล้างข้อมูลในเครื่องต่อเอง
    async deleteAccount() {
      if (!this._uid) throw new Error("ต้องล็อกอินก่อน");
      this._deleting = true;
      let done = false;
      try {
      await this._invoke("delete-account", { stage: "billing" }, "ยกเลิกการต่ออายุไม่สำเร็จ");
      const base = (window.WTN_SUPABASE && window.WTN_SUPABASE.mediaBase) || "";
      if (base) {
        const { data } = await SB.auth.getSession();
        const tok = data && data.session && data.session.access_token;
        if (!tok) throw new Error("ต้องล็อกอินก่อน");
        for (let i = 0; i < 50; i++) {
          const r = await fetch(base + "/purge", { method: "POST", headers: { authorization: "Bearer " + tok } });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error("ลบรูปไม่สำเร็จ (" + (j.error || r.status) + ")");
          if (!j.more) break;
        }
      }
      await this._invoke("delete-account", { stage: "final" }, "ลบบัญชีไม่สำเร็จ");
      done = true;
      } finally { if (!done) this._deleting = false; }
      try { await SB.auth.signOut(); } catch (e) {}
      this._uid = null;
      this._deleting = false;
      return true;
    },

    // ---------- ADMIN ----------
    // ตัวเลขต้อง "ตรงจริง": แยกคนจ่ายเงินจริง (มี stripe_customer) ออกจากคนที่เซ็ตพรีเมียมด้วยมือ
    // (บัญชีแอดมิน / บัญชีให้ Apple reviewer ทดสอบ) และไม่นับคนที่หมดอายุแล้วแต่ธง premium ยังค้าง
    async adminStats() {
      const now = new Date().toISOString();
      const n = async (q) => { const { count } = await q; return count || 0; };
      const P = () => SB.from("profiles").select("id", { count: "exact", head: true });
      // ยังใช้สิทธิ์อยู่จริง = premium true และ (ไม่มีวันหมด หรือวันหมดยังไม่ถึง)
      const live = (q) => q.eq("premium", true).or("premium_until.is.null,premium_until.gt." + now);
      const total = await n(P());
      const paid = await n(live(P()).not("stripe_customer", "is", null));
      const granted = await n(live(P()).is("stripe_customer", null));
      const expired = await n(P().eq("premium", true).lt("premium_until", now));
      const activeSubs = await n(
        P().eq("premium", true).eq("plan", "year").not("stripe_customer", "is", null).gt("premium_until", now)
      );
      let revenue = 0, revenueMonth = 0, recent = [];
      try {
        const { data } = await SB.from("payments")
          .select("id,user_id,plan,amount,currency,at").eq("status", "paid")
          .order("at", { ascending: false }).limit(500);
        const rows = data || [];
        const m0 = new Date(); m0.setDate(1); m0.setHours(0, 0, 0, 0);
        for (const r of rows) {
          const a = Number(r.amount) || 0;
          revenue += a;
          if (r.at && new Date(r.at).getTime() >= m0.getTime()) revenueMonth += a;
        }
        recent = rows.slice(0, 8);
      } catch (e) {}
      const premium = paid + granted;
      return {
        total, premium, paid, granted, expired,
        free: Math.max(0, total - premium),
        activeSubs, revenue, revenueMonth, recent
      };
    },

    // ---------- STORAGE (รูป/ไฟล์) ----------
    // ที่เก็บหลัก = Cloudflare R2 (อ่านฟรี) ผ่าน Worker vela-media
    // ถ้า R2 ล่ม/ยังไม่ได้ตั้งค่า → ตกกลับไปใช้ Supabase Storage เหมือนเดิม
    async _r2Put(path, body) {
      const base = (window.WTN_SUPABASE && window.WTN_SUPABASE.mediaBase) || "";
      if (!base) return null;
      try {
        const { data } = await SB.auth.getSession();
        const tok = data && data.session && data.session.access_token;
        if (!tok) return null;
        const r = await fetch(base + "/u?k=" + encodeURIComponent(path), {
          method: "POST",
          headers: { authorization: "Bearer " + tok, "content-type": body.type || "image/jpeg" },
          body
        });
        // ถูกปฏิเสธเพราะตัวไฟล์/โควตา → ห้ามตกไปอัป Supabase แทน (ไม่งั้นเพดานไม่มีผล)
        // ตกกลับเฉพาะตอน R2 ล่ม/เน็ตหลุด (5xx / fetch พัง)
        if (r.status === 429 || r.status === 413 || r.status === 415) {
          const err = new Error(r.status === 429
            ? "วันนี้อัปรูปถึงเพดานแล้ว (1,500 รูป หรือ 1 GB ต่อวัน) — รูปที่เหลือจะขึ้นคลาวด์เองพรุ่งนี้"
            : r.status === 413 ? "ไฟล์ใหญ่เกิน 12 MB" : "ไฟล์ชนิดนี้อัปขึ้นคลาวด์ไม่ได้");
          err.noFallback = true; err.quota = r.status === 429;
          throw err;
        }
        if (!r.ok) return null;
        const j = await r.json();
        return (j && j.url) || null;
      } catch (e) { if (e && e.noFallback) throw e; return null; }
    },
    async uploadImage(blobOrDataUrl, name) {
      if (!this._uid) throw new Error("ต้องล็อกอินก่อน");
      const path = `users/${this._uid}/img/${Date.now()}_${(name || "f").replace(/[^\w.\-]/g, "_")}`;
      const body = typeof blobOrDataUrl === "string" ? await dataUrlToBlob(blobOrDataUrl) : blobOrDataUrl;
      const r2 = await this._r2Put(path, body);
      if (r2) return r2;
      ok(await SB.storage.from("media").upload(path, body, { contentType: body.type || "image/jpeg", upsert: true }));
      return SB.storage.from("media").getPublicUrl(path).data.publicUrl;
    },
    // อัปโหลดรูปย่อไปไว้คู่กับตัวเต็ม — ชื่อไฟล์เดียวกันแค่เติม _t ก่อนนามสกุล (แอปเดาลิงก์เองได้)
    async uploadThumbFor(fullUrl, blob) {
      if (!this._uid || !fullUrl) return null;
      const m = /\/(?:media|i)\/(users\/[^?]+)$/.exec(fullUrl);
      if (!m) return null;
      const path = m[1].replace(/(\.[a-z0-9]+)$/i, "_t$1");
      const r2 = await this._r2Put(path, blob);
      if (r2) return r2;
      try {
        ok(await SB.storage.from("media").upload(path, blob, { contentType: "image/jpeg", upsert: true }));
        return SB.storage.from("media").getPublicUrl(path).data.publicUrl;
      } catch (e) { return null; }
    },

    // ---------- SUPPORT ----------
    async sendSupport(t) {
      const row = {
        user_id: this._uid || null,
        email: (t.email || "").trim() || null,
        name: (t.name || "").trim() || null,
        kind: t.kind || "other",
        message: String(t.message || "").slice(0, 4000),
        diag: t.diag || null
      };
      ok(await T(SB.from("support_tickets").insert(row), 20000, "sendSupport"));
      return true;
    },
    async listSupport(limit) {
      const data = ok(await T(
        SB.from("support_tickets").select("*").order("created_at", { ascending: false }).limit(limit || 50),
        20000, "listSupport"));
      return data || [];
    },
    async setSupportStatus(id, status) {
      ok(await T(SB.from("support_tickets").update({ status }).eq("id", id), 15000, "setSupportStatus"));
      return true;
    },

    // ---------- STORIES / CHAPTERS ----------
    async saveStory(story) {
      const { id, ...rest } = story;
      const { data } = await SB.from("stories").select("data").eq("id", id).maybeSingle();
      ok(await SB.from("stories").upsert({
        id, owner: this._uid, data: { ...((data && data.data) || {}), ...rest },
        updated_at: new Date().toISOString()
      }));
      return id;
    },
    async saveChapter(storyId, ch) {
      const { id, ...rest } = ch;
      const { data } = await SB.from("chapters").select("data").eq("story_id", storyId).eq("id", id).maybeSingle();
      const merged = { ...((data && data.data) || {}), ...rest };
      ok(await SB.from("chapters").upsert({
        story_id: storyId, id, owner: this._uid, data: merged,
        published: merged.published === true, ord: Number(merged.order) || 0,
        likes: Number(merged.likes) || 0, updated_at: new Date().toISOString()
      }, { onConflict: "story_id,id" }));
    },
    async publishChapter(storyId, cid, on) {
      ok(await SB.from("chapters").update({ published: !!on, updated_at: new Date().toISOString() })
        .eq("story_id", storyId).eq("id", cid));
    },
    async recordView(storyId, cid) {
      try { await SB.rpc("record_chapter_view", { p_story: storyId, p_chapter: cid }); } catch (e) { console.warn("[wtn] recordView", e); }
    },
    async myStories() {
      const rows = ok(await SB.from("stories").select("*").eq("owner", this._uid));
      return (rows || []).map(r => ({ id: r.id, ...r.data, updatedAt: secs(r.updated_at) }));
    },
    async chapters(storyId) {
      const rows = ok(await SB.from("chapters").select("*").eq("story_id", storyId).order("ord", { ascending: true }));
      return (rows || []).map(r => ({ id: r.id, ...r.data, published: r.published, likes: r.likes, updatedAt: secs(r.updated_at) }));
    },
    async getChapter(storyId, cid) {
      try {
        const [{ data: s }, { data: c }] = await Promise.all([
          SB.from("stories").select("*").eq("id", storyId).maybeSingle(),
          SB.from("chapters").select("*").eq("story_id", storyId).eq("id", cid).maybeSingle()
        ]);
        if (!c) return null;
        return {
          story: s ? { id: s.id, ...s.data } : { id: storyId },
          chapter: { id: c.id, ...c.data, published: c.published, likes: c.likes, views: c.views || 0, updatedAt: secs(c.updated_at) }
        };
      } catch (e) { console.warn("[wtn] getChapter", e); return null; }
    },
    async feed(max = 40) {
      const rows = ok(await SB.rpc("feed_chapters", { p_max: max }));
      return (rows || []).map(r => ({
        id: r.id, storyId: r.story_id, owner: r.owner,
        title: r.title, cover: r.cover, excerpt: r.excerpt, hasCover: r.has_cover,
        published: true, likes: r.likes, views: r.views || 0,
        isFromVela: r.is_from_vela, country: r.country, continent: r.continent,
        storyTitle: r.story_title, authorName: r.author_name, updatedAt: secs(r.updated_at)
      }));
    },

    // ---------- BOOKS (เล่มที่แชร์เป็นลิงก์ — เก็บแค่แปลนเล่ม ไม่ใช่ไฟล์) ----------
    // คนดูไม่ต้องล็อกอิน: RLS เปิดอ่านเมื่อ vis = link/public (ดู supabase/books.sql)
    async saveBook(rec) {
      if (!this._uid || !rec || !rec.id) return null;
      ok(await SB.from("books").upsert({
        id: rec.id, owner: this._uid,
        kind: rec.kind || "photo", vis: rec.vis || "link",
        title: rec.title || "", cover: rec.cover || "", author: rec.author || "",
        pages: rec.pages || 0, photos: rec.photos || 0,
        plan: rec.plan || {}, updated_at: new Date().toISOString()
      }));
      return rec.id;
    },
    async getBook(id) {
      try {
        const { data } = await SB.from("books").select("*").eq("id", id).maybeSingle();
        return data || null;
      } catch (e) { console.warn("[wtn] getBook", e); return null; }
    },
    async setBookVis(id, vis) {
      if (!this._uid) return;
      ok(await SB.from("books").update({ vis, updated_at: new Date().toISOString() }).eq("id", id));
    },
    async myBooks() {
      if (!this._uid) return [];
      const rows = ok(await SB.from("books").select("id,kind,vis,title,cover,photos,pages,views,updated_at").eq("owner", this._uid));
      return rows || [];
    },
    async bookView(id) { try { await SB.rpc("record_book_view", { p_id: id }); } catch (e) {} },

    // ---------- MOMENTS ----------
    async publishMoment(id, d) {
      if (!this._uid) return;
      const { data } = await SB.from("moments").select("data").eq("id", id).maybeSingle();
      const merged = { ...((data && data.data) || {}), ...d };
      ok(await SB.from("moments").upsert({
        id, owner: this._uid, data: merged, published: true,
        at: Number(merged.at) || Date.now(), likes: Number(merged.likes) || 0,
        updated_at: new Date().toISOString()
      }));
    },
    async unpublishMoment(id) {
      if (!this._uid) return;
      try { await SB.from("moments").update({ published: false }).eq("id", id); } catch (e) {}
    },
    async deleteStory(storyId) {
      if (!this._uid || !storyId) return;
      try { await SB.from("chapters").delete().eq("story_id", storyId).eq("owner", this._uid); } catch (e) { console.warn("[wtn] deleteStory ch", e); }
      try { await SB.from("stories").delete().eq("id", storyId).eq("owner", this._uid); } catch (e) { console.warn("[wtn] deleteStory st", e); }
    },
    async deleteMoment(id) {
      if (!this._uid) return;
      try { await SB.from("moments").delete().eq("id", id); } catch (e) {}
    },
    async moments(max = 60) {
      const rows = ok(await SB.from("moments").select("*").eq("published", true)
        .order("at", { ascending: false }).limit(max));
      return (rows || []).map(r => ({ id: r.id, ...r.data, at: r.at, likes: r.likes }));
    },
    async toggleMomentLike(momentId) {
      if (!this._uid) return null;
      return ok(await SB.rpc("toggle_moment_like", { p_moment: momentId }));
    },

    // ---------- LIKES / COMMENTS (UI ถอดออกแล้ว — คงไว้ให้เข้ากันได้) ----------
    async toggleLike(storyId, cid) {
      if (!this._uid) return null;
      return ok(await SB.rpc("toggle_chapter_like", { p_story: storyId, p_chapter: cid }));
    },
    async addComment(storyId, cid, name, text) {
      ok(await SB.from("comments").insert({ story_id: storyId, chapter_id: cid, uid: this._uid, name, text }));
    },
    async comments(storyId, cid) {
      const rows = ok(await SB.from("comments").select("*").eq("story_id", storyId).eq("chapter_id", cid)
        .order("at", { ascending: true }));
      return (rows || []).map(r => ({ id: r.id, uid: r.uid, name: r.name, text: r.text, at: secs(r.at) }));
    },

    // ---------- ทริป/เช็คอิน/งบ/เอกสาร (ส่วนตัว) ----------
    async saveTrip(tripId, d) {
      const { data } = await SB.from("trips").select("data").eq("id", tripId).maybeSingle();
      ok(await SB.from("trips").upsert({ id: tripId, owner: this._uid, data: { ...((data && data.data) || {}), ...d } }));
    },
    async saveSub(tripId, coll, id, d) {
      const { data } = await SB.from("trip_items").select("data").eq("trip_id", tripId).eq("coll", coll).eq("id", id).maybeSingle();
      ok(await SB.from("trip_items").upsert({
        trip_id: tripId, coll, id, owner: this._uid, data: { ...((data && data.data) || {}), ...d }
      }, { onConflict: "trip_id,coll,id" }));
    },
    async getSub(tripId, coll) {
      const rows = ok(await SB.from("trip_items").select("*").eq("trip_id", tripId).eq("coll", coll));
      return (rows || []).map(r => ({ id: r.id, ...r.data }));
    },

    // ---------- FULL BACKUP (ซิงก์ทั้งแอปข้ามเครื่อง) ----------
    async wipeBackup() {
      if (!this._uid) return;
      try { await SB.from("backup_versions").delete().eq("user_id", this._uid); } catch (e) {}
      try { await SB.from("backups").delete().eq("user_id", this._uid); } catch (e) {}
      try { await SB.from("backup_meta").delete().eq("user_id", this._uid); } catch (e) {}
      this._seenAt = 0; this._lastVerAt = 0; this._verList = null;
    },
    async pushBackup(obj) {
      if (!this._uid || this._deleting) return;   // กำลังลบบัญชี — ห้ามดันก้อนกลับขึ้นไปสร้างแถวใหม่
      // เนื้อตอนยาวไปอยู่ story_bodies ก่อน — ย่อไม่สำเร็จ (เช่นยังไม่ได้รัน SQL / เน็ตหลุด) = ส่งก้อนเต็มแบบเดิม
      let lean = obj;
      try { lean = await this.deflateBodies(obj); this._bodiesFail = 0; }
      catch (e) { console.warn("[wtn] deflateBodies", e); lean = obj; this._bodiesFail = Date.now(); }   // ล้ม = รอบหน้าแอปกลับไปกั้นเรื่องเล่าแบบเดิม (bodiesOn() คืน false 10 นาที)
      const blob = JSON.stringify(lean);
      if (blob.length > 4000000) { const e = new Error("backup ใหญ่เกิน 4MB"); e.code = "backup/too-large"; throw e; }
      const at = obj._at || Date.now();
      // เนื้อหาไม่เปลี่ยน = ไม่ต้องเขียนซ้ำ (ลด Disk IO/Egress ของ Supabase)
      const sig = blob.length + ":" + hash32(blob);
      if (this._lastSig === sig) { this._seenAt = Math.max(this._seenAt || 0, at); return; }
      ok(await T(SB.from("backups").upsert({ user_id: this._uid, blob, at, updated_at: new Date().toISOString() }), 90000, "pushBackup"));
      this._lastSig = sig;
      this._seenAt = Math.max(this._seenAt || 0, at);
      // เก็บเวอร์ชันย้อนหลัง 7 ชุด ไม่ถี่กว่า 6 ชั่วโมง (เดิม 10 นาที — เขียนก้อนเต็มบ่อยเกิน)
      let verList = null;
      if (!this._lastVerAt || at - this._lastVerAt >= 21600000) {
        this._lastVerAt = at;
        try {
          await SB.from("backup_versions").upsert({ user_id: this._uid, at, blob, ...countsOf(obj) });
          let list = this._verList;
          if (!list) {
            const rows = ok(await SB.from("backup_versions").select("at").eq("user_id", this._uid).order("at", { ascending: false }));
            list = (rows || []).map(r => Number(r.at));
          }
          list = list.filter(x => x && x !== at); list.push(at); list.sort((a, b) => b - a);
          const drop = list.slice(7);
          if (drop.length) await SB.from("backup_versions").delete().eq("user_id", this._uid).in("at", drop);
          this._verList = verList = list.slice(0, 7);
        } catch (e) { console.warn("[wtn] version snap", e); }
      }
      // meta จิ๋ว — ให้เครื่องอื่นฟังผ่าน realtime แทน blob เต็ม
      try {
        await SB.from("backup_meta").upsert(verList
          ? { user_id: this._uid, at, ver_list: verList }
          : { user_id: this._uid, at });
      } catch (e) {}
    },
    async listBackupVersions() {
      if (!this._uid) return [];
      try {
        const rows = ok(await SB.from("backup_versions").select("at,trips,moments").eq("user_id", this._uid).order("at", { ascending: false }));
        return (rows || []).map(r => ({ id: String(r.at), at: Number(r.at), trips: Number(r.trips) || 0, moments: Number(r.moments) || 0 }));
      } catch (e) { console.warn("[wtn] list versions", e); return []; }
    },
    async getBackupVersion(id) {
      if (!this._uid) return null;
      const { data } = await SB.from("backup_versions").select("blob").eq("user_id", this._uid).eq("at", Number(id)).maybeSingle();
      if (!data) return null;
      let o = null;
      try { o = JSON.parse(data.blob); } catch (e) { return null; }
      return await this.inflateBodies(o);
    },
    // อ่านแค่เวลาล่าสุดของก้อนสำรอง (ไม่กี่ไบต์) — ใช้เช็กก่อนโหลด blob เต็ม เพื่อประหยัด egress
    async backupAt() {
      if (!this._uid) return 0;
      try {
        const { data } = await T(SB.from("backup_meta").select("at").eq("user_id", this._uid).maybeSingle(), 15000, "backupAt");
        return Number((data || {}).at || 0);
      } catch (e) { return -1; }   // -1 = เช็คไม่ได้ → ให้ฝั่งแอปดึงเต็มตามเดิม
    },
    async pullBackup() {
      if (!this._uid) return null;
      const { data } = await T(SB.from("backups").select("blob,at").eq("user_id", this._uid).maybeSingle(), 90000, "pullBackup");
      if (!data) return null;
      this._seenAt = Math.max(this._seenAt || 0, Number(data.at) || 0);
      let o = null;
      try { o = JSON.parse(data.blob); } catch (e) { return null; }
      return await this.inflateBodies(o);   // ⚠ เน็ตหลุดระหว่างดึงเนื้อ = โยน error (รอบหน้าลองใหม่) ไม่ส่งก้อนครึ่งๆ ให้แอป
    },
    // ย่อ: เนื้อตอน > BODY_MIN → อัปขึ้น story_bodies (เฉพาะที่คลาวด์ยังไม่มี) แล้วแทนด้วยตัวชี้
    async deflateBodies(obj) {
      const d = obj && obj.data, raw = d && d["wtn-stories"];
      if (!bodiesOn() || !this._uid || typeof raw !== "string" || raw.indexOf('"html"') === -1) return obj;
      let list; try { list = JSON.parse(raw); } catch (e) { return obj; }
      if (!Array.isArray(list)) return obj;
      const uid = this._uid, need = new Map();
      const out = [];
      let changed = false;
      for (const st of list) {
        if (!st || !Array.isArray(st.chapters)) { out.push(st); continue; }
        const chs = [];
        for (const c of st.chapters) {
          if (c && typeof c.html === "string" && c.html.length > BODY_MIN) {
            const h = hashOf(c.html), k = uid + ":" + h;
            if (!bodyMem.has(k)) {
              const v = await bGet(k);
              if (typeof v === "string") bodyMem.set(k, v); else need.set(h, c.html);
            }
            // คงลำดับคีย์เดิม (html อยู่ที่เดิม) · hRef/hLen ต่อท้าย → inflate ได้สตริงเดิมเป๊ะ ไม่งั้นตัวรวมมองว่าเปลี่ยนทุกรอบ
            const o = {};
            for (const key of Object.keys(c)) { if (key === "hRef" || key === "hLen") continue; o[key] = key === "html" ? "" : c[key]; }
            o.hRef = BODY_PFX + h; o.hLen = c.html.length;
            chs.push(o);
            changed = true;
            continue;
          }
          chs.push(c);
        }
        out.push({ ...st, chapters: chs });
      }
      if (!changed) return obj;
      // อัปทีละชุด ~1 MB · ignoreDuplicates = แถวมีอยู่แล้วไม่เป็นไร (เนื้อเดียวกันแน่นอนเพราะชื่อคือ hash)
      let batch = [], size = 0;
      const flush = async () => {
        if (!batch.length) return;
        ok(await T(SB.from("story_bodies").upsert(batch.map(([hash, body]) => ({ user_id: uid, hash, body })),
          { onConflict: "user_id,hash", ignoreDuplicates: true }), 60000, "story_bodies put"));
        for (const [hash, body] of batch) { const k = uid + ":" + hash; bodyMem.set(k, body); await bPut(k, body); }
        batch = []; size = 0;
      };
      for (const [hash, body] of need) {
        batch.push([hash, body]); size += body.length;
        if (size > 900000) await flush();
      }
      await flush();
      return { ...obj, data: { ...d, "wtn-stories": JSON.stringify(out) } };
    },
    // ขยาย: ตัวชี้ sbh: → เนื้อจริง (จากเครื่องก่อน ไม่มีค่อยดึงจากคลาวด์)
    //   ดึงไม่ได้เพราะเน็ต = โยน error · ดึงได้แต่ไม่มีแถว = ปล่อยเป็นตัวชี้ (แอปถือว่า "เนื้อไม่ครบ" ไม่ดันทับคลาวด์)
    async inflateBodies(obj) {
      const d = obj && obj.data, raw = d && d["wtn-stories"];
      if (!this._uid || typeof raw !== "string" || raw.indexOf('"hRef":"' + BODY_PFX) === -1) return obj;
      let list; try { list = JSON.parse(raw); } catch (e) { return obj; }
      if (!Array.isArray(list)) return obj;
      const uid = this._uid, want = new Set();
      list.forEach(st => (st && Array.isArray(st.chapters) ? st.chapters : []).forEach(c => {
        if (c && typeof c.hRef === "string" && c.hRef.indexOf(BODY_PFX) === 0 && !c.html) want.add(c.hRef.slice(BODY_PFX.length));
      }));
      const miss = [];
      for (const h of want) {
        const k = uid + ":" + h;
        if (bodyMem.has(k)) continue;
        const v = await bGet(k);
        if (typeof v === "string") bodyMem.set(k, v); else miss.push(h);
      }
      for (let i = 0; i < miss.length; i += 40) {
        const part = miss.slice(i, i + 40);
        const rows = ok(await T(SB.from("story_bodies").select("hash,body").eq("user_id", uid).in("hash", part), 60000, "story_bodies get"));
        for (const r of rows || []) { const k = uid + ":" + r.hash; bodyMem.set(k, r.body); await bPut(k, r.body); }
      }
      const out = list.map(st => {
        if (!st || !Array.isArray(st.chapters)) return st;
        return { ...st, chapters: st.chapters.map(c => {
          if (!c || typeof c.hRef !== "string" || c.hRef.indexOf(BODY_PFX) !== 0 || c.html) return c;
          const body = bodyMem.get(uid + ":" + c.hRef.slice(BODY_PFX.length));
          if (typeof body !== "string") { console.warn("[wtn] story body missing", c.hRef); return c; }
          const o = {};
          for (const key of Object.keys(c)) { if (key === "hRef" || key === "hLen") continue; o[key] = key === "html" ? body : c[key]; }
          if (!("html" in o)) o.html = body;
          return o;
        }) };
      });
      return { ...obj, data: { ...d, "wtn-stories": JSON.stringify(out) } };
    },
    bodiesOn() { return bodiesOn() && !(this._bodiesFail && Date.now() - this._bodiesFail < 600000); },
    BODY_MIN,
    subscribeBackup(cb) {
      if (!this._uid) return () => {};
      const ch = SB.channel("wtn-backup-" + this._uid)
        .on("postgres_changes",
          { event: "*", schema: "public", table: "backup_meta", filter: "user_id=eq." + this._uid },
          payload => {
            const at = Number((payload.new || {}).at || 0);
            if (!at || at <= (this._seenAt || 0)) return;   // echo ของเราเอง/ของเก่า
            this._seenAt = at;
            cb({ _at: at });   // แจ้งเฉยๆ ว่ามีของใหม่ — ฝั่งแอปตัดสินใจเองว่าจะดึงก้อนเต็มไหม (ประหยัด egress)
          })
        .subscribe();
      return () => { try { SB.removeChannel(ch); } catch (e) {} };
    },

    // ---------- AI กลาง (Edge Function ที่ถือคีย์ Gemini) ----------
    async aiComplete(prompt) {
      const { data, error } = await SB.functions.invoke("ai-complete", { body: { prompt } });
      if (data && data.code === "no-credits") { const e = new Error(data.error || "เครดิต AI หมดแล้ว"); e.code = "no-credits"; e.credits = data.credits; throw e; }
      if (error) {
        let detail = "", code = "";
        try {
          const r = error.context;
          if (r && typeof r.text === "function") {
            const t = await r.text();
            try { const j = JSON.parse(t) || {}; detail = j.error || t; code = j.code || ""; } catch (e) { detail = t; }
          }
        } catch (e) {}
        // เก็บ code ด้วย (premium-only / no-credits / empty-answer) — เดิมทิ้ง ฝั่งแอปเลยแยกกรณีไม่ได้
        const err = new Error(detail || (error && error.message) || "เรียก AI ไม่สำเร็จ");
        if (code) err.code = code;
        throw err;
      }
      if (data && data.error) throw new Error(data.error);
      if (data && typeof data.credits === "number") this._credits = data.credits;
      // ⚠⚠ ธงนี้สำคัญ: true = คำตอบโดนตัดกลางคันเพราะชนเพดานโทเคนขาออก
      //   ห้ามทิ้ง — ของเดิมหยิบแต่ data.text ทำให้แผนขาดวันแบบเงียบๆ (ตัวซ่อม JSON ปะให้เนียนจนไม่มีใครรู้)
      //   ฝั่งแอปอ่านต่อที่ be._truncated ทันทีหลังเรียก (แบบเดียวกับ _credits)
      this._truncated = !!(data && data.truncated);
      return (data && data.text) || "";
    },
    // ยอดเครดิตคงเหลือ (รีเซ็ตรายเดือนคิดฝั่งเซิร์ฟเวอร์)
    async aiCredits() {
      if (!this._uid) return null;
      const { data, error } = await SB.functions.invoke("ai-complete", { body: { peek: true } });
      if (error || !data || data.error) return null;
      this._credits = data.credits;
      return data;
    }
  };

  window.WTNBackend = api;
  window.dispatchEvent(new Event("wtn-backend-ready"));
  console.info("[wtn] Supabase backend พร้อมใช้งาน");
}

boot().catch(e => console.error("[wtn] backend boot error", e));
