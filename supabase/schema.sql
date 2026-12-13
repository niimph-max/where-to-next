-- schema.sql — ภาพถ่ายโครงฐานข้อมูล public ของ Supabase (โปรเจกต์ onevela) ณ 12 ธ.ค. 2569
-- ⚠ ไฟล์อ้างอิงสำหรับอ่าน/กู้คืนเท่านั้น — สร้างจากผลคิวรี information_schema / pg_policies / pg_proc
--    (ข้อ 8 จากการตรวจโค้ด) · ไม่ได้มาจาก pg_dump: ไม่มี constraint/FK/index/คอลัมน์ grant
--    ⚠ อย่ารันทั้งไฟล์ทับฐานจริง · ถ้าแก้ในแดชบอร์ด ให้รันคิวรีเดิมแล้วสร้างไฟล์นี้ใหม่
-- ไฟล์ที่แก้สิทธิ์จริง: profiles-lockdown.sql · books-lockdown.sql · story-bodies.sql · web-push.sql · share-chapter.sql · books.sql

-- ════════ ตาราง ════════
create table public.backup_meta (
  user_id uuid not null,
  at bigint default 0 not null,
  ver_list jsonb
);
-- RLS: enabled
create table public.backup_versions (
  user_id uuid not null,
  at bigint not null,
  blob text not null,
  trips integer,
  moments integer
);
-- RLS: enabled
create table public.backups (
  user_id uuid not null,
  blob text not null,
  at bigint default 0 not null,
  updated_at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.books (
  id text not null,
  owner uuid not null,
  kind text default 'photo'::text not null,
  vis text default 'link'::text not null,
  title text default ''::text not null,
  cover text default ''::text not null,
  author text default ''::text not null,
  pages integer default 0 not null,
  photos integer default 0 not null,
  plan jsonb default '{}'::jsonb not null,
  views integer default 0 not null,
  updated_at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.chapters (
  story_id text not null,
  id text not null,
  owner uuid not null,
  data jsonb default '{}'::jsonb not null,
  published boolean default false not null,
  ord integer default 0 not null,
  likes integer default 0 not null,
  updated_at timestamp with time zone default now() not null,
  views integer default 0 not null
);
-- RLS: enabled
create table public.comments (
  id bigint not null,
  story_id text not null,
  chapter_id text not null,
  uid uuid,
  name text default ''::text not null,
  text text default ''::text not null,
  at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.likes (
  user_id uuid not null,
  key text not null,
  created_at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.moments (
  id text not null,
  owner uuid not null,
  data jsonb default '{}'::jsonb not null,
  published boolean default false not null,
  at bigint default 0 not null,
  likes integer default 0 not null,
  updated_at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.payments (
  id text not null,
  user_id uuid,
  plan text,
  amount numeric default 0 not null,
  currency text default 'thb'::text not null,
  status text default 'paid'::text not null,
  at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.profiles (
  id uuid not null,
  data jsonb default '{}'::jsonb not null,
  premium boolean default false not null,
  premium_until timestamp with time zone,
  is_admin boolean default false not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  plan text,
  stripe_customer text,
  ai_credits integer default 5 not null,
  credits_month text
);
-- RLS: enabled
create table public.push_subs (
  endpoint text not null,
  user_id uuid not null,
  p256dh text not null,
  auth text not null,
  on_ boolean default true not null,
  at_time text default '20:30'::text not null,
  tz text default 'Asia/Bangkok'::text not null,
  body text default ''::text not null,
  logged text default ''::text not null,
  trips_due jsonb default '[]'::jsonb not null,
  last_sent text default ''::text not null,
  sent_trips jsonb default '[]'::jsonb not null,
  updated_at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.stories (
  id text not null,
  owner uuid not null,
  data jsonb default '{}'::jsonb not null,
  updated_at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.story_bodies (
  user_id uuid default auth.uid() not null,
  hash text not null,
  body text not null,
  created_at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.support_tickets (
  id bigint not null,
  user_id uuid,
  email text,
  name text,
  kind text default 'other'::text not null,
  message text not null,
  diag jsonb,
  status text default 'open'::text not null,
  created_at timestamp with time zone default now() not null
);
-- RLS: enabled
create table public.trip_items (
  trip_id text not null,
  coll text not null,
  id text not null,
  owner uuid not null,
  data jsonb default '{}'::jsonb not null
);
-- RLS: enabled
create table public.trips (
  id text not null,
  owner uuid not null,
  data jsonb default '{}'::jsonb not null,
  updated_at timestamp with time zone default now() not null
);
-- RLS: enabled

-- ════════ ฟังก์ชัน ════════
CREATE OR REPLACE FUNCTION public.feed_books(p_max integer DEFAULT 40)
 RETURNS TABLE(id text, title text, cover text, author text, photos integer, pages integer, updated_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select b.id, b.title, b.cover, b.author, b.photos, b.pages, b.updated_at
  from books b
  where b.vis = 'public'
  order by b.updated_at desc
  limit p_max
$function$;

CREATE OR REPLACE FUNCTION public.feed_chapters(p_max integer DEFAULT 60)
 RETURNS TABLE(story_id text, id text, owner uuid, title text, cover text, excerpt text, has_cover boolean, likes integer, views integer, is_from_vela boolean, country text, continent text, story_title text, author_name text, updated_at timestamp with time zone)
 LANGUAGE sql
 STABLE
AS $function$
  select c.story_id, c.id, c.owner,
    coalesce(c.data->>'title', '') as title,
    coalesce(c.data->>'cover', '') as cover,
    left(regexp_replace(coalesce(c.data->>'html', ''), '<[^>]*>', ' ', 'g'), 160) as excerpt,
    (coalesce(c.data->>'cover', '') <> '') as has_cover,
    c.likes, c.views,
    coalesce((c.data->>'isFromVela')::boolean, false) as is_from_vela,
    coalesce(c.data->>'country', '') as country,
    coalesce(c.data->>'continent', '') as continent,
    coalesce(c.data->>'storyTitle', '') as story_title,
    coalesce(c.data->>'authorName', '') as author_name,
    c.updated_at
  from chapters c
  where c.published = true
  order by c.updated_at desc
  limit p_max
$function$;

CREATE OR REPLACE FUNCTION public.is_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$ select coalesce((select p.is_admin from public.profiles p where p.id = auth.uid()), false) $function$;

CREATE OR REPLACE FUNCTION public.record_book_view(p_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update books set views = views + 1 where id = p_id and vis in ('link', 'public');
end $function$;

CREATE OR REPLACE FUNCTION public.record_chapter_view(p_story text, p_chapter text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update chapters set views = views + 1 where story_id = p_story and id = p_chapter;
end $function$;

CREATE OR REPLACE FUNCTION public.share_book(p_id text)
 RETURNS TABLE(title text, cover text, author text, photos integer, pages integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select b.title, b.cover, b.author, b.photos, b.pages
  from books b
  where b.id = p_id and b.vis in ('link', 'public')
  limit 1
$function$;

CREATE OR REPLACE FUNCTION public.share_book_plan(p_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
           'title', b.title, 'cover', b.cover, 'author', b.author,
           'photos', b.photos, 'pages', b.pages, 'plan', b.plan)
  from books b
  where b.id = p_id and b.vis in ('link', 'public')
  limit 1
$function$;

CREATE OR REPLACE FUNCTION public.share_chapter(p_story text, p_chapter text)
 RETURNS TABLE(title text, cover text, excerpt text, author_name text, photo text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    coalesce(c.data->>'title', '')                                      as title,
    coalesce(c.data->>'cover', '')                                      as cover,
    left(regexp_replace(left(coalesce(c.data->>'html', ''), 4000),
                        '<[^>]*>', ' ', 'g'), 400)                      as excerpt,
    coalesce(c.data->>'authorName', '')                                 as author_name,
    coalesce(c.data->'photos'->>0, '')                                  as photo
  from chapters c
  where c.story_id = p_story and c.id = p_chapter and c.published = true
  limit 1
$function$;

CREATE OR REPLACE FUNCTION public.toggle_chapter_like(p_story text, p_chapter text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare k text := p_story || '/' || p_chapter; hit int;
begin
  if auth.uid() is null then return null; end if;
  delete from likes where user_id = auth.uid() and key = k;
  get diagnostics hit = row_count;
  if hit > 0 then
    update chapters set likes = greatest(0, likes - 1) where story_id = p_story and id = p_chapter;
    return false;
  end if;
  insert into likes(user_id, key) values (auth.uid(), k);
  update chapters set likes = likes + 1 where story_id = p_story and id = p_chapter;
  return true;
end $function$;

CREATE OR REPLACE FUNCTION public.toggle_moment_like(p_moment text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare k text := 'm_' || p_moment; hit int;
begin
  if auth.uid() is null then return null; end if;
  delete from likes where user_id = auth.uid() and key = k;
  get diagnostics hit = row_count;
  if hit > 0 then
    update moments set likes = greatest(0, likes - 1) where id = p_moment;
    return false;
  end if;
  insert into likes(user_id, key) values (auth.uid(), k);
  update moments set likes = likes + 1 where id = p_moment;
  return true;
end $function$;


-- ════════ นโยบาย RLS ════════
create policy backup_meta_own on public.backup_meta for all to public
  using ((auth.uid() = user_id))
  with check ((auth.uid() = user_id));
create policy backup_versions_own on public.backup_versions for all to public
  using ((auth.uid() = user_id))
  with check ((auth.uid() = user_id));
create policy backups_own on public.backups for all to public
  using ((auth.uid() = user_id))
  with check ((auth.uid() = user_id));
create policy books_read on public.books for select to public
  using (((vis = 'public'::text) OR (auth.uid() = owner)));
create policy books_write on public.books for all to public
  using ((auth.uid() = owner))
  with check ((auth.uid() = owner));
create policy chapters_read on public.chapters for select to public
  using ((published OR (auth.uid() = owner)));
create policy chapters_write on public.chapters for all to public
  using ((auth.uid() = owner))
  with check ((auth.uid() = owner));
create policy comments_del on public.comments for delete to public
  using ((auth.uid() = uid));
create policy comments_read on public.comments for select to public
  using (true);
create policy comments_write on public.comments for insert to public
  with check ((auth.uid() = uid));
create policy likes_own on public.likes for all to public
  using ((auth.uid() = user_id))
  with check ((auth.uid() = user_id));
create policy moments_read on public.moments for select to public
  using ((published OR (auth.uid() = owner)));
create policy moments_write on public.moments for all to public
  using ((auth.uid() = owner))
  with check ((auth.uid() = owner));
create policy payments_read on public.payments for select to public
  using (((auth.uid() = user_id) OR (EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND p.is_admin)))));
create policy profiles_read on public.profiles for select to public
  using (((auth.uid() = id) OR is_admin()));
create policy profiles_write on public.profiles for all to public
  using ((auth.uid() = id))
  with check ((auth.uid() = id));
create policy push_subs_own on public.push_subs for all to public
  using ((auth.uid() = user_id))
  with check ((auth.uid() = user_id));
create policy stories_read on public.stories for select to public
  using (((auth.uid() = owner) OR (EXISTS ( SELECT 1
   FROM chapters c
  WHERE ((c.story_id = stories.id) AND (c.published = true))))));
create policy stories_write on public.stories for all to public
  using ((auth.uid() = owner))
  with check ((auth.uid() = owner));
create policy story_bodies_delete on public.story_bodies for delete to public
  using ((auth.uid() = user_id));
create policy story_bodies_insert on public.story_bodies for insert to public
  with check ((auth.uid() = user_id));
create policy story_bodies_read on public.story_bodies for select to public
  using ((auth.uid() = user_id));
create policy support_insert on public.support_tickets for insert to public
  with check (((user_id IS NULL) OR (auth.uid() = user_id)));
create policy support_read on public.support_tickets for select to public
  using (((auth.uid() = user_id) OR (EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND p.is_admin)))));
create policy support_update on public.support_tickets for update to public
  using ((EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND p.is_admin))));
create policy trip_items_own on public.trip_items for all to public
  using ((auth.uid() = owner))
  with check ((auth.uid() = owner));
create policy trips_own on public.trips for all to public
  using ((auth.uid() = owner))
  with check ((auth.uid() = owner));

-- ════════ สิทธิ์ระดับตาราง (anon / authenticated) ════════
-- ⚠ Supabase ให้ทุกสิทธิ์เป็นค่าเริ่มต้น — สิ่งที่กันจริงคือ RLS ข้างบน
-- ⚠ profiles: สิทธิ์เขียนเป็นระดับคอลัมน์ (id, data, updated_at) ไม่โผล่ในตารางนี้ — ดู profiles-lockdown.sql
-- backup_meta      anon           delete, insert, references, select, trigger, truncate, update
-- backup_meta      authenticated  delete, insert, references, select, trigger, truncate, update
-- backup_versions  anon           delete, insert, references, select, trigger, truncate, update
-- backup_versions  authenticated  delete, insert, references, select, trigger, truncate, update
-- backups          anon           delete, insert, references, select, trigger, truncate, update
-- backups          authenticated  delete, insert, references, select, trigger, truncate, update
-- books            anon           delete, insert, references, select, trigger, truncate, update
-- books            authenticated  delete, insert, references, select, trigger, truncate, update
-- chapters         anon           delete, insert, references, select, trigger, truncate, update
-- chapters         authenticated  delete, insert, references, select, trigger, truncate, update
-- comments         anon           delete, insert, references, select, trigger, truncate, update
-- comments         authenticated  delete, insert, references, select, trigger, truncate, update
-- likes            anon           delete, insert, references, select, trigger, truncate, update
-- likes            authenticated  delete, insert, references, select, trigger, truncate, update
-- moments          anon           delete, insert, references, select, trigger, truncate, update
-- moments          authenticated  delete, insert, references, select, trigger, truncate, update
-- payments         anon           delete, insert, references, select, trigger, truncate, update
-- payments         authenticated  delete, insert, references, select, trigger, truncate, update
-- profiles         anon           references, select, trigger, truncate
-- profiles         authenticated  references, select, trigger, truncate
-- push_subs        anon           delete, insert, references, select, trigger, truncate, update
-- push_subs        authenticated  delete, insert, references, select, trigger, truncate, update
-- stories          anon           delete, insert, references, select, trigger, truncate, update
-- stories          authenticated  delete, insert, references, select, trigger, truncate, update
-- story_bodies     authenticated  delete, insert, select
-- support_tickets  anon           delete, insert, references, select, trigger, truncate, update
-- support_tickets  authenticated  delete, insert, references, select, trigger, truncate, update
-- trip_items       anon           delete, insert, references, select, trigger, truncate, update
-- trip_items       authenticated  delete, insert, references, select, trigger, truncate, update
-- trips            anon           delete, insert, references, select, trigger, truncate, update
-- trips            authenticated  delete, insert, references, select, trigger, truncate, update

-- (ไม่มี trigger ใน schema public)
