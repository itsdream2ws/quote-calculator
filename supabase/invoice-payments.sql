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

-- ---------------------------------------------------------------------------
-- The invoice app is separate from the quote site: its own logins (name@invoices.local), its own settings, its
-- own invoices. is_staff() only accepts @agents.local, so these logins can't open quotes, prices or suppliers,
-- and quote site agents can't open the invoice app's data. Admins do everything here. Staff can make, view,
-- correct and email invoices, but can't change settings or bank details, mark paid, cancel or delete.
-- All of it holds in the database, so it doesn't depend on which buttons a page shows.
-- Logins are listed here by hand; nobody can add themselves:
--   insert into public.invoice_users select id, 'admin' from auth.users where email = 'horeb@invoices.local';
create table public.invoice_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role    text not null default 'staff' check (role in ('admin', 'staff'))
);
alter table public.invoice_users enable row level security; -- and no policies: the browser can't read or write it
revoke all on public.invoice_users from anon, authenticated;
grant select on public.invoice_users to service_role;

-- 'admin', 'staff', or null for a login that isn't for the invoice app.
create or replace function public.invoice_role()
returns text
language sql stable security definer
set search_path = ''
as $$ select u.role from public.invoice_users u where u.user_id = auth.uid() $$;
revoke execute on function public.invoice_role() from anon, public;
grant execute on function public.invoice_role() to authenticated;

-- The invoice app's settings: one row shared by every login (business, logo, bank details, fee).
create table public.invoice_settings (
  id         smallint primary key default 1 check (id = 1),
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create trigger invoice_settings_touch before update on public.invoice_settings for each row execute function public.touch_updated_at();
alter table public.invoice_settings enable row level security;
create policy "invoice app read" on public.invoice_settings for select to authenticated using ((select public.invoice_role()) is not null);
create policy "admin insert" on public.invoice_settings for insert to authenticated with check ((select public.invoice_role()) = 'admin');
create policy "admin update" on public.invoice_settings for update to authenticated using ((select public.invoice_role()) = 'admin') with check ((select public.invoice_role()) = 'admin');
revoke all on public.invoice_settings from anon, authenticated;
grant select, insert, update on public.invoice_settings to authenticated;
grant select on public.invoice_settings to service_role;

alter policy "staff update" on public.payment_methods using ((select public.invoice_role()) = 'admin') with check ((select public.invoice_role()) = 'admin');

alter policy "staff read" on public.payment_methods using ((select public.invoice_role()) is not null);
alter policy "staff read" on public.invoice_payments using ((select public.invoice_role()) is not null);

-- `billing` marks invoices made in the invoice app. The quote site's own proforma invoices keep working as before.
alter table public.invoices add column billing boolean not null default false;
create or replace function public.guard_invoice()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  free boolean := auth.uid() is null or coalesce(public.invoice_role() = 'admin', false); -- no login at all: the SQL editor
  s jsonb;
begin
  -- A paid invoice can't be changed or deleted from the app. Only the admin login can undo the mark, and nothing else in the same step.
  -- A payment made online can't be undone at all.
  if auth.uid() is not null then
    if tg_op <> 'INSERT' and old.billing and exists (select 1 from public.invoice_payments p where p.invoice_id = old.id and p.status = 'paid' and not p.test_mode) then
      raise exception 'This invoice has been paid online, so it cannot be changed.';
    end if;
    if tg_op <> 'INSERT' and old.bank_paid_at is not null then
      if tg_op = 'DELETE' or new.bank_paid_at is not null or to_jsonb(new) - 'bank_paid_at' <> to_jsonb(old) - 'bank_paid_at' then
        raise exception 'This invoice is marked as paid, so it cannot be changed.';
      end if;
      if not free then raise exception 'Only the admin login can undo a paid mark.'; end if;
    end if;
    if tg_op = 'INSERT' and new.bank_paid_at is not null then raise exception 'Save the invoice before marking it as paid.'; end if;
    if tg_op = 'UPDATE' and new.bank_paid_at is not null then
      if new.voided_at is not null then raise exception 'This invoice was cancelled, so it cannot be marked as paid.'; end if;
      if new.total is distinct from old.total or new.data is distinct from old.data then raise exception 'Save the changes before marking the invoice as paid.'; end if;
      new.bank_paid_at := now(); -- the real time, whatever the device says
    end if;
  end if;
  if tg_op = 'DELETE' then
    if not free and old.billing then raise exception 'Only the admin login can delete this invoice.'; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    new.billing := new.data ? 'fee';
    if not free then
      if new.voided_at is not null then raise exception 'Only the admin login can do this.'; end if;
      if new.billing then -- the business and payment text always come from the admin's settings
        select data into s from public.invoice_settings where id = 1;
        new.data := new.data || jsonb_build_object('payment', coalesce(s ->> 'payment', ''), 'terms', coalesce(s ->> 'terms', ''),
          'company', jsonb_build_object('name', coalesce(s ->> 'companyName', ''),
            'details', concat_ws(E'\n', nullif(s ->> 'companyDetails', ''), 'GSTIN ' || nullif(s ->> 'gstin', ''))));
      end if;
    end if;
    return new;
  end if;
  new.billing := old.billing;
  if not free then
    if new.voided_at is distinct from old.voided_at then raise exception 'Only the admin login can cancel an invoice.'; end if;
    if old.billing then
      new.data := new.data || jsonb_build_object('payment', old.data -> 'payment', 'terms', old.data -> 'terms', 'company', old.data -> 'company');
    end if;
  end if;
  return new;
end
$$;
revoke execute on function public.guard_invoice() from anon, authenticated, public;
create trigger invoices_guard before insert or update or delete on public.invoices for each row execute function public.guard_invoice();
revoke truncate on public.invoices from authenticated;

-- Who marked an invoice as paid, who undid it, and when. Written only by the trigger below, and kept even if the invoice is deleted.
create table public.invoice_paid_log (
  id             bigint generated always as identity primary key,
  invoice_id     text not null,
  invoice_number text not null,
  client_name    text not null,
  total          numeric not null,
  action         text not null check (action in ('paid', 'undone')),
  by_user        uuid,
  by_name        text not null, -- the login's name
  at             timestamptz not null default now()
);
create index invoice_paid_log_invoice_idx on public.invoice_paid_log (invoice_id);
create or replace function public.log_paid_mark()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if old.bank_paid_at is distinct from new.bank_paid_at then
    insert into public.invoice_paid_log (invoice_id, invoice_number, client_name, total, action, by_user, by_name)
    values (new.id, new.invoice_number, new.client_name, new.total, case when new.bank_paid_at is null then 'undone' else 'paid' end, auth.uid(),
      coalesce((select split_part(u.email, '@', 1) from auth.users u where u.id = auth.uid()), 'Supabase'));
  end if;
  return null;
end
$$;
revoke execute on function public.log_paid_mark() from anon, authenticated, public;
create trigger invoices_paid_log after update on public.invoices for each row execute function public.log_paid_mark();
alter table public.invoice_paid_log enable row level security;
create policy "invoice app read" on public.invoice_paid_log for select to authenticated using ((select public.invoice_role()) is not null);
revoke all on public.invoice_paid_log from anon, authenticated, service_role;
grant select on public.invoice_paid_log to authenticated;

alter policy "staff full access" on public.invoices
  using (case when billing then (select public.invoice_role()) is not null else (select public.is_staff()) end)
  with check (case when billing then (select public.invoice_role()) is not null else (select public.is_staff()) end);

-- Emails sent by the app (supabase/functions/invoice-email). Written only by that function.
create table public.invoice_emails (
  id         uuid primary key,
  invoice_id text not null references public.invoices (id) on delete cascade,
  to_email   text not null,
  kind       text not null default 'invoice' check (kind in ('invoice', 'paid', 'reply')), -- the invoice, the news that it's paid, or an answer to the client
  subject    text not null,
  status     text not null default 'sending' check (status in ('sending', 'sent', 'failed', 'unknown')),
  error      text,
  sent_by    uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  replied_at timestamptz, -- the latest reply, found in the billing mailbox. Not proof of payment.
  reply_from text,
  reply_file boolean not null default false, -- a reply had a file or picture
  reply_spam boolean not null default false, -- the latest reply is in the Spam folder
  bounced_at timestamptz  -- the client's mail server refused it
);
create index invoice_emails_invoice_id_idx on public.invoice_emails (invoice_id);
create index invoice_emails_created_at_idx on public.invoice_emails (created_at);
create unique index invoice_emails_one_at_a_time on public.invoice_emails (invoice_id) where status = 'sending';
alter table public.invoice_emails enable row level security;
create policy "invoice app read" on public.invoice_emails for select to authenticated using ((select public.invoice_role()) is not null);
revoke all on public.invoice_emails from anon, authenticated;
grant select on public.invoice_emails to authenticated;
grant select, insert, update on public.invoice_emails to service_role;

-- When the billing mailbox was last looked at for replies. Only the function uses it.
create table public.invoice_mail_check (
  id         int primary key check (id = 1),
  next_at    timestamptz not null default now(),
  checked_at timestamptz,
  failed     boolean not null default false
);
insert into public.invoice_mail_check (id) values (1);
alter table public.invoice_mail_check enable row level security;
revoke all on public.invoice_mail_check from anon, authenticated;
grant select, update on public.invoice_mail_check to service_role;
