-- ══ ล็อกตาราง profiles (12 ธ.ค. 2569 · ข้อ 5 จากการตรวจโค้ด) ══
--
-- ปัญหาเดิม
--   profiles_write (ALL, auth.uid() = id) + สิทธิ์ UPDATE ทุกคอลัมน์
--   → ผู้ใช้แก้แถวตัวเองได้ทุกช่อง: premium · plan · premium_until · ai_credits · is_admin · stripe_customer
--   → ตั้งตัวเองเป็นพรีเมียม/เครดิตไม่จำกัด/แอดมิน (แล้วอ่าน payments + support_tickets ของทุกคนได้)
--   profiles_read (SELECT, true) → ใครถือ anon key อ่านโปรไฟล์ทุกคนได้ รวมอีเมลใน data และ stripe_customer
--
-- หลังรัน
--   ผู้ใช้เขียนได้แค่ id · data · updated_at (แอปเขียนแค่นี้: ensureUserDoc / saveProfile ใน wtn-backend.js)
--   ช่องเงิน/สิทธิ์ เขียนได้เฉพาะเซิร์ฟเวอร์ (service_role: ai-complete · Stripe webhook · delete-account)
--   อ่านได้เฉพาะแถวตัวเอง · แอดมินอ่านได้ทุกแถว (หน้าสถิติแอดมินนับผู้ใช้)
--
-- เช็กก่อนเขียน (12 ธ.ค. 69): ไม่มี trigger บน profiles · ไม่มีฟังก์ชันใน public ที่อ่าน profiles
-- รันซ้ำได้ ไม่เสียหาย · วิธีย้อนกลับอยู่ท้ายไฟล์

begin;

-- 1) สิทธิ์เขียนรายคอลัมน์
revoke insert, update, delete on public.profiles from anon, authenticated;
grant insert (id, data, updated_at) on public.profiles to authenticated;
grant update (id, data, updated_at) on public.profiles to authenticated;   -- id: upsert ส่งมาด้วย (RLS บังคับให้เป็นของตัวเองอยู่แล้ว)

-- 2) แอดมินเช็กผ่านฟังก์ชัน security definer — ถ้าเขียน select profiles ใน policy ของ profiles เองจะวนไม่จบ
create or replace function public.is_admin() returns boolean
  language sql stable security definer set search_path = public
as $$ select coalesce((select p.is_admin from public.profiles p where p.id = auth.uid()), false) $$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;   -- anon ได้ false เสมอ (ไม่มี uid) → อ่านได้ 0 แถว ไม่ใช่ error

-- 3) อ่านได้เฉพาะของตัวเอง (+ แอดมินอ่านทั้งหมด)
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select
  using (auth.uid() = id or public.is_admin());

commit;

-- ══ ตรวจหลังรัน (ควรได้ UPDATE แค่ data · id · updated_at) ══
-- select privilege_type, column_name from information_schema.column_privileges
--  where table_schema = 'public' and table_name = 'profiles' and grantee = 'authenticated'
--    and privilege_type in ('INSERT','UPDATE') order by 1, 2;

-- ══ ย้อนกลับ (ถ้าจำเป็น) ══
-- begin;
-- grant insert, update, delete on public.profiles to authenticated;
-- drop policy if exists profiles_read on public.profiles;
-- create policy profiles_read on public.profiles for select using (true);
-- commit;
