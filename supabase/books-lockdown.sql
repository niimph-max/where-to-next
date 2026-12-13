-- books-lockdown.sql  (ข้อ 6 จากการตรวจโค้ด 11 ธ.ค. 2569 · เขียน 12 ธ.ค. 2569)
--
-- ปัญหาเดิม
--   1. books_read เปิดให้อ่านทุกเล่มที่ vis = 'link' → ใครมี anon key (อยู่ในหน้าเว็บ)
--      สั่ง select * from books ได้รายชื่อเล่ม "แชร์ด้วยลิงก์" ของทุกคน พร้อมแปลนเล่มทั้งก้อน
--      ทั้งที่ 'link' ควรแปลว่า "เปิดได้เฉพาะคนที่มีลิงก์"
--   2. แอปเรียก RPC share_book_plan แต่ไม่เคยมีในฐานข้อมูล → ทุกครั้งที่เปิดลิงก์เล่ม
--      ยิงคำขอที่ล้มหนึ่งครั้ง แล้วไปอ่านตารางตรง (ซึ่งต้องพึ่งข้อ 1)
--   3. stories_read = true → อ่านชื่อ/ข้อมูลเรื่องเล่าของทุกคนได้ รวมเรื่องที่ยังไม่เผยแพร่
--
-- แก้
--   1. สร้าง share_book_plan(p_id) — เปิดเล่มได้ "ถ้ารู้ id" เท่านั้น (เหมือน share_book ที่มีอยู่)
--   2. books_read เหลือ: เล่ม public หรือเล่มของตัวเอง
--   3. stories_read เหลือ: เรื่องของตัวเอง หรือเรื่องที่มีตอนเผยแพร่แล้วอย่างน้อยหนึ่งตอน
--      (หน้าอ่านตอนที่แชร์ยังดึงชื่อเรื่องได้เหมือนเดิม)
--
-- ⚠ ต้องรันทั้งไฟล์ในครั้งเดียว (มี begin/commit) — ห้ามรันแค่ส่วนเปลี่ยน policy
--   โดยไม่สร้างฟังก์ชันก่อน ไม่งั้นลิงก์เล่มที่แชร์ไว้แล้วเปิดไม่ขึ้น

begin;

-- ══ 1. ฟังก์ชันเปิดเล่มจากลิงก์ ══
-- แอป (_fetchSharedBook) เรียก POST /rest/v1/rpc/share_book_plan { p_id }
-- แล้วคาดว่าได้อ็อบเจกต์เดียวที่มี plan → คืนเป็น jsonb (null ถ้าไม่เจอ)
create or replace function public.share_book_plan(p_id text)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select jsonb_build_object(
           'title', b.title, 'cover', b.cover, 'author', b.author,
           'photos', b.photos, 'pages', b.pages, 'plan', b.plan)
  from books b
  where b.id = p_id and b.vis in ('link', 'public')
  limit 1
$function$;

revoke all on function public.share_book_plan(text) from public;
grant execute on function public.share_book_plan(text) to anon, authenticated;

-- ══ 2. books: 'link' ไม่ถูกไล่รายชื่อได้อีก ══
drop policy if exists books_read on public.books;
create policy books_read on public.books
  for select
  using (vis = 'public' or auth.uid() = owner);

-- ══ 3. stories: เห็นเฉพาะของตัวเอง + เรื่องที่มีตอนเผยแพร่ ══
drop policy if exists stories_read on public.stories;
create policy stories_read on public.stories
  for select
  using (
    auth.uid() = owner
    or exists (select 1 from public.chapters c
               where c.story_id = stories.id and c.published = true)
  );

commit;

-- ══ ตรวจหลังรัน ══
-- select policyname, qual from pg_policies
--  where tablename in ('books','stories') and cmd = 'SELECT';
-- select public.share_book_plan('<id เล่มที่แชร์ไว้>') is not null;   -- ต้องได้ true

-- ══ ย้อนกลับ (ถ้าจำเป็น) ══
-- begin;
-- drop policy if exists books_read on public.books;
-- create policy books_read on public.books for select
--   using ((vis = any (array['link'::text, 'public'::text])) or (auth.uid() = owner));
-- drop policy if exists stories_read on public.stories;
-- create policy stories_read on public.stories for select using (true);
-- commit;
-- (ฟังก์ชัน share_book_plan ปล่อยไว้ได้ ไม่มีผลเสีย)
