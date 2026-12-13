-- story-bodies.sql  (ข้อ 7 จากการตรวจโค้ด · 12 ธ.ค. 2569)
--
-- ปัญหา: ซิงก์ทั้งบัญชีเป็นก้อน JSON เดียว (ตาราง backups) เพดาน 4 MB
--   บัญชีเจ้าของ ~3.5 MB — 2.6 MB เป็นเนื้อตอนเรื่องเล่า (ส่วนใหญ่นำเข้าจากบล็อก ไม่เคยแก้)
--   ถูกส่งซ้ำทุกรอบ และเก็บซ้ำอีก 7 ชุดใน backup_versions
--
-- แก้: เนื้อตอนยาว (> 4,000 ตัวอักษร) แยกมาเก็บที่ตารางนี้ "ทีละแถว"
--   ชื่อแถว = ลายนิ้วมือของเนื้อ (hash) → แก้ตอน = แถวใหม่ ไม่เขียนทับแถวเดิม
--   ในก้อนซิงก์เหลือแค่ตัวชี้ hRef: 'sbh:<hash>'
--   ฝั่งแอป: wtn-backend.js (pushBackup ย่อ · pullBackup / getBackupVersion ขยายกลับ)
--
-- ⚠ แถวในตารางนี้ "ไม่เคยถูกแก้" — มีแต่เพิ่มกับลบ จึงไม่ให้สิทธิ์ update
-- ⚠ ยังไม่มีการลบแถวเก่าที่ไม่มีใครชี้แล้ว (ทำทีหลัง) — ต้องเก็บทุกแถวที่ backup_versions 7 ชุดยังชี้อยู่
--   ไม่งั้นปุ่ม "กู้คืนเวอร์ชัน" จะได้ตอนว่าง

begin;

create table if not exists public.story_bodies (
  user_id    uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  hash       text        not null,
  body       text        not null,
  created_at timestamptz not null default now(),
  constraint story_bodies_pkey primary key (user_id, hash)
);

alter table public.story_bodies enable row level security;

revoke all on public.story_bodies from anon, authenticated;
grant select, insert, delete on public.story_bodies to authenticated;

drop policy if exists story_bodies_read on public.story_bodies;
create policy story_bodies_read on public.story_bodies
  for select using (auth.uid() = user_id);

drop policy if exists story_bodies_insert on public.story_bodies;
create policy story_bodies_insert on public.story_bodies
  for insert with check (auth.uid() = user_id);

drop policy if exists story_bodies_delete on public.story_bodies;
create policy story_bodies_delete on public.story_bodies
  for delete using (auth.uid() = user_id);

commit;

-- ══ ตรวจหลังรัน ══
-- select policyname, cmd, qual, with_check from pg_policies where tablename = 'story_bodies';
-- select count(*), pg_size_pretty(sum(length(body))) from public.story_bodies;   -- หลังแอปซิงก์รอบแรก

-- ══ ย้อนกลับ ══
-- ⚠ ห้ามลบตารางถ้าแอปเริ่มย้ายเนื้อตอนมาแล้ว — ก้อนซิงก์จะเหลือแต่ตัวชี้ เนื้อตอนบนคลาวด์หาย
--   ถ้าต้องหยุด ให้ปิด cloudBodies ใน app/supabase-config.js ก่อน รอทุกเครื่องซิงก์ครบ แล้วค่อยคิดเรื่องลบ
