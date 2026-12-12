// share — หน้า "ลิงก์สวย" สำหรับแชร์ตอนหนึ่งของเรื่องเล่า
//
// ทำไมต้องมีไฟล์นี้: Facebook / LINE / Messenger อ่านลิงก์ด้วยตัวไต่ (crawler)
// ที่ไม่รัน JavaScript — มันเห็นแค่ HTML ดิบที่เซิร์ฟเวอร์ส่งกลับ
// ตัวแอปเป็นหน้าเดียว (SPA) เลยได้ปกเดิมทุกลิงก์ ฟังก์ชันนี้จึงคืน HTML
// ที่มี og:title / og:description / og:image ของตอนนั้นจริง ๆ
// แล้วพาคนที่กดต่อเข้าแอป
//
// ใช้:  https://<project>.supabase.co/functions/v1/share?st=<storyId>&ch=<chapterId>
// deploy:  supabase functions deploy share --no-verify-jwt
//          (--no-verify-jwt สำคัญ — crawler ไม่มี token)

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const APP_URL = (Deno.env.get('APP_URL') ?? 'https://onevela.net/app').replace(/\/+$/, '');
const SITE = 'https://onevela.net';
const FALLBACK_IMG = APP_URL + '/og-image.png';

const E = (s: string) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const clip = (s: string, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
};

// เอา url รูปแรกที่ใช้ได้จริง (ต้องเป็น https ไม่งั้น crawler โหลดไม่ได้)
// คืน fallback:true เมื่อไม่เจอรูปของตอนนั้น — ใช้ตัดสินว่าจะประกาศขนาดรูปหรือไม่
function pickImage(ch: Record<string, unknown>): { url: string; fallback: boolean } {
  const cands: string[] = [];
  const push = (v: unknown) => { if (typeof v === 'string' && /^https:\/\//.test(v)) cands.push(v); };
  push(ch.cover);
  if (Array.isArray(ch.photos)) ch.photos.forEach(push);
  const html = typeof ch.html === 'string' ? ch.html : '';
  for (const m of html.matchAll(/<img[^>]+src="(https:\/\/[^"]+)"/g)) cands.push(m[1]);
  return cands[0] ? { url: cands[0], fallback: false } : { url: FALLBACK_IMG, fallback: true };
}

async function loadChapter(st: string, ch: string) {
  const q = `${SUPABASE_URL}/rest/v1/chapters?story_id=eq.${encodeURIComponent(st)}` +
    `&id=eq.${encodeURIComponent(ch)}&published=eq.true&select=data&limit=1`;
  const r = await fetch(q, { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } });
  if (!r.ok) return null;
  const rows = await r.json();
  return rows?.[0]?.data ?? null;
}

function page(o: {
  title: string; desc: string; image: string; url: string; target: string; author: string;
  imageSized?: boolean;   // true = รู้ขนาดจริง (og-image.png 1200×630) จึงประกาศได้
}) {
  // ประกาศขนาดเฉพาะรูปที่รู้ขนาดจริง — ถ้าบอกผิด Facebook จัดกรอบจากค่าที่บอก
  // รูปปกของผู้ใช้เป็นแนวตั้ง/4:3 จะถูกครอปหรือหล่นไปเป็นการ์ดเล็ก
  const dims = o.imageSized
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
<link rel="icon" href="${E(APP_URL)}/logo.png">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Anuphan:wght@400;500;600;700&family=Chonburi&display=swap" rel="stylesheet">
<script>
  /* คนจริงกดลิงก์ → พาเข้าแอปเลย  (crawler ไม่รัน script จึงอ่าน og ด้านบนได้ครบ) */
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

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const st = u.searchParams.get('st') || '';
  const ch = u.searchParams.get('ch') || '';
  // Worker บนโดเมนเราส่ง canonical มาให้ — ใช้เป็น og:url เพื่อให้โพสต์โชว์ onevela.net
  const canon = u.searchParams.get('canonical') || '';
  const selfUrl = canon
    ? canon + '?st=' + encodeURIComponent(st) + '&ch=' + encodeURIComponent(ch)
    : u.origin + u.pathname + '?st=' + encodeURIComponent(st) + '&ch=' + encodeURIComponent(ch);
  const target = st && ch
    ? `${APP_URL}/?st=${encodeURIComponent(st)}&ch=${encodeURIComponent(ch)}`
    : APP_URL + '/';

  let data: Record<string, unknown> | null = null;
  if (st && ch) { try { data = await loadChapter(st, ch); } catch (_e) { data = null; } }

  const img = data ? pickImage(data) : { url: FALLBACK_IMG, fallback: true };
  const body = data
    ? page({
        title: clip(String(data.title || 'เรื่องเล่าจากทริป'), 90),
        desc: clip(String(data.html || '').replace(/<[^>]*>/g, ' '), 180) ||
              'บันทึกไว้ระหว่างทาง — อ่านต่อใน Vela',
        image: img.url,
        imageSized: img.fallback,
        url: canon || selfUrl,
        target,
        author: String(data.authorName || data.author || 'Vela'),
      })
    : page({
        title: 'Vela — วางแผนทริป & เล่าเรื่องเดินทาง',
        desc: 'วางแผนรายวัน จดงบ เที่ยว แล้วเปลี่ยนเป็นเรื่องเล่า',
        image: FALLBACK_IMG,
        imageSized: true,
        url: SITE,
        target,
        author: 'Vela',
      });

  // ส่งเป็นไบต์ UTF-8 เอง — ถ้าปล่อยเป็น string บาง runtime ตีความเป็น latin-1
  // ทำให้ภาษาไทยเพี้ยนเป็น à¸... และเบราว์เซอร์โชว์เป็นซอร์สโค้ดแทนที่จะเรนเดอร์
  const bytes = new TextEncoder().encode(body);
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-length': String(bytes.byteLength),
      'x-content-type-options': 'nosniff',
      // ให้ crawler และ CDN เก็บไว้ได้สักพัก แต่ไม่นานจนแก้ปกแล้วไม่อัปเดต
      'cache-control': 'public, max-age=300, s-maxage=600',
    },
  });
});
