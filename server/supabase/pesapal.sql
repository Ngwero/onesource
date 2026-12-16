-- Pesapal payments (run in the Supabase SQL Editor).
-- Cash-on-delivery orders stay on public.orders and do not need a row here.
-- The service role writes these rows. No shopper policies: the API never
-- exposes the raw Pesapal payload to the browser.

create table if not exists public.order_payments (
  order_id uuid primary key references public.orders (id) on delete cascade,
  provider text not null default 'pesapal',
  status text not null default 'pending'
    check (status in ('pending', 'completed', 'failed', 'invalid', 'reversed')),
  merchant_reference text not null,
  tracking_id text,
  confirmation_code text,
  amount numeric,
  currency text not null default 'UGX',
  stock_released boolean not null default false,
  confirmed_at timestamptz,
  raw_status jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists order_payments_merchant_reference_idx
  on public.order_payments (merchant_reference);

create index if not exists order_payments_tracking_id_idx
  on public.order_payments (tracking_id);

alter table public.order_payments enable row level security;
