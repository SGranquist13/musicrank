-- MusicRank cloud sync schema. Paste into Supabase > SQL editor and run once. Safe to re-run.
-- One row per user per artist. `data` is that artist's ratings blob (same shape as the localStorage entry).

create table if not exists public.artist_state (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  artist_id  text        not null check (char_length(artist_id) between 1 and 40),
  data       jsonb       not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) <= 102400),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, artist_id)
);
create index if not exists artist_state_pull on public.artist_state (user_id, updated_at);

-- Row level security: a signed-in user can only ever see and change their own rows. Anonymous users get nothing.
alter table public.artist_state enable row level security;
alter table public.artist_state force row level security;
revoke all on public.artist_state from anon, public;
grant select, insert, update, delete on public.artist_state to authenticated;

drop policy if exists "own rows: select" on public.artist_state;
drop policy if exists "own rows: insert" on public.artist_state;
drop policy if exists "own rows: update" on public.artist_state;
drop policy if exists "own rows: delete" on public.artist_state;
create policy "own rows: select" on public.artist_state for select to authenticated using (user_id = (select auth.uid()));
create policy "own rows: insert" on public.artist_state for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own rows: update" on public.artist_state for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows: delete" on public.artist_state for delete to authenticated using (user_id = (select auth.uid()));

-- Abuse guard: stamps updated_at on the server (no clock skew) and caps what one account can store, so a
-- scripted account cannot fill the free 500 MB database. Real use is a few hundred KB.
create or replace function public.artist_state_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n int; bytes bigint;
begin
  new.updated_at := clock_timestamp();
  if tg_op = 'INSERT' then
    select count(*), coalesce(sum(pg_column_size(data)), 0) into n, bytes
      from public.artist_state where user_id = new.user_id;
    if n >= 2000 or bytes > 8 * 1024 * 1024 then
      raise exception 'storage limit reached for this account' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.artist_state_guard() from public, anon, authenticated;
drop trigger if exists artist_state_guard on public.artist_state;
create trigger artist_state_guard before insert or update on public.artist_state
  for each row execute function public.artist_state_guard();

-- "Delete my account": removes the signed-in user and (via cascade) all their rows.
create or replace function public.delete_my_account() returns void
language sql security definer set search_path = '' as $$
  delete from auth.users where id = (select auth.uid());
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;


-- =====================================================================================================
-- PUBLIC PROFILES (opt-in). Nothing is public until the owner presses Publish; Unpublish wipes it again.
-- Strangers can NOT read the table. They only get the three functions below, which return public rows only,
-- are capped, and are rate limited per IP. Run after the section above. Safe to re-run.
-- =====================================================================================================

create table if not exists public.profiles (
  user_id      uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  handle       text not null unique check (handle ~ '^[a-z0-9_]{3,20}$'
                 and handle not in ('admin','support','musicrank','root','api','www','about','help','me','people','settings','official','staff','mod','null','undefined')),
  display_name text not null default '' check (char_length(display_name) <= 40),
  bio          text not null default '' check (char_length(bio) <= 160),
  show_notes   boolean not null default false,
  is_public    boolean not null default false,
  album_count  int     not null default 0 check (album_count between 0 and 1500),
  published    jsonb   not null default '[]'::jsonb check (jsonb_typeof(published) = 'array' and jsonb_array_length(published) <= 1500 and pg_column_size(published) <= 786432),
  published_at timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists profiles_public_recent on public.profiles (published_at desc) where is_public;

alter table public.profiles enable row level security;
alter table public.profiles force row level security;
revoke all on public.profiles from anon, public;
grant select, insert, update, delete on public.profiles to authenticated;
drop policy if exists "own profile: select" on public.profiles;
drop policy if exists "own profile: insert" on public.profiles;
drop policy if exists "own profile: update" on public.profiles;
drop policy if exists "own profile: delete" on public.profiles;
create policy "own profile: select" on public.profiles for select to authenticated using (user_id = (select auth.uid()));
create policy "own profile: insert" on public.profiles for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own profile: update" on public.profiles for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own profile: delete" on public.profiles for delete to authenticated using (user_id = (select auth.uid()));

-- Rate limiting: one counter per (caller, bucket, minute). Nobody can read or write this table directly.
create table if not exists public.rate_hits (k text not null, win bigint not null, n int not null default 0, primary key (k, win));
alter table public.rate_hits enable row level security;
alter table public.rate_hits force row level security;
revoke all on public.rate_hits from anon, authenticated, public;

create or replace function public.rate_gate(p_bucket text, p_max int) returns void
language plpgsql security definer set search_path = '' as $$
declare ip text; who text; w bigint; c int;
begin
  ip := coalesce(split_part(coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ''), ',', 1), '?');
  who := md5(ip || coalesce((select auth.uid())::text, ''));
  w := floor(extract(epoch from clock_timestamp()) / 60);
  insert into public.rate_hits as r (k, win, n) values (p_bucket || ':' || who, w, 1)
    on conflict (k, win) do update set n = r.n + 1 returning r.n into c;
  if c > p_max then raise exception 'Too many requests. Wait a minute and try again.' using errcode = 'P0001'; end if;
  if random() < 0.02 then delete from public.rate_hits where win < w - 10; end if;
end $$;
revoke all on function public.rate_gate(text, int) from public, anon, authenticated;

-- Validate what an owner publishes, and slow down republishing. The client builds this exact shape.
create or replace function public.profiles_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare e jsonb;
begin
  new.handle := lower(new.handle);
  new.display_name := btrim(new.display_name); new.bio := btrim(new.bio);
  if tg_op = 'UPDATE' and old.published_at is not null and old.published_at > clock_timestamp() - interval '10 seconds'
     and (new.published is distinct from old.published or new.is_public is distinct from old.is_public) then
    raise exception 'Slow down: you can publish again in a few seconds.' using errcode = 'P0001';
  end if;
  for e in select * from jsonb_array_elements(new.published) loop
    if jsonb_typeof(e) <> 'object'
       or (e - 'a' - 'n' - 't' - 'i' - 'x') <> '{}'::jsonb
       or jsonb_typeof(e -> 'a') <> 'string' or char_length(e ->> 'a') not between 1 and 120
       or jsonb_typeof(e -> 'n') <> 'string' or char_length(e ->> 'n') not between 1 and 160
       or (e ->> 't') not in ('S','A','B','C','D','F')
       or (e ? 'i' and (jsonb_typeof(e -> 'i') <> 'string' or (e ->> 'i') !~ '^[A-Za-z0-9_/.-]{0,255}$'))
       or (e ? 'x' and (jsonb_typeof(e -> 'x') <> 'string' or char_length(e ->> 'x') > 600)) then
      raise exception 'Invalid profile data.' using errcode = 'P0001';
    end if;
  end loop;
  if not new.is_public then new.published := '[]'::jsonb; end if;
  new.album_count := jsonb_array_length(new.published);
  if new.is_public and (tg_op = 'INSERT' or new.published is distinct from old.published or not old.is_public) then new.published_at := clock_timestamp(); end if;
  return new;
end $$;
revoke all on function public.profiles_guard() from public, anon, authenticated;
drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before insert or update on public.profiles for each row execute function public.profiles_guard();

-- Read side for everyone (signed in or not). Public rows only; notes are stripped unless the owner allowed them.
create or replace function public.public_profile(p_handle text)
returns table (handle text, display_name text, bio text, album_count int, published jsonb, show_notes boolean, published_at timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  perform public.rate_gate('pp', 60);
  return query select p.handle, p.display_name, p.bio, p.album_count,
      case when p.show_notes then p.published else coalesce((select jsonb_agg(e - 'x') from jsonb_array_elements(p.published) e), '[]'::jsonb) end,
      p.show_notes, p.published_at
    from public.profiles p where p.is_public and p.handle = lower(btrim(p_handle)) limit 1;
end $$;

create or replace function public.search_profiles(p_q text)
returns table (handle text, display_name text, bio text, album_count int, published_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare q text := regexp_replace(lower(btrim(coalesce(p_q, ''))), '([\\%_])', '\\\1', 'g');
begin
  perform public.rate_gate('sp', 30);
  if char_length(btrim(coalesce(p_q, ''))) < 2 or char_length(p_q) > 40 then return; end if;
  return query select p.handle, p.display_name, p.bio, p.album_count, p.published_at
    from public.profiles p where p.is_public and (p.handle like q || '%' or lower(p.display_name) like '%' || q || '%')
    order by (p.handle = lower(btrim(p_q))) desc, p.published_at desc limit 20;
end $$;

create or replace function public.discover_profiles(p_offset int default 0)
returns table (handle text, display_name text, bio text, album_count int, published_at timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  perform public.rate_gate('dp', 30);
  return query select p.handle, p.display_name, p.bio, p.album_count, p.published_at
    from public.profiles p where p.is_public and p.album_count >= 5
    order by p.published_at desc offset least(greatest(coalesce(p_offset, 0), 0), 480) limit 24;
end $$;

revoke all on function public.public_profile(text), public.search_profiles(text), public.discover_profiles(int) from public;
grant execute on function public.public_profile(text), public.search_profiles(text), public.discover_profiles(int) to anon, authenticated;

-- Reports: anyone can flag a profile; only you (Supabase dashboard > Table editor) can read them.
create table if not exists public.reports (id bigint generated always as identity primary key, handle text not null, reason text not null check (char_length(reason) <= 200), created_at timestamptz not null default now());
alter table public.reports enable row level security;
alter table public.reports force row level security;
revoke all on public.reports from anon, authenticated, public;
create or replace function public.report_profile(p_handle text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.rate_gate('rp', 5);
  insert into public.reports (handle, reason) values (left(lower(btrim(coalesce(p_handle, ''))), 20), left(coalesce(p_reason, ''), 200));
end $$;
revoke all on function public.report_profile(text, text) from public;
grant execute on function public.report_profile(text, text) to anon, authenticated;
