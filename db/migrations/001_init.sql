-- VoltFix initial schema (PostgreSQL 15+ / Supabase).
-- Applied automatically when the backend starts (DB_AUTO_MIGRATE=true) or with `npm run db:migrate`.
-- You can also paste it into Supabase → SQL Editor; every statement is idempotent.
--
-- Row Level Security is ENABLED with no policies on every table: Supabase's public Data API
-- (anon / authenticated keys) can read or write nothing. Only the NestJS backend, which connects
-- as the table owner through DATABASE_URL, can use these tables.

-- Customer service requests ("Book a service").
create table if not exists public.bookings (
  id            uuid primary key default gen_random_uuid(),
  ref           text not null unique check (ref ~ '^VF-[A-Z0-9]{8}$'), -- shown to the customer
  status        text not null default 'new',
  name          text not null,
  phone         text not null,            -- normalised to +91XXXXXXXXXX
  email         text not null,            -- lower-cased
  city          text not null,
  service       text not null,
  service_date  date not null,            -- preferred date picked by the customer
  company       text,                     -- installer slug, null = no preference
  notes         text not null default '',
  created_at    timestamptz not null default now()
);
create index if not exists bookings_email_created_at_idx on public.bookings (email, created_at desc);
create index if not exists bookings_created_at_idx on public.bookings (created_at desc);

-- "Join as an electrician" applications.
create table if not exists public.electricians (
  id                uuid primary key default gen_random_uuid(),
  status            text not null default 'new',
  name              text not null,
  phone             text not null,
  email             text not null,
  city              text not null,
  skills            text not null,
  experience_years  smallint not null check (experience_years between 0 and 60),
  license           text not null default '',
  created_at        timestamptz not null default now()
);
create index if not exists electricians_created_at_idx on public.electricians (created_at desc);

-- Contact messages (POST /api/contact).
create table if not exists public.leads (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  phone       text not null,
  email       text,
  message     text not null,
  created_at  timestamptz not null default now()
);
create index if not exists leads_created_at_idx on public.leads (created_at desc);

-- Solar calculator runs. Deleted after 90 days by the retention job (privacy policy).
create table if not exists public.calculator_reports (
  id          uuid primary key default gen_random_uuid(),
  input       jsonb not null,
  result      jsonb not null,
  created_at  timestamptz not null default now()
);
create index if not exists calculator_reports_created_at_idx on public.calculator_reports (created_at);

-- First-party, anonymous analytics events (no IP, no PII). Deleted after 180 days by the retention job.
create table if not exists public.events (
  id          bigint generated always as identity primary key,
  name        text not null,
  path        text not null,
  sid         text not null,              -- random per-tab session id
  props       jsonb not null default '{}'::jsonb,
  device      text not null,
  created_at  timestamptz not null default now()
);
create index if not exists events_created_at_idx on public.events (created_at);
create index if not exists events_name_created_at_idx on public.events (name, created_at desc);

alter table public.bookings           enable row level security;
alter table public.electricians       enable row level security;
alter table public.leads              enable row level security;
alter table public.calculator_reports enable row level security;
alter table public.events             enable row level security;
