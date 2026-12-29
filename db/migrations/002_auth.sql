-- Accounts: sign up with email + password, email verification by one-time code, sessions,
-- password reset. Applied automatically on start like 001. Every statement is idempotent.
--
-- Nothing here is readable through Supabase's Data API: Row Level Security is enabled with no
-- policies, as on every other table. Passwords are stored only as scrypt hashes, session tokens and
-- one-time codes only as (keyed) hashes, so a copy of the database does not let anyone sign in.

-- Verified accounts only: an account is created when its email code is entered (pending_signups).
create table if not exists public.users (
  id                   uuid primary key default gen_random_uuid(),
  email                text not null unique check (email = lower(email)),
  name                 text not null,
  phone                text not null,                     -- +91XXXXXXXXXX
  role                 text not null default 'customer' check (role in ('customer', 'pro')),
  password_hash        text not null,                     -- scrypt$N$r$p$salt$hash
  email_verified_at    timestamptz not null default now(),
  password_changed_at  timestamptz not null default now(),
  last_login_at        timestamptz,
  created_at           timestamptz not null default now()
);

-- A sign-up waiting for its email code. It becomes a user only when the code is entered in the
-- same browser that signed up (it holds the random ticket). So nobody can claim an address they
-- cannot read, and nobody can plant a password on someone else's address before they sign up.
create table if not exists public.pending_signups (
  id             uuid primary key default gen_random_uuid(),
  email          text not null check (email = lower(email)),
  name           text not null,
  phone          text not null,
  role           text not null check (role in ('customer', 'pro')),
  password_hash  text not null,
  ticket_hash    bytea not null unique,
  code_hash      bytea not null,
  attempts       smallint not null default 0,
  code_sent_at   timestamptz not null default now(),
  expires_at     timestamptz not null,
  created_at     timestamptz not null default now()
);
create index if not exists pending_signups_email_idx on public.pending_signups (email);
create index if not exists pending_signups_expires_at_idx on public.pending_signups (expires_at);

-- One row per signed-in browser. The cookie holds a random token; only its hash is stored.
create table if not exists public.sessions (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.users (id) on delete cascade,
  token_hash    bytea not null unique,
  user_agent    text not null default '',
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  expires_at    timestamptz not null
);
create index if not exists sessions_user_id_idx on public.sessions (user_id);
create index if not exists sessions_expires_at_idx on public.sessions (expires_at);

-- Six-digit codes sent by email to an existing account (password reset).
create table if not exists public.auth_codes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.users (id) on delete cascade,
  purpose     text not null check (purpose in ('reset_password')),
  code_hash   bytea not null,
  attempts    smallint not null default 0,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists auth_codes_user_purpose_idx on public.auth_codes (user_id, purpose, created_at desc);
create index if not exists auth_codes_created_at_idx on public.auth_codes (created_at);

-- Counters for limits that must hold across restarts and backend instances, and that behave the
-- same for addresses without an account (so answers never tell whether an account exists):
-- failed sign-ins per email, codes sent per email. The key is a keyed hash, never the address.
create table if not exists public.auth_limits (
  key           text primary key,
  hits          integer not null default 0,
  window_start  timestamptz not null default now()
);
create index if not exists auth_limits_window_start_idx on public.auth_limits (window_start);

-- Bookings and professional applications made while signed in belong to the account.
alter table public.bookings     add column if not exists user_id uuid references public.users (id) on delete set null;
alter table public.electricians add column if not exists user_id uuid references public.users (id) on delete set null;
create index if not exists bookings_user_id_created_at_idx on public.bookings (user_id, created_at desc);

alter table public.users           enable row level security;
alter table public.pending_signups enable row level security;
alter table public.sessions        enable row level security;
alter table public.auth_codes      enable row level security;
alter table public.auth_limits     enable row level security;
