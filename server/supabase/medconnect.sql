-- MedConnect prescription requests (run in the Supabase SQL Editor).
-- A patient sends the prescription their clinician wrote. No payment is taken
-- here. A pharmacist must quote the medicine before the patient can approve it.
-- The service role writes these rows. No shopper policies.

create table if not exists public.medconnect_requests (
  id uuid primary key default gen_random_uuid(),
  patient_name text not null,
  phone text not null,
  area text not null,
  address_line text not null,
  fulfilment text not null check (fulfilment in ('delivery', 'pickup')),
  prescriber_name text not null,
  prescription text not null,
  consent_at timestamptz not null,
  status text not null default 'received'
    check (status in (
      'received',
      'quoted',
      'approved',
      'dispensing',
      'dispatched',
      'delivered',
      'cancelled'
    )),
  created_at timestamptz not null default now()
);

alter table public.medconnect_requests enable row level security;

-- Certified clinicians and pharmacies. Admin onboarding creates them as
-- pending. Only certified rows can prescribe or receive an order.
-- Pharmacy coordinates are what the clinician's location is matched against.

create table if not exists public.medconnect_clinicians (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  phone text not null,
  licence_number text not null,
  status text not null default 'pending'
    check (status in ('pending', 'certified', 'revoked')),
  created_at timestamptz not null default now()
);

create table if not exists public.medconnect_pharmacies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  licence_number text not null,
  address_line text not null,
  latitude double precision not null,
  longitude double precision not null,
  status text not null default 'pending'
    check (status in ('pending', 'certified', 'revoked')),
  created_at timestamptz not null default now()
);

alter table public.medconnect_requests
  add column if not exists clinician_id uuid references public.medconnect_clinicians (id),
  add column if not exists pharmacy_id uuid references public.medconnect_pharmacies (id);

alter table public.medconnect_clinicians enable row level security;
alter table public.medconnect_pharmacies enable row level security;
