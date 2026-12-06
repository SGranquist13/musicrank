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
