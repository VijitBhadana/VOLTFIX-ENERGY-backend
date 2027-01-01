-- Bookings go straight to professionals: they list their services, get a notification for every booking
-- of theirs in their city, accept it, start with the customer's code and mark it completed.

create table if not exists public.settings (
  key         text primary key,
  value       text not null,
  updated_at  timestamptz not null default now()
);
-- 'manual': the admin approves every application. 'auto': an application is listed at once.
insert into public.settings (key, value) values ('pro_approval', 'manual') on conflict (key) do nothing;

-- One application (= listing) per professional account. Older repeats stay in the list, without the link.
update public.electricians e set user_id = null
 where user_id is not null and exists
   (select 1 from public.electricians n where n.user_id = e.user_id and (n.created_at, n.id) > (e.created_at, e.id));
drop index if exists public.electricians_user_id_idx;
create unique index if not exists electricians_user_id_key on public.electricians (user_id);
alter table public.electricians add column if not exists services    text[] not null default '{}';
alter table public.electricians add column if not exists available   boolean not null default true; -- the professional's own switch
alter table public.electricians add column if not exists approved_at timestamptz;
alter table public.electricians add column if not exists rejected_at timestamptz; -- turned down by the admin: only the admin can list them again
alter table public.electricians add column if not exists updated_at  timestamptz not null default now();
alter table public.electricians add constraint electricians_status_check check (status in ('new', 'approved', 'rejected'));
create index if not exists electricians_city_listed_idx on public.electricians (city) where status = 'approved' and available;

alter table public.bookings add column if not exists address      text;
alter table public.bookings add column if not exists pro_id       uuid references public.users (id) on delete set null;
alter table public.bookings add column if not exists accepted_at  timestamptz;
alter table public.bookings add column if not exists arrived_at   timestamptz;
alter table public.bookings add column if not exists completed_at timestamptz;
alter table public.bookings add column if not exists cancelled_at timestamptz;
-- Services are paid online only. Until a payment gateway is connected nothing is charged: 'not_charged'.
alter table public.bookings add column if not exists payment      text not null default 'not_charged' check (payment in ('not_charged', 'paid', 'refunded'));
alter table public.bookings add constraint bookings_status_check check (status in ('new', 'accepted', 'arrived', 'completed', 'cancelled'));
create index if not exists bookings_open_idx on public.bookings (city, service) where status = 'new';
create index if not exists bookings_pro_id_idx on public.bookings (pro_id, service_date desc);
-- "Free" means no unfinished job that day. Enforced here, so two quick taps cannot take two jobs.
create unique index if not exists bookings_one_job_a_day on public.bookings (pro_id, service_date) where status in ('accepted', 'arrived');

-- Requests a professional said no to, or gave back: not offered to them again.
create table if not exists public.job_passes (
  booking_id  uuid not null references public.bookings (id) on delete cascade,
  user_id     uuid not null references public.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (booking_id, user_id)
);

create table if not exists public.reviews (
  booking_id  uuid primary key references public.bookings (id) on delete cascade, -- one per booking
  pro_id      uuid references public.users (id) on delete cascade,
  stars       smallint not null check (stars between 1 and 5),
  comment     text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists reviews_pro_id_idx on public.reviews (pro_id);

create table if not exists public.complaints (
  id           uuid primary key default gen_random_uuid(),
  booking_id   uuid not null references public.bookings (id) on delete cascade,
  pro_id       uuid references public.users (id) on delete set null,
  message      text not null,
  status       text not null default 'open' check (status in ('open', 'resolved')),
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz
);
create unique index if not exists complaints_one_open_idx on public.complaints (booking_id) where status = 'open';
create index if not exists complaints_created_at_idx on public.complaints (created_at desc);
create index if not exists complaints_pro_id_idx on public.complaints (pro_id);

create table if not exists public.notifications (
  id          bigint generated always as identity primary key,
  user_id     uuid references public.users (id) on delete cascade, -- null = for the admin
  kind        text not null,
  title       text not null,
  body        text not null default '',
  about       uuid references public.users (id) on delete set null, -- for the admin: whom to open
  created_at  timestamptz not null default now(),
  read_at     timestamptz
);
create index if not exists notifications_user_idx on public.notifications (user_id, id desc);
create index if not exists notifications_admin_idx on public.notifications (id desc) where user_id is null;

alter table public.settings      enable row level security;
alter table public.job_passes    enable row level security;
alter table public.reviews       enable row level security;
alter table public.complaints    enable row level security;
alter table public.notifications enable row level security;
