/**
 * vela-media — Cloudflare Worker + R2: เก็บ/เสิร์ฟรูปของแอปบนโดเมนเราเอง
 *
 *   GET  https://onevela.net/i/users/<uid>/img/<file>.jpg   → รูป (จาก R2)
 *   POST https://onevela.net/i/u?k=users/<uid>/img/x.jpg    → อัปโหลด (ต้องมี token)
 *   POST https://onevela.net/i/purge                         → ลบรูปทั้งหมดใต้ users/<uid>/ (ต้องมี token · ใช้ตอนลบบัญชี)
 *
 * ทำไม: Supabase Free ให้ egress 5 GB/เดือน — รูปกินเกือบหมด
 *       R2 อ่านฟรีไม่จำกัด เก็บฟรี 10 GB → ค่าโหลดรูปเหลือ 0
 *
 * ✦ ย้ายรูปเก่าอัตโนมัติ: ถ้าใน R2 ยังไม่มีไฟล์นั้น Worker จะไปดึงจาก Supabase
 *   Storage ให้ แล้ว "ก๊อปเก็บลง R2" ไว้เลย ครั้งต่อไปไม่แตะ Supabase อีก
 *   → ไม่ต้องรันสคริปต์ย้ายข้อมูล ไม่ต้องแก้ลิงก์ที่เก็บไว้ในฐานข้อมูล
 *
 * ══ ติดตั้ง (ครั้งเดียว) ══
 * 1) Cloudflare → R2 → Create bucket  ชื่อ  vela-media   (Location: Automatic)
 *
 * 2) Workers & Pages → Create → Worker  ชื่อ  vela-media
 *    → Deploy → Edit code → ลบของเดิม วางไฟล์นี้ → Deploy
 *
 * 3) Worker นั้น → Settings → Bindings → Add → R2 bucket
 *      Variable name: MEDIA        Bucket: vela-media
 *
 * 4) Worker นั้น → Settings → Variables and Secrets → Add
 *      SUPABASE_URL  = https://glnpyzlbalxnqrqxdsuo.supabase.co
 *      SUPABASE_ANON = (anon key จาก supabase-config.js)
 *
 * 5) Worker นั้น → Domains & Routes → Add → Route
 *      Route: onevela.net/i/*      Zone: onevela.net
 *    ⚠ DNS ของ onevela.net ต้องเปิดพร็อกซี (เมฆส้ม)
 *
 * 6) ในโปรเจกต์: supabase-config.js → mediaBase: "https://onevela.net/i"
 *
 * หมายเหตุ: bucket ไม่ต้องเปิด public access — Worker เป็นคนเสิร์ฟให้
 *
 * ══ ความปลอดภัย (12 ธ.ค. 2569) ══
 * - รับเฉพาะ jpg/jpeg/png/webp/gif/avif และ pdf (ตั๋ว/เอกสารในหน้า "ตั๋ว & เอกสาร") · นามสกุลอื่น = 415
 * - content-type ไม่เชื่อที่ผู้ส่งบอก — ใช้ได้เฉพาะชนิดในรายการ ไม่งั้นคิดจากนามสกุล
 * - ตอนเสิร์ฟใส่ nosniff + CSP sandbox → ต่อให้มีไฟล์ HTML หลุดเข้ามา ก็รันสคริปต์บน onevela.net ไม่ได้
 * - เอาเส้นทางแอดมิน /i/_keys /i/_copy /i/_has ออกแล้ว (ย้ายรูปเสร็จนานแล้ว)
 *   → ลบ Secret ADMIN_TOKEN และ SUPABASE_SERVICE ออกจาก Worker ได้เลย ไม่มีโค้ดไหนใช้
 */

const PREFIX = '/i/';
// ขยับเลขนี้เมื่อเปลี่ยน header ตอนเสิร์ฟ — ของในแคชเดิม (เก็บไว้ได้ถึงปี) จะไม่ถูกใช้อีก
const CACHE_VER = '2';
const SB_MEDIA = '/storage/v1/object/public/media/';

const cors = (r) => {
  const h = new Headers(r.headers);
  h.set('Access-Control-Allow-Origin', '*');
  h.set('Access-Control-Allow-Headers', 'authorization,content-type');
  h.set('Access-Control-Allow-Methods', 'GET,HEAD,POST,OPTIONS');
  return new Response(r.body, { status: r.status, headers: h });
};
const json = (o, s) => cors(new Response(JSON.stringify(o), {
  status: s || 200, headers: { 'content-type': 'application/json; charset=utf-8' }
}));

// ตรวจ token ของ Supabase → คืน uid (null = ไม่ผ่าน)
async function uidOf(req, env) {
  const auth = req.headers.get('authorization') || '';
  if (!/^bearer\s+/i.test(auth)) return null;
  try {
    const r = await fetch(env.SUPABASE_URL + '/auth/v1/user', {
      headers: { authorization: auth, apikey: env.SUPABASE_ANON }
    });
    if (!r.ok) return null;
    const u = await r.json();
    return (u && u.id) || null;
  } catch (e) { return null; }
}

// นามสกุลที่รับ → ชนิดไฟล์
const EXT_TYPE = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', pdf: 'application/pdf'
};
// ชนิดที่ยอมใช้ตามที่ผู้ส่งบอก (heic: ตั๋วที่ถ่ายจาก iPhone อัปเป็น .jpg แต่เนื้อเป็น heic)
const SAFE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif',
  'image/heic', 'image/heif', 'application/pdf'];

const extOf = (key) => {
  const last = key.split('/').pop() || '';
  return last.indexOf('.') === -1 ? '' : (last.split('.').pop() || '').toLowerCase();
};
function guessType(key) {
  return EXT_TYPE[extOf(key)] || 'image/jpeg';
}
// ชนิดที่จะใช้จริง: ที่บอกมาใช้ได้ถ้าอยู่ในรายการ และกลุ่มตรงกับนามสกุล (pdf ↔ pdf · รูป ↔ รูป)
function pickType(key, claimed) {
  const t = String(claimed || '').split(';')[0].trim().toLowerCase();
  const byExt = guessType(key);
  if (SAFE_TYPES.indexOf(t) === -1) return byExt;
  return (t === 'application/pdf') === (byExt === 'application/pdf') ? t : byExt;
}
// header กันไฟล์ถูกตีความเป็นหน้าเว็บ — PDF ไม่ใส่ sandbox เพราะตัวเปิด PDF ของ Chrome จะขึ้นหน้าว่าง
function harden(h, ct) {
  h.set('x-content-type-options', 'nosniff');
  if (ct !== 'application/pdf') h.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
}

async function serve(req, env, key, ctx) {
  const cache = caches.default;
  const u = new URL(req.url);
  const ck = new Request(u.origin + u.pathname + '?cv=' + CACHE_VER, { method: 'GET' });
  const hit = await cache.match(ck);
  if (hit) return req.method === 'HEAD' ? new Response(null, { headers: hit.headers }) : hit;

  let obj = await env.MEDIA.get(key);

  // ยังไม่มีใน R2 → ไปเอาจาก Supabase แล้วเก็บลง R2 (ย้ายทีละรูปตอนถูกเรียกใช้)
  if (!obj) {
    const up = await fetch(env.SUPABASE_URL + SB_MEDIA + key);
    if (!up.ok) return cors(new Response('not found', { status: 404 }));
    const buf = await up.arrayBuffer();
    const ct = pickType(key, up.headers.get('content-type'));
    ctx.waitUntil(env.MEDIA.put(key, buf, { httpMetadata: { contentType: ct } }));
    const sh = new Headers({ 'content-type': ct, 'cache-control': 'public, max-age=31536000, immutable', 'x-vela-src': 'supabase' });
    harden(sh, ct);
    const res = cors(new Response(buf, { headers: sh }));
    ctx.waitUntil(cache.put(ck, res.clone()));
    return req.method === 'HEAD' ? new Response(null, { headers: res.headers }) : res;
  }

  const h = new Headers();
  obj.writeHttpMetadata(h);
  // ไฟล์เก่าที่เก็บชนิดแปลกๆ ไว้ (เช่น text/html) → เสิร์ฟเป็นชนิดตามนามสกุลแทน
  const ct = pickType(key, h.get('content-type'));
  h.set('content-type', ct);
  harden(h, ct);
  h.set('etag', obj.httpEtag);
  h.set('cache-control', 'public, max-age=31536000, immutable');
  h.set('access-control-allow-origin', '*');
  h.set('x-vela-src', 'r2');
  if (req.method === 'HEAD') return new Response(null, { headers: h });
  const res = new Response(obj.body, { headers: h });
  ctx.waitUntil(cache.put(ck, res.clone()));
  return res;
}

async function upload(req, env) {
  const uid = await uidOf(req, env);
  if (!uid) return json({ error: 'unauthorized' }, 401);

  const key = new URL(req.url).searchParams.get('k') || '';
  if (!/^users\/[\w-]+\/[\w./-]+$/.test(key) || key.indexOf('..') !== -1)
    return json({ error: 'bad key' }, 400);
  if (key.indexOf('users/' + uid + '/') !== 0) return json({ error: 'forbidden' }, 403);
  if (!EXT_TYPE[extOf(key)]) return json({ error: 'unsupported type' }, 415);

  const buf = await req.arrayBuffer();
  if (!buf.byteLength) return json({ error: 'empty' }, 400);
  if (buf.byteLength > 12 * 1024 * 1024) return json({ error: 'too large' }, 413);

  const ct = pickType(key, req.headers.get('content-type'));
  await env.MEDIA.put(key, buf, { httpMetadata: { contentType: ct } });
  return json({ url: new URL(req.url).origin + PREFIX + key });
}

// ลบบัญชี: ลบทุกไฟล์ใต้ users/<uid>/ ของคนที่ถือ token เท่านั้น
// ทำทีละ 1,000 ไฟล์ · จำกัดเวลา ~20 วิ ต่อคำขอ → ตอบ { more: true } ให้แอปเรียกซ้ำจนหมด
async function purge(req, env) {
  const uid = await uidOf(req, env);
  if (!uid) return json({ error: 'unauthorized' }, 401);
  const prefix = 'users/' + uid + '/';
  const t0 = Date.now();
  let deleted = 0;
  while (Date.now() - t0 < 20000) {
    // ไม่ต้องใช้ cursor — ลบของหน้าแรกแล้ว list ใหม่ หน้าถัดไปก็กลายเป็นหน้าแรกเอง
    const page = await env.MEDIA.list({ prefix: prefix, limit: 1000 });
    const keys = (page.objects || []).map(o => o.key);
    if (!keys.length) return json({ deleted: deleted, more: false });
    await env.MEDIA.delete(keys);
    deleted += keys.length;
  }
  return json({ deleted: deleted, more: true });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return cors(new Response(null, { status: 204 }));
    if (!url.pathname.startsWith(PREFIX)) return new Response('not found', { status: 404 });

    const rest = url.pathname.slice(PREFIX.length);
    if (rest === 'u') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return upload(req, env);
    }
    if (rest === 'purge') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      try { return await purge(req, env); }
      catch (e) { return json({ error: String((e && e.message) || e) }, 500); }
    }
    if (rest.charAt(0) === '_') return json({ error: 'not found' }, 404);   // เส้นทางแอดมินเดิม — ปิดแล้ว
    if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'method' }, 405);

    const key = decodeURIComponent(rest);
    if (!key || key.indexOf('..') !== -1) return cors(new Response('bad key', { status: 400 }));
    return serve(req, env, key, ctx);
  }
};
