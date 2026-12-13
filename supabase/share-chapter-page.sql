-- share-chapter-page.sql  (12 ธ.ค. 2569 · ข้อ 14)
-- ฟังก์ชันให้ vela-share Worker ทำ "หน้าอ่านเบาๆ" ของลิงก์แชร์ตอน (/s/<story>/<chapter>)
--   POST /rest/v1/rpc/share_chapter_page  { p_story, p_chapter }
--
-- ทำไมไม่อ่านตาราง chapters ตรงๆ: เนื้อตอนโตได้หลาย MB (รูป data: ฝังในเนื้อ)
-- Worker แพลนฟรีมี CPU 10ms → ตัดรูป data: ทิ้ง และไม่ส่งเนื้อที่ยาวเกิน 120,000 ตัวอักษร
-- (ส่ง html = null + too_long = true → Worker ถอยไปใช้หน้าเดิมที่พาเข้าแอป)
--
-- อ่านได้เฉพาะตอนที่ published = true — ข้อมูลชุดเดียวกับที่ policy chapters_read
-- เปิดให้ทุกคนอ่านอยู่แล้ว ฟังก์ชันนี้ไม่ได้เปิดอะไรเพิ่ม
-- รันซ้ำได้ (create or replace)

create or replace function public.share_chapter_page(p_story text, p_chapter text)
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $function$
  with c as (
    select c.data, c.updated_at,
      regexp_replace(coalesce(c.data->>'html', ''),
                     'src\s*=\s*("data:[^"]*"|''data:[^'']*'')', 'src=""', 'gi') as body
    from chapters c
    where c.story_id = p_story and c.id = p_chapter and c.published = true
    limit 1
  )
  select jsonb_build_object(
    'title',       coalesce(data->>'title', ''),
    'story_title', coalesce(data->>'storyTitle', ''),
    'cover',       coalesce(data->>'cover', ''),
    'photo',       coalesce(data->'photos'->>0, ''),
    'author_name', coalesce(data->>'authorName', ''),
    'updated_at',  updated_at,
    'too_long',    length(body) > 120000,
    'html',        case when length(body) > 120000 then null else body end
  )
  from c
$function$;

revoke all on function public.share_chapter_page(text, text) from public;
grant execute on function public.share_chapter_page(text, text) to anon, authenticated;
