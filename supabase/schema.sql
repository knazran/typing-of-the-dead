-- Segfault Alley: Supabase schema.
-- Idempotent: safe to paste into the SQL Editor and re-run.
-- Realtime presence + broadcast (versus rooms, online count) need no tables.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.arcade_scores (
  id          uuid primary key default gen_random_uuid(),
  initials    text not null check (initials ~ '^[A-Z0-9]{3}$'),
  score       integer not null check (score >= 0 and score <= 10000000),
  wpm         integer not null check (wpm >= 0 and wpm <= 400),
  max_streak  integer not null check (max_streak >= 0 and max_streak <= 100000),
  mode        text not null check (mode in ('solo', 'versus')),
  created_at  timestamptz not null default now()
);

create index if not exists arcade_scores_score_desc_idx
  on public.arcade_scores (score desc);

create table if not exists public.custom_phrases (
  id              uuid primary key default gen_random_uuid(),
  phrase          text not null unique
                    check (phrase = btrim(phrase))
                    check (phrase ~ '^[A-Z0-9 .,!?''-]{4,28}$'),
  tier            text not null check (tier in ('normal', 'sprinter', 'brute')),
  author_initials text not null check (author_initials ~ '^[A-Z0-9]{3}$'),
  created_at      timestamptz not null default now()
);

create index if not exists custom_phrases_created_at_desc_idx
  on public.custom_phrases (created_at desc);

-- ---------------------------------------------------------------------------
-- RLS: anonymous players may read and insert. No update / delete policies,
-- so those are denied. CHECK constraints above keep the data clean.
-- ---------------------------------------------------------------------------

alter table public.arcade_scores  enable row level security;
alter table public.custom_phrases enable row level security;

grant select, insert on public.arcade_scores  to anon, authenticated;
grant select, insert on public.custom_phrases to anon, authenticated;

drop policy if exists "arcade_scores_select_anon" on public.arcade_scores;
create policy "arcade_scores_select_anon"
  on public.arcade_scores for select
  to anon, authenticated
  using (true);

drop policy if exists "arcade_scores_insert_anon" on public.arcade_scores;
create policy "arcade_scores_insert_anon"
  on public.arcade_scores for insert
  to anon, authenticated
  with check (true);

drop policy if exists "custom_phrases_select_anon" on public.custom_phrases;
create policy "custom_phrases_select_anon"
  on public.custom_phrases for select
  to anon, authenticated
  using (true);

drop policy if exists "custom_phrases_insert_anon" on public.custom_phrases;
create policy "custom_phrases_insert_anon"
  on public.custom_phrases for insert
  to anon, authenticated
  with check (true);

-- ---------------------------------------------------------------------------
-- Seed data (fixed ids / unique phrases so re-running never duplicates)
-- ---------------------------------------------------------------------------

insert into public.arcade_scores (id, initials, score, wpm, max_streak, mode) values
  ('00000000-0000-4000-8000-000000000001', 'SUP', 48200, 112, 64, 'solo'),
  ('00000000-0000-4000-8000-000000000002', 'DEV', 35750,  96, 41, 'versus'),
  ('00000000-0000-4000-8000-000000000003', 'ZMB', 27300,  88, 33, 'solo'),
  ('00000000-0000-4000-8000-000000000004', 'RLS', 18900,  74, 22, 'solo'),
  ('00000000-0000-4000-8000-000000000005', 'NUL', 9050,   61, 12, 'versus')
on conflict (id) do nothing;

-- tier is a length label only: <= 9 sprinter, <= 15 normal, > 15 brute. The game engine ignores it.
insert into public.custom_phrases (phrase, tier, author_initials) values
  ('BRAINS.EXE',               'normal',   'ZMB'),
  ('SUDO RUN',                 'sprinter', 'DEV'),
  ('404 BRAIN',                'sprinter', 'NUL'),
  ('GIT PUSH --FORCE',         'brute',    'DEV'),
  ('HAVE YOU TRIED RLS?',      'brute',    'SUP'),
  ('IT WORKED IN STAGING',     'brute',    'RLS')
on conflict (phrase) do nothing;
