-- Professionals go into people's homes, so signing up as one needs an Aadhaar number, date of birth
-- and a photo of the card. Applied automatically on start like 001. Every statement is idempotent.
--
-- The details and the photo are stored only encrypted (AES-256-GCM, key ID_ENCRYPTION_KEY in the
-- backend's environment, never in the database), so a copy of the database does not reveal them.
-- aadhaar_hash is a keyed hash, only there to keep one Aadhaar number to one account.

-- They wait with the sign-up until the email code is entered, and are deleted with it if it never is.
alter table public.pending_signups add column if not exists aadhaar_hash     bytea;
alter table public.pending_signups add column if not exists identity_details bytea; -- encrypted JSON: { number, dob }
alter table public.pending_signups add column if not exists identity_photo   bytea; -- encrypted JPEG
alter table public.pending_signups add column if not exists consent_at       timestamptz;

create table if not exists public.pro_identities (
  user_id       uuid primary key references public.users (id) on delete cascade,
  aadhaar_hash  bytea not null constraint pro_identities_aadhaar_unique unique,
  details       bytea not null,
  photo         bytea not null,
  consent_at    timestamptz not null,
  created_at    timestamptz not null default now()
);

alter table public.pro_identities enable row level security;
