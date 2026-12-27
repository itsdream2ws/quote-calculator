-- Online payments for invoices (Razorpay). Run after schema.sql.
-- The browser can only READ payments. They are written by the `invoice-pay` edge function,
-- which asks Razorpay what really happened, so nobody can mark an invoice paid from a browser.

-- The private part of each invoice's payment page address, and when it was voided,
-- and when staff saw a bank transfer for it arrive.
alter table public.invoices
  add column pay_token uuid not null default gen_random_uuid() unique,
  add column voided_at timestamptz,
  add column bank_paid_at timestamptz;

-- Not in use yet: what Razorpay charges for each way of paying, and whether that is added to the client's total.
-- For now Razorpay adds its own fee at checkout, or it is built into the invoice prices. This is kept for Razorpay's Dynamic Convenience Fees.
create table public.payment_methods (
  id          text primary key,
  label       text not null,
  hint        text not null default '',
  fee_percent numeric(5,2) not null check (fee_percent >= 0 and fee_percent <= 20),
  gst_percent numeric(5,2) not null default 18 check (gst_percent >= 0 and gst_percent <= 50),
  pass_on     boolean not null default false,
  enabled     boolean not null default true,
  sort        smallint not null,
  -- India: merchants may not pass the charge on for UPI (Finance Ministry MDR FAQ, Q34, Sept 2026)
  -- or for debit cards (RBI/2017-18/105, para 6). Kept here so no screen can switch it on by mistake.
  constraint no_fee_on_upi_or_debit check (not (pass_on and id in ('upi', 'debit', 'intl_debit', 'emi_debit')))
);
-- EMI and Pay Later start switched off, because Razorpay may have to turn them on for the account first.
insert into public.payment_methods (id, label, hint, fee_percent, pass_on, enabled, sort) values
  ('upi',          'UPI',                         'GPay, PhonePe, Paytm and other UPI apps',        2,    false, true,  1),
  ('debit',        'Debit card (Indian)',         'Issued by a bank in India',                      2,    false, true,  2),
  ('intl_debit',   'Debit card (international)',  'Issued by a bank outside India',                 3,    false, true,  3),
  ('credit',       'Credit card (Indian)',        'Personal Visa, Mastercard, RuPay, Amex, Diners', 2,    true,  true,  4),
  ('corp_credit',  'Business credit card (Indian)', 'Company or corporate card',                    2.15, true,  true,  5),
  ('intl_credit',  'Credit card (international)', 'Issued by a bank outside India',                 3,    true,  true,  6),
  ('netbanking',   'Net banking',                 'Pay from your Indian bank account',              2,    true,  true,  7),
  ('wallet',       'Wallet',                      'Mobile wallets shown by Razorpay',               2,    true,  true,  8),
  ('emi_credit',   'Credit card EMI',             'Pay your bank monthly',                          2,    true,  false, 9),
  ('emi_debit',    'Debit card EMI',              'Pay your bank monthly',                          2,    false, false, 10),
  ('cardless_emi', 'Cardless EMI',                'Pay monthly without a card',                     2,    true,  false, 11),
  ('paylater',     'Pay Later',                   'Buy now, pay later',                             2,    true,  false, 12);

-- One row per Razorpay order. All money is in paise (1 rupee = 100 paise).
create table public.invoice_payments (
  id                 uuid primary key default gen_random_uuid(),
  invoice_id         text not null references public.invoices (id) on delete restrict,
  method             text references public.payment_methods (id),  -- empty: the client chooses on Razorpay's page
  base_paise         bigint not null check (base_paise > 0),
  fee_paise          bigint not null check (fee_paise >= 0),
  total_paise        bigint not null check (total_paise = base_paise + fee_paise),
  status             text not null default 'creating' check (status in ('creating', 'open', 'paid', 'cancelled', 'expired', 'failed')),
  test_mode          boolean not null,
  order_id           text unique,
  payment_id         text,
  paid_method        text,     -- what Razorpay says was used: upi, card, netbanking, wallet
  card_type          text,     -- credit, debit, prepaid
  card_network       text,
  international      boolean,
  paid_paise         bigint,   -- what the client really paid: the total, plus the fee if Razorpay charges it to them
  razorpay_fee_paise bigint,   -- the actual charge, GST included
  refund_due_paise   bigint not null default 0,  -- fee taken from someone who should not have paid one
  paid_at            timestamptz,
  created_at         timestamptz not null default now()
);
create index invoice_payments_invoice_idx on public.invoice_payments (invoice_id);

-- A paid invoice is a record: its total can't change and it can't be voided.
create or replace function public.lock_paid_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.total is distinct from old.total or new.voided_at is distinct from old.voided_at)
     and exists (select 1 from public.invoice_payments p where p.invoice_id = old.id and p.status = 'paid' and not p.test_mode) then
    raise exception 'This invoice has been paid, so its amount cannot be changed.';
  end if;
  -- Marked as paid by bank transfer: undo that first.
  if old.bank_paid_at is not null and new.bank_paid_at is not null
     and (new.total is distinct from old.total or new.voided_at is distinct from old.voided_at) then
    raise exception 'This invoice is marked as paid, so its amount cannot be changed.';
  end if;
  return new;
end
$$;
revoke execute on function public.lock_paid_invoice() from anon, authenticated, public;
create trigger invoices_lock_paid before update on public.invoices for each row execute function public.lock_paid_invoice();

alter table public.payment_methods enable row level security;
alter table public.invoice_payments enable row level security;
create policy "staff read" on public.payment_methods for select to authenticated using ((select public.is_staff()));
create policy "staff update" on public.payment_methods for update to authenticated using ((select public.is_staff())) with check ((select public.is_staff()));
create policy "staff read" on public.invoice_payments for select to authenticated using ((select public.is_staff()));

revoke all on public.payment_methods, public.invoice_payments from anon, authenticated;
grant select on public.payment_methods, public.invoice_payments to authenticated;
grant update (fee_percent, gst_percent, pass_on, enabled) on public.payment_methods to authenticated;
-- The edge function's own access.
grant select on public.invoices, public.agent_profiles, public.payment_methods to service_role;
grant select, insert, update on public.invoice_payments to service_role;
