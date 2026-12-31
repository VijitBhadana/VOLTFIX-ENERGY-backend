-- Admin panel: permanent bans, the admin's own sign-ins, and a log of what was done.
-- Applied automatically on start like 001. Every statement is idempotent.

-- A row here is a ban. It is kept apart from the account so that it outlives it: the same email
-- (however it is spelled), mobile or Aadhaar number cannot open a new account either.
create table if not exists public.bans (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid unique references public.users (id) on delete set null,
  email         text not null,             -- canonical form (canonicalEmail in common/fields.ts)
  phone         text not null,
  aadhaar_hash  bytea,
  reason        text not null default '',
  created_at    timestamptz not null default now()
);
create index if not exists bans_email_idx on public.bans (email);
create index if not exists bans_phone_idx on public.bans (phone);

-- The admin is not a row in users: email and password are in the backend's environment
-- (ADMIN_EMAIL, ADMIN_PASSWORD). `credential` is a keyed hash of both, so changing either there
-- ends every admin sign-in.
create table if not exists public.admin_sessions (
  id            uuid primary key default gen_random_uuid(),
  token_hash    bytea not null unique,
  credential    bytea not null,
  user_agent    text not null default '',
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  expires_at    timestamptz not null
);

-- Sign-ins (also failed ones), bans, and every look at someone's Aadhaar details.
create table if not exists public.admin_log (
  id          bigint generated always as identity primary key,
  action      text not null,
  user_id     uuid references public.users (id) on delete set null,
  detail      text not null default '',
  ip          text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists admin_log_created_at_idx on public.admin_log (created_at desc);

create index if not exists users_role_created_at_idx on public.users (role, created_at desc);
create index if not exists electricians_user_id_idx on public.electricians (user_id);

alter table public.bans           enable row level security;
alter table public.admin_sessions enable row level security;
alter table public.admin_log      enable row level security;
