/**
 * vela-share — Cloudflare Worker: การ์ดลิงก์แชร์เรื่องเล่า บนโดเมนเราเอง
 *
 * ลิงก์ที่ได้:  https://onevela.net/s/<storyId>/<chapterId>
 * โพสต์บน Facebook / LINE จะขึ้น onevela.net + ปกกับชื่อตอนจริง
 *
 * ตัวนี้ทำงานจบในตัว — อ่านข้อมูลตอนจาก Supabase REST เอง
 * ไม่ต้อง deploy Edge Function ที่ Supabase
 *
 * ⚠ สำคัญ (บทเรียน 28 ส.ค. 2026): ห้าม select ก้อน data ทั้งก้อน
 * เนื้อตอนโตได้หลาย MB (เคยเจอ 2.8 MB) → Worker ฟรีประมวลผลไม่ทัน (CPU 10ms)
 * → ตกไปใช้การ์ดกลางทุกครั้ง  ดึงเฉพาะฟิลด์ที่ใช้เท่านั้น
 *
 * ══ ติดตั้ง (ครั้งเดียว) ══
 * 1) Cloudflare → Workers & Pages → Create → Worker
 *    ตั้งชื่อ vela-share → Deploy → Edit code → ลบของเดิม วางไฟล์นี้ → Deploy
 *
 * 2) Worker นั้น → Settings → Variables and Secrets → Add
 *      SUPABASE_URL  = https://glnpyzlbalxnqrqxdsuo.supabase.co
 *      SUPABASE_ANON = (anon key จาก supabase-config.js — เปิดเผยได้ ไม่ใช่ความลับ)
 *      APP_URL       = https://onevela.net/app
 *
 * 3) Worker นั้น → Domains → Add → Route
 *      Route: onevela.net/s/*        Zone: onevela.net
 *      Route: onevela.net/b/*        Zone: onevela.net   ← ลิงก์แชร์เล่ม (เพิ่ม 8 ก.ย. 2026)
 *    ⚠ DNS ของ onevela.net ต้องเปิดพร็อกซี (เมฆส้ม) ไม่งั้น route ไม่ทำงาน
 *
 * 4) ในโปรเจกต์: supabase-config.js → shareBase: "https://onevela.net/s"
 *
 * (ไม่บังคับ) อยากให้การ์ดมีคำโปรยจากเนื้อเรื่องจริง — รัน
 * supabase/share-chapter.sql ใน Supabase SQL Editor ครั้งเดียว
 *
 * ลิงก์แชร์เล่ม (/b/<id>) ต้องรัน supabase/books.sql ครั้งเดียวก่อน (สร้างตาราง books + share_book)
 */

const E = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const clip = (s, n) => {
  const t = String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
};

const MEDIA_BASE = 'https://onevela.net/i';
const SB_MEDIA = '/storage/v1/object/public/media/';

// ลิงก์รูปเก่าชี้ไป Supabase Storage ตรง ๆ — ครอว์เลอร์ของ Facebook/LINE กับคนที่เปิด
// ลิงก์แชร์จะดูดรูปขนาดเต็มจาก Supabase ทุกครั้ง (กิน egress หนักสุดในระบบ)
// → เปลี่ยนเป็นโดเมนเราเอง (R2 อ่านฟรี + Worker ย้ายรูปให้เองรอบเดียว)
const cdn = (v) => {
  const i = v.indexOf(SB_MEDIA);
  return i === -1 ? v : MEDIA_BASE + '/' + v.slice(i + SB_MEDIA.length);
};
const https = (v) => (typeof v === 'string' && v.startsWith('https://')) ? cdn(v) : '';

function page(o) {
  // ประกาศขนาดเฉพาะรูปที่รู้ขนาดจริง — บอกผิดแล้ว Facebook จะครอปหรือหล่นเป็นการ์ดเล็ก
  const dims = o.sized
    ? '<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">'
    : '';
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${E(o.title)}</title>
<link rel="canonical" href="${E(o.url)}">
<meta name="description" content="${E(o.desc)}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Vela">
<meta property="og:locale" content="th_TH">
<meta property="og:url" content="${E(o.url)}">
<meta property="og:title" content="${E(o.title)}">
<meta property="og:description" content="${E(o.desc)}">
<meta property="og:image" content="${E(o.image)}">
<meta property="og:image:secure_url" content="${E(o.image)}">
${dims}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${E(o.title)}">
<meta name="twitter:description" content="${E(o.desc)}">
<meta name="twitter:image" content="${E(o.image)}">
<link rel="icon" href="${E(o.app)}/logo.png">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Anuphan:wght@400;500;600;700&family=Chonburi&display=swap" rel="stylesheet">
<script>
  /* คนกดลิงก์ → เข้าแอปเลย  (crawler ไม่รัน script จึงอ่าน og ข้างบนได้ครบ) */
  location.replace(${JSON.stringify(o.target)});
</script>
</head>
<body style="margin:0;min-height:100vh;background:#f6efe2;font-family:'Anuphan',system-ui,sans-serif;display:flex;align-items:center;justify-content:center;padding:28px">
  <div style="max-width:420px;text-align:center">
    <img src="${E(o.image)}" alt="" style="width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:18px;background:#e6dbc7">
    <h1 style="font-family:'Chonburi',serif;font-weight:400;font-size:24px;line-height:1.35;color:#2b241f;margin:20px 0 8px">${E(o.title)}</h1>
    <p style="font:500 15px/1.7 'Anuphan';color:#6c5f4f;margin:0 0 22px;text-wrap:pretty">${E(o.desc)}</p>
    <a href="${E(o.target)}" style="display:inline-block;background:#c05f39;color:#fff;font:600 16px 'Anuphan';text-decoration:none;padding:13px 26px;border-radius:14px">อ่านต่อใน Vela</a>
    <div style="font:500 13px 'Anuphan';color:#a1927c;margin-top:18px">${E(o.author)} · onevela.net</div>
  </div>
</body>
</html>`;
}

// ดึงข้อมูลตอน — เบาที่สุดเท่าที่ทำได้ (ห้ามลากก้อน data ทั้งก้อน)
async function loadChapter(env, st, ch) {
  const base = env.SUPABASE_URL.replace(/\/+$/, '');
  const H = { apikey: env.SUPABASE_ANON, Authorization: `Bearer ${env.SUPABASE_ANON}` };

  // ทางที่ 1: ฟังก์ชัน share_chapter (ได้คำโปรยจากเนื้อเรื่องจริง — ถ้ารัน SQL ไว้)
  try {
    const r = await fetch(`${base}/rest/v1/rpc/share_chapter`, {
      method: 'POST',
      headers: { ...H, 'content-type': 'application/json' },
      body: JSON.stringify({ p_story: st, p_chapter: ch }),
    });
    if (r.ok) {
      const rows = await r.json();
      const d = Array.isArray(rows) ? rows[0] : rows;
      if (d && (d.title || d.cover || d.excerpt)) {
        return { title: d.title, cover: d.cover || d.photo, excerpt: d.excerpt, author: d.author_name };
      }
    }
  } catch (_e) { /* ไม่มีฟังก์ชัน → ใช้ทางที่ 2 */ }

  // ทางที่ 2: select เฉพาะฟิลด์ในก้อน JSON (ไม่มีคำโปรย แต่ได้ชื่อตอน + ปก)
  try {
    const q = `${base}/rest/v1/chapters` +
      `?story_id=eq.${encodeURIComponent(st)}&id=eq.${encodeURIComponent(ch)}` +
      `&published=eq.true&limit=1` +
      `&select=title:data->>title,cover:data->>cover,author_name:data->>authorName,photo:data->photos->>0`;
    const r = await fetch(q, { headers: H });
    if (!r.ok) return null;
    const rows = await r.json();
    const d = rows?.[0];
    if (!d) return null;
    return { title: d.title, cover: d.cover || d.photo, excerpt: '', author: d.author_name };
  } catch (_e) { return null; }
}

// ══ หน้าอ่านเบาๆ ของลิงก์แชร์ตอน (ข้อ 14 · 12 ธ.ค. 2569) ══
// เดิม /s/ พาคนเข้าแอป 1.6 MB ทันที และ Google ไม่เห็นเนื้อเรื่องเลย
// ตอนนี้ Worker วาดหน้าอ่านเองพร้อมปุ่ม "เปิดใน Vela" · ต้องรัน supabase/share-chapter-page.sql ก่อน
// ถ้ายังไม่ได้รัน / ตอนยาวเกิน / เนื้อว่าง → ถอยไปใช้หน้าเดิมที่พาเข้าแอป (ไม่พัง)

// ดึงเนื้อตอน — ฟังก์ชันฝั่ง database ตัดรูป data: ทิ้งและไม่ส่งตอนที่ยาวเกิน 120,000 ตัวอักษร
async function loadChapterPage(env, st, ch) {
  const base = env.SUPABASE_URL.replace(/\/+$/, '');
  const H = { apikey: env.SUPABASE_ANON, Authorization: `Bearer ${env.SUPABASE_ANON}` };
  try {
    const r = await fetch(`${base}/rest/v1/rpc/share_chapter_page`, {
      method: 'POST',
      headers: { ...H, 'content-type': 'application/json' },
      body: JSON.stringify({ p_story: st, p_chapter: ch }),
    });
    if (!r.ok) return null;
    const d = await r.json();
    return d && typeof d === 'object' && !Array.isArray(d) ? d : null;
  } catch (_e) { return null; }
}

// ⚠ กรองแบบเดียวกับ sanitizeHtml ในแอป (ข้อ 3) — แท็ก/แอตทริบิวต์ที่ไม่อยู่ในรายการถูกตัดทิ้ง
//   ใช้ HTMLRewriter (ตัวแยก HTML ของ Cloudflare เอง เร็ว ไม่กิน CPU) ห้ามเปลี่ยนไปใช้ regex
const DROP = new Set(['script', 'style', 'meta', 'link', 'title', 'head', 'noscript', 'iframe', 'frame', 'frameset',
  'object', 'embed', 'svg', 'math', 'form', 'input', 'button', 'textarea', 'select', 'template', 'base',
  'video', 'audio', 'source', 'canvas', 'applet', 'param', 'xmp', 'plaintext', 'noembed', 'noframes']);
const KEEP = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'a', 'img', 'ul', 'ol', 'li',
  'blockquote', 'h3', 'h4', 'hr', 'figure', 'figcaption']);
const RENAME = { h1: 'h3', h2: 'h3', h5: 'h4', h6: 'h4', div: 'p', section: 'p', article: 'p', pre: 'p' };
const YT_ID = /^[A-Za-z0-9_-]{6,20}$/;

const safeUrl = (v, img) => {
  const t = String(v || '').trim();
  if (!/^https?:\/\//i.test(t)) return '';
  if (/[\u0000-\u001f\s"'<>`]/.test(t)) return '';
  return img ? cdn(t) : t;
};
const ytCard = (id) =>
  `<a class="yt" href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener noreferrer">` +
  `<img src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="คลิป YouTube" loading="lazy"><span>▶</span></a>`;

async function cleanHtml(html) {
  const rw = new HTMLRewriter()
    .onDocument({
      comments(c) { c.remove(); },
      doctype() {},
      // ข้อความดิบที่มี < > (เช่น "<" ติดกับแท็กที่ถูกตัด) ต้องหนีอีกรอบ ไม่งั้นต่อกันแล้วกลายเป็นแท็กใหม่ได้
      text(t) { if (/[<>]/.test(t.text)) t.replace(t.text.replace(/</g, '&lt;').replace(/>/g, '&gt;'), { html: true }); },
    })
    .on('*', {
      element(el) {
        const tag = el.tagName.toLowerCase();
        if (DROP.has(tag)) { el.remove(); return; }
        const cls = ' ' + (el.getAttribute('class') || '') + ' ';
        if (cls.includes(' wtn-embed ')) {
          const id = String(el.getAttribute('data-yt') || '');
          if (YT_ID.test(id)) el.replace(ytCard(id), { html: true }); else el.remove();
          return;
        }
        const t = RENAME[tag] || tag;
        if (!KEEP.has(t)) { el.removeAndKeepContent(); return; }
        if (t !== tag) el.tagName = t;
        const href = t === 'a' ? safeUrl(el.getAttribute('href'), false) : '';
        const src = t === 'img' ? safeUrl(el.getAttribute('src'), true) : '';
        const alt = t === 'img' ? String(el.getAttribute('alt') || '') : '';
        for (const [n] of [...el.attributes]) el.removeAttribute(n);
        if (t === 'img') {
          if (!src) { el.remove(); return; }
          el.setAttribute('src', src);
          if (alt) el.setAttribute('alt', alt);
          el.setAttribute('loading', 'lazy');
          el.setAttribute('decoding', 'async');
        }
        if (t === 'a' && href) {
          el.setAttribute('href', href);
          el.setAttribute('target', '_blank');
          el.setAttribute('rel', 'noopener noreferrer nofollow');
        }
      },
    });
  return rw.transform(new Response(html)).text();
}

const jsonLd = (o) => JSON.stringify(o).replace(/</g, '\\u003c');

function readPage(o) {
  const dims = o.sized
    ? '<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">'
    : '';
  const ld = jsonLd({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: o.title, description: o.desc, image: o.image, url: o.url, inLanguage: 'th',
    author: { '@type': 'Person', name: o.author },
    ...(o.updated ? { dateModified: o.updated } : {}),
    publisher: { '@type': 'Organization', name: 'Vela', url: 'https://onevela.net' },
  });
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${E(o.title)} · Vela</title>
<link rel="canonical" href="${E(o.url)}">
<meta name="description" content="${E(o.desc)}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Vela">
<meta property="og:locale" content="th_TH">
<meta property="og:url" content="${E(o.url)}">
<meta property="og:title" content="${E(o.title)}">
<meta property="og:description" content="${E(o.desc)}">
<meta property="og:image" content="${E(o.image)}">
<meta property="og:image:secure_url" content="${E(o.image)}">
${dims}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${E(o.title)}">
<meta name="twitter:description" content="${E(o.desc)}">
<meta name="twitter:image" content="${E(o.image)}">
<meta name="theme-color" content="#f6efe2">
<link rel="icon" href="${E(o.app)}/logo.png">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Anuphan:wght@400;500;600;700&family=Chonburi&display=swap" rel="stylesheet">
<script type="application/ld+json">${ld}</script>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f6efe2;color:#2b241f;font:400 18px/1.85 'Anuphan',system-ui,sans-serif;-webkit-text-size-adjust:100%}
.bar{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:10px;padding:10px 16px;background:rgba(246,239,226,.94);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border-bottom:1px solid #e6dbc7}
.bar img{width:28px;height:28px;border-radius:8px}
.bar b{font:400 17px 'Chonburi',serif;flex:1}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 18px;border-radius:12px;background:#c05f39;color:#fff;font:600 15px 'Anuphan',sans-serif;text-decoration:none}
main{max-width:680px;margin:0 auto;padding:0 20px 40px}
.cover{display:block;width:calc(100% + 40px);margin:0 -20px;aspect-ratio:16/9;object-fit:cover;background:#e6dbc7}
.kick{margin:22px 0 4px;font:500 14px 'Anuphan';color:#8a7d6f}
h1{font:400 28px/1.4 'Chonburi',serif;margin:0 0 6px}
.by{font:500 14px 'Anuphan';color:#8a7d6f;margin-bottom:22px}
.body p{margin:0 0 1.1em}
.body h3{font:400 22px/1.45 'Chonburi',serif;margin:1.6em 0 .5em}
.body h4{font:700 19px/1.5 'Anuphan';margin:1.4em 0 .4em}
.body img{display:block;max-width:100%;height:auto;margin:1.2em auto;border-radius:12px}
.body figure{margin:1.4em 0}
.body figure img{margin:0 auto}
.body figcaption{font-size:14px;color:#8a7d6f;text-align:center;margin-top:6px}
.body blockquote{margin:1.2em 0;padding:4px 0 4px 16px;border-left:3px solid #c05f39;color:#5a4d40}
.body a{color:#a54d2c}
.body hr{border:0;border-top:1px solid #e0d3bd;margin:2em 0}
.yt{position:relative;display:block;margin:1.2em 0;border-radius:12px;overflow:hidden;background:#000}
.yt img{width:100%;aspect-ratio:16/9;object-fit:cover;margin:0;border-radius:0;opacity:.85}
.yt span{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#fff;font-size:48px;text-shadow:0 2px 12px rgba(0,0,0,.5)}
.end{margin-top:36px;padding:22px;border-radius:18px;background:#fffaf1;border:1px solid #e6dbc7;text-align:center}
.end p{margin:0 0 14px;font:500 16px/1.6 'Anuphan';color:#5a4d40}
.foot{text-align:center;font:500 13px 'Anuphan';color:#a1927c;padding:8px 0 30px}
.foot a{color:inherit}
</style>
</head>
<body>
<div class="bar"><img src="${E(o.app)}/logo.png" alt=""><b>Vela</b><a class="btn" href="${E(o.target)}">เปิดใน Vela</a></div>
<main>
${o.cover ? `<img class="cover" src="${E(o.cover)}" alt="">` : ''}
${o.kick ? `<div class="kick">${E(o.kick)}</div>` : '<div style="height:22px"></div>'}
<h1>${E(o.title)}</h1>
<div class="by">โดย ${E(o.author)}</div>
<article class="body">
${o.html}
</article>
<div class="end">
<p>อ่านตอนอื่นของเรื่องนี้ กดถูกใจ หรือเริ่มวางแผนทริปของคุณเอง</p>
<a class="btn" href="${E(o.target)}">เปิดใน Vela</a>
</div>
</main>
<div class="foot">เขียนด้วย <a href="https://onevela.net">Vela</a> · ทริปหน้าไปไหน</div>
</body>
</html>`;
}

// ดึงข้อมูลเล่มที่แชร์ (โฟโต้บุ๊ก/หนังสือ) — เฉพาะปก+ชื่อ+จำนวน ห้ามลากก้อน plan
async function loadBook(env, id) {
  const base = env.SUPABASE_URL.replace(/\/+$/, '');
  const H = { apikey: env.SUPABASE_ANON, Authorization: `Bearer ${env.SUPABASE_ANON}` };
  try {
    const r = await fetch(`${base}/rest/v1/rpc/share_book`, {
      method: 'POST',
      headers: { ...H, 'content-type': 'application/json' },
      body: JSON.stringify({ p_id: id }),
    });
    if (!r.ok) return null;
    const rows = await r.json();
    const d = Array.isArray(rows) ? rows[0] : rows;
    if (!d || (!d.title && !d.cover)) return null;
    return d;
  } catch (_e) { return null; }
}

// ── แคช 10 นาที (ข้อ 15 · 14 ธ.ค. 2569) ─────────────────────────────────────
// ลิงก์ที่ถูกแชร์ในกลุ่ม LINE/FB โดนเปิดพร้อมกันหลายคน + บอตพรีวิว → เดิมทุกครั้งยิง Supabase และกรองเนื้อใหม่
// (Worker แพลนฟรีมี CPU แค่ 10 ms ต่อครั้ง) · แคชเฉพาะหน้าที่ "เจอข้อมูลจริง" — หน้าทางถอย (ยังไม่เผยแพร่/ไม่เจอ)
// ไม่แคช ไม่งั้นเพิ่งกดเผยแพร่แล้วแชร์ทันที เพื่อนจะเห็นหน้าเปล่าค้างไป 10 นาที
// ⚠ แก้หน้าตา/เนื้อในหน้าเมื่อไหร่ ให้ขยับ SHARE_CACHE_VER ไม่งั้นของเก่าค้างอีกสูงสุด 10 นาที
// ⚠ แก้/ยกเลิกเผยแพร่ตอน = ลิงก์ยังเห็นฉบับเดิมได้สูงสุด 10 นาที (ยอมรับได้)
const SHARE_CACHE_VER = '1';
const CACHE_FLAG = 'x-vela-cacheable';

function cacheKey(u) {
  // ลิงก์เก่าแบบ ?st=&ch= ใช้คีย์จากค่าพวกนั้น · พารามิเตอร์อื่น (fbclid ฯลฯ) ไม่แยกคีย์
  const q = u.pathname.startsWith('/s') && !/^\/s\/[^/]+\/[^/]+/.test(u.pathname)
    ? `?st=${encodeURIComponent(u.searchParams.get('st') || '')}&ch=${encodeURIComponent(u.searchParams.get('ch') || '')}` : '';
  return new Request(`${u.origin}/__vela_cache/${SHARE_CACHE_VER}${u.pathname}${q}`, { method: 'GET' });
}

export default {
  async fetch(request, env, ctx) {
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    if (!cache || request.method !== 'GET') return strip(await render(request, env));
    const key = cacheKey(new URL(request.url));
    try { const hit = await cache.match(key); if (hit) return hit; } catch (_e) {}
    const res = await render(request, env);
    if (res.status === 200 && res.headers.get(CACHE_FLAG) === '1') {
      const out = strip(res);
      const put = cache.put(key, out.clone()).catch(() => {});
      if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
      return out;
    }
    return strip(res);
  },
};

function strip(res) {
  if (!res.headers.has(CACHE_FLAG)) return res;
  const h = new Headers(res.headers); h.delete(CACHE_FLAG);
  return new Response(res.body, { status: res.status, headers: h });
}

async function render(request, env) {
  {
    const u = new URL(request.url);
    const app = (env.APP_URL || 'https://onevela.net/app').replace(/\/+$/, '');
    const fallbackImg = app + '/og-image.png';

    // /b/<bookId> — เล่มที่แชร์เป็นลิงก์ (การ์ดโชว์แค่ปกกับชื่อ)
    if (/^\/b\//.test(u.pathname)) {
      const bid = decodeURIComponent(u.pathname.replace(/^\/b\/?/, '').split('/')[0] || '');
      // in-app browser ของ LINE/FB แคชเอกสารเดิมไว้แน่นและรีเฟรชแรงไม่ได้ → แนบตัวกันแคชรายชั่วโมง
      // (แอปลบพารามิเตอร์ทิ้งทันทีที่อ่านค่าได้ จึงไม่ค้างบน URL)
      const cb = Math.floor(Date.now() / 36e5).toString(36);
      const bTarget = bid ? `${app}/?b=${encodeURIComponent(bid)}&v=${cb}` : app + '/';
      const bSelf = `${u.origin}/b/${encodeURIComponent(bid)}`;
      let b = null;
      if (bid && env.SUPABASE_URL && env.SUPABASE_ANON) b = await loadBook(env, bid);
      const bImg = b ? https(b.cover) : '';
      const body = page(b ? {
        title: clip(b.title, 90) || 'เล่มจากทริป',
        desc: [b.photos ? b.photos + ' รูป' : '', b.pages ? b.pages + ' หน้า' : ''].filter(Boolean).join(' · ') || 'เปิดดูใน Vela',
        image: bImg || fallbackImg, sized: !bImg,
        url: bSelf, target: bTarget, app, author: b.author || 'Vela',
      } : {
        title: 'Vela — วางแผนทริป & เล่าเรื่องเดินทาง',
        desc: 'วางแผนรายวัน จดงบ เที่ยว แล้วเปลี่ยนเป็นเรื่องเล่า',
        image: fallbackImg, sized: true,
        url: bid ? bSelf : 'https://onevela.net',
        target: bTarget, app, author: 'Vela',
      });
      return new Response(new TextEncoder().encode(body), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300, s-maxage=600', [CACHE_FLAG]: b ? '1' : '0' },
      });
    }

    // /s/<storyId>/<chapterId>   (รับ ?st=&ch= ด้วย เผื่อลิงก์เก่า)
    const seg = u.pathname.replace(/^\/s\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    const st = seg[0] || u.searchParams.get('st') || '';
    const ch = seg[1] || u.searchParams.get('ch') || '';

    const cbs = Math.floor(Date.now() / 36e5).toString(36);
    const target = st && ch
      ? `${app}/?st=${encodeURIComponent(st)}&ch=${encodeURIComponent(ch)}&v=${cbs}`
      : app + '/';
    const selfUrl = `${u.origin}/s/${encodeURIComponent(st)}/${encodeURIComponent(ch)}`;

    // หน้าอ่านเบาๆ — ใช้ได้เมื่อมีฟังก์ชัน share_chapter_page และเนื้อไม่ยาวเกิน
    if (st && ch && env.SUPABASE_URL && env.SUPABASE_ANON) {
      const p = await loadChapterPage(env, st, ch);
      if (p && typeof p.html === 'string' && p.html.trim()) {
        let html = '';
        try { html = await cleanHtml(p.html); } catch (_e) { html = ''; }
        if (html.replace(/<[^>]*>/g, '').trim() || /<img /.test(html)) {
          const img = https(p.cover) || https(p.photo);
          const title = clip(p.title, 120) || 'เรื่องเล่าจากทริป';
          const body = readPage({
            title,
            kick: clip(p.story_title, 80) !== title ? clip(p.story_title, 80) : '',
            desc: clip(html.slice(0, 6000), 180) || 'บันทึกไว้ระหว่างทาง',
            image: img || fallbackImg, sized: !img, cover: img,
            author: clip(p.author_name, 60) || 'นักเดินทาง',
            updated: p.updated_at || '',
            url: selfUrl, target, app, html,
          });
          return new Response(new TextEncoder().encode(body), {
            status: 200,
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': 'public, max-age=300, s-maxage=600',
              [CACHE_FLAG]: '1',
              'x-content-type-options': 'nosniff',
              // เนื้อผ่านตัวกรองแล้ว แต่กันอีกชั้น: ห้ามสคริปต์ทุกชนิด (หน้านี้ไม่มีสคริปต์จริงอยู่แล้ว)
              'content-security-policy': "default-src 'none'; img-src https: data:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
            },
          });
        }
      }
    }

    let d = null;
    if (st && ch && env.SUPABASE_URL && env.SUPABASE_ANON) d = await loadChapter(env, st, ch);

    let body;
    if (d) {
      const img = https(d.cover);
      body = page({
        title: clip(d.title, 90) || 'เรื่องเล่าจากทริป',
        desc: clip(d.excerpt, 180) || 'บันทึกไว้ระหว่างทาง — อ่านต่อใน Vela',
        image: img || fallbackImg, sized: !img,
        url: selfUrl, target, app,
        author: d.author || 'Vela',
      });
    } else {
      body = page({
        title: 'Vela — วางแผนทริป & เล่าเรื่องเดินทาง',
        desc: 'วางแผนรายวัน จดงบ เที่ยว แล้วเปลี่ยนเป็นเรื่องเล่า',
        image: fallbackImg, sized: true,
        url: st && ch ? selfUrl : 'https://onevela.net',
        target, app, author: 'Vela',
      });
    }

    return new Response(new TextEncoder().encode(body), {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=300, s-maxage=600',
        [CACHE_FLAG]: d ? '1' : '0',
      },
    });
  }
}
