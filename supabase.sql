-- URL Bookmarker accounts. Run once in Supabase Dashboard -> SQL Editor.
-- One row per user holding everything they sync (links, folders, to-dos, notes, greeting, clocks).
-- Row-level security: a signed-in user can only read and write their own row.

create table if not exists public.bookmarker_data (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.bookmarker_data enable row level security;

create policy "bookmarker: read own row" on public.bookmarker_data
  for select using (auth.uid() = user_id);
create policy "bookmarker: insert own row" on public.bookmarker_data
  for insert with check (auth.uid() = user_id);
create policy "bookmarker: update own row" on public.bookmarker_data
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "bookmarker: delete own row" on public.bookmarker_data
  for delete using (auth.uid() = user_id);
