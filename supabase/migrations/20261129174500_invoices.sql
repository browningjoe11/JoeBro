-- =====================================================================
-- Invoices (roadmap chunk I1)
--
--   invoices          one bill for a ticket in Invoicing (approved in the
--                     R1 review queue). Numbered 1001, 1002... by a
--                     sequence. The lines are copied in when it is made:
--                     the estimate the customer signed (else the newest
--                     saved version, else the draft) plus the onsite work
--                     the customer approved (M2), as JSON in the shape of
--                     InvoiceLines in src/core/invoice/types.ts. The total
--                     is worked out in the app by calculateEstimate and is
--                     only stored here; the lines and total never change
--                     afterwards. A wrong invoice is voided, not edited.
--   invoice_payments  payments recorded by hand (check, cash, card...).
--                     The balance is the total minus these.
--
--   company_settings.invoice_terms     printed at the bottom of invoices
--   company_settings.invoice_due_days  days from the invoice date to the
--                                      due date (editable per invoice)
--
-- invoice_basis(ticket) tells the app which estimate to invoice from, so
-- reviewers (who can't read signing links) still bill the signed version.
--
-- Every new invoice, void and payment is logged on the ticket timeline as
-- an `invoice` event.
--
-- Who can do what:
--   admin, reviewer                 make invoices, change the due date and
--                                   notes, void, record and remove payments
--   admin, reviewer, sales, ops     read invoices and payments
--   Technicians don't see prices.
-- =====================================================================

-- ---------- Settings --------------------------------------------------

alter table public.company_settings
  add column invoice_terms text not null default
    'Payment is due by the date shown above.' || E'\n' ||
    'We accept checks made out to Joebros Contracting Services, cash and bank transfer.' || E'\n' ||
    'Please write the invoice number on your check. Thank you for your business.',
  add column invoice_due_days integer not null default 14,
  add constraint company_settings_invoice_terms_length check (length(invoice_terms) <= 5000),
  add constraint company_settings_invoice_due_days check (invoice_due_days between 0 and 120);

comment on column public.company_settings.invoice_terms is 'Terms printed on every invoice. One paragraph per line.';
comment on column public.company_settings.invoice_due_days is 'Days from the invoice date to the due date. 0 = due on receipt.';

-- ---------- Tables ----------------------------------------------------

create sequence public.invoice_number_seq start 1001;

create table public.invoices (
  id                uuid primary key default gen_random_uuid(),
  number            integer not null unique default nextval('public.invoice_number_seq'),
  ticket_id         uuid not null references public.tickets (id) on delete cascade,
  -- Which estimate it was billed from (null if that estimate was deleted later).
  estimate_id       uuid references public.estimates (id) on delete set null,
  -- Version number of that estimate; null when billed from the draft.
  estimate_version  integer,
  title             text not null,
  -- {estimate: EstimateInput, onsite: EstimateInput}
  lines             jsonb not null,
  -- Approved onsite upsells copied into lines.onsite.
  upsell_ids        uuid[] not null default '{}',
  -- Shown to the customer (the scope of work, a thank-you...).
  notes             text not null default '',
  issued_on         date not null default current_date,
  due_on            date not null,
  total             numeric(12, 2) not null,
  status            text not null default 'open',
  void_reason       text not null default '',
  created_by        uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint invoices_title_present check (length(btrim(title)) between 1 and 200),
  constraint invoices_lines_shape check (jsonb_typeof(lines) = 'object' and jsonb_typeof(lines -> 'estimate') = 'object' and jsonb_typeof(lines -> 'onsite') = 'object'),
  constraint invoices_notes_short check (length(notes) <= 5000),
  constraint invoices_total_range check (total >= 0 and total <= 10000000),
  constraint invoices_due_after_issue check (due_on >= issued_on),
  constraint invoices_status check (status in ('open', 'void')),
  constraint invoices_void_reason check (status = 'open' or length(btrim(void_reason)) between 1 and 500)
);
comment on table public.invoices is 'Invoices for tickets. Lines and total are frozen when made; a wrong one is voided.';
create index invoices_ticket_idx on public.invoices (ticket_id, created_at desc);

create table public.invoice_payments (
  id           uuid primary key default gen_random_uuid(),
  invoice_id   uuid not null references public.invoices (id) on delete cascade,
  amount       numeric(12, 2) not null,
  paid_on      date not null default current_date,
  method       text not null default 'check',
  reference    text not null default '',
  note         text not null default '',
  recorded_by  uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now(),
  constraint invoice_payments_amount_positive check (amount > 0 and amount <= 10000000),
  constraint invoice_payments_method check (method in ('check', 'cash', 'card', 'bank_transfer', 'other')),
  constraint invoice_payments_reference_short check (length(reference) <= 120),
  constraint invoice_payments_note_short check (length(note) <= 500)
);
comment on table public.invoice_payments is 'Payments recorded by hand against an invoice.';
create index invoice_payments_invoice_idx on public.invoice_payments (invoice_id, paid_on);

-- ---------- Timeline --------------------------------------------------
do $$
declare
  def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
  where conname = 'ticket_events_kind' and conrelid = 'public.ticket_events'::regclass;
  if def is not null and position('''invoice''' in def) = 0 then
    execute 'alter table public.ticket_events drop constraint ticket_events_kind';
    execute 'alter table public.ticket_events add constraint ticket_events_kind ' || replace(def, 'ARRAY[', 'ARRAY[''invoice''::text, ');
  end if;
end;
$$;

create or replace function public.event_actor(p uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.profiles where id = p;
$$;

-- ---------- Rules -----------------------------------------------------

create or replace function public.invoices_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  st public.ticket_stage;
begin
  select stage into st from public.tickets where id = new.ticket_id;
  if st is distinct from 'invoicing' then
    raise exception 'Only a ticket in Invoicing can be invoiced.' using errcode = 'check_violation';
  end if;
  new.status := 'open';
  new.void_reason := '';
  return new;
end;
$$;
create trigger invoices_before_insert before insert on public.invoices
  for each row execute function public.invoices_before_insert();

-- Only the due date, notes and voiding can change; a void invoice stays void.
create or replace function public.invoices_before_update() returns trigger
language plpgsql as $$
begin
  if new.number <> old.number or new.ticket_id <> old.ticket_id or new.lines <> old.lines or new.total <> old.total
     or new.estimate_id is distinct from old.estimate_id or new.estimate_version is distinct from old.estimate_version
     or new.upsell_ids <> old.upsell_ids or new.issued_on <> old.issued_on or new.title <> old.title
     or new.created_by is distinct from old.created_by or new.created_at <> old.created_at then
    raise exception 'An invoice''s lines and total can''t change. Void it and make a new one.' using errcode = 'check_violation';
  end if;
  if old.status = 'void' then
    raise exception 'This invoice is void and can''t change.' using errcode = 'check_violation';
  end if;
  if new.status = 'void' and exists (select 1 from public.invoice_payments where invoice_id = old.id) then
    raise exception 'Remove the payments on this invoice before voiding it.' using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger invoices_before_update before update on public.invoices
  for each row execute function public.invoices_before_update();

create or replace function public.invoices_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.ticket_events (ticket_id, actor_id, kind, data)
    values (new.ticket_id, public.event_actor(new.created_by), 'invoice', jsonb_build_object(
      'action', 'created', 'invoice', new.id, 'number', new.number, 'total', new.total, 'due_on', new.due_on));
  elsif new.status = 'void' and old.status <> 'void' then
    insert into public.ticket_events (ticket_id, actor_id, kind, data)
    values (new.ticket_id, public.event_actor(auth.uid()), 'invoice', jsonb_build_object(
      'action', 'voided', 'invoice', new.id, 'number', new.number, 'total', new.total, 'reason', new.void_reason));
  elsif new.due_on <> old.due_on then
    insert into public.ticket_events (ticket_id, actor_id, kind, data)
    values (new.ticket_id, public.event_actor(auth.uid()), 'invoice', jsonb_build_object(
      'action', 'due_changed', 'invoice', new.id, 'number', new.number, 'from', old.due_on, 'to', new.due_on));
  end if;
  return new;
end;
$$;
create trigger invoices_log_event after insert or update on public.invoices
  for each row execute function public.invoices_log_event();

-- A payment needs an open invoice and can't take the balance below zero.
create or replace function public.invoice_payments_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  inv public.invoices;
  paid numeric;
begin
  select * into inv from public.invoices where id = new.invoice_id for update;
  if inv.status <> 'open' then
    raise exception 'This invoice is void, so it can''t take payments.' using errcode = 'check_violation';
  end if;
  select coalesce(sum(amount), 0) into paid from public.invoice_payments where invoice_id = new.invoice_id;
  if paid + new.amount > inv.total then
    raise exception 'That is more than the balance of $%.', to_char(inv.total - paid, 'FM999,999,990.00') using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger invoice_payments_before_insert before insert on public.invoice_payments
  for each row execute function public.invoice_payments_before_insert();

create or replace function public.invoice_payments_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p public.invoice_payments := case when tg_op = 'DELETE' then old else new end;
  inv public.invoices;
  paid numeric;
begin
  select * into inv from public.invoices where id = p.invoice_id;
  if inv.id is null then
    return null; -- the invoice itself is being deleted with its ticket
  end if;
  select coalesce(sum(amount), 0) into paid from public.invoice_payments where invoice_id = p.invoice_id;
  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (inv.ticket_id, public.event_actor(case when tg_op = 'DELETE' then auth.uid() else p.recorded_by end), 'invoice', jsonb_build_object(
    'action', case when tg_op = 'DELETE' then 'payment_removed' else 'payment' end,
    'invoice', inv.id, 'number', inv.number, 'amount', p.amount, 'method', p.method,
    'paid_on', p.paid_on, 'balance', inv.total - paid));
  return null;
end;
$$;
create trigger invoice_payments_log_event after insert or delete on public.invoice_payments
  for each row execute function public.invoice_payments_log_event();

-- ---------- Which estimate to bill ------------------------------------

-- The estimate the customer signed, else the newest saved version, else the
-- newest draft (the same choice job_scope makes for the tech's checklist).
-- Returns {estimate_id, version, title, notes, lines}, or null with no estimate.
create or replace function public.invoice_basis(p_ticket uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  est uuid;
  ver integer;
  v_lines jsonb;
  v_notes text;
  v_title text;
begin
  if not public.has_role('admin', 'reviewer', 'sales', 'operations') or not public.can_see_ticket_id(p_ticket) then
    raise exception 'You can''t open this job.' using errcode = 'insufficient_privilege';
  end if;
  select r.estimate_id, r.version into est, ver from public.signing_requests r
  where r.ticket_id = p_ticket and r.status = 'signed'
  order by r.signed_at desc limit 1;
  if est is not null then
    select v.lines, v.notes, v.title into v_lines, v_notes, v_title
    from public.estimate_versions v where v.estimate_id = est and v.version = ver;
  end if;
  if v_lines is null then
    select v.estimate_id, v.lines, v.notes, v.title, v.version into est, v_lines, v_notes, v_title, ver
    from public.estimate_versions v join public.estimates e on e.id = v.estimate_id
    where e.ticket_id = p_ticket order by v.created_at desc, v.version desc limit 1;
  end if;
  if v_lines is null then
    ver := null;
    select e.id, e.lines, e.notes, e.title into est, v_lines, v_notes, v_title
    from public.estimates e where e.ticket_id = p_ticket order by e.updated_at desc limit 1;
  end if;
  if v_lines is null then
    return null;
  end if;
  return jsonb_build_object('estimate_id', est, 'version', ver, 'title', v_title, 'notes', coalesce(v_notes, ''), 'lines', v_lines);
end;
$$;

revoke execute on function public.invoice_basis(uuid) from public;
grant execute on function public.invoice_basis(uuid) to authenticated;
revoke execute on function public.event_actor(uuid) from public;

-- ---------- Access ----------------------------------------------------

alter table public.invoices enable row level security;
alter table public.invoice_payments enable row level security;

create policy "Office reads invoices" on public.invoices
  for select to authenticated
  using (public.has_role('admin', 'reviewer', 'sales', 'operations') and public.can_see_ticket_id(ticket_id));
create policy "Billing makes invoices" on public.invoices
  for insert to authenticated
  with check (public.has_role('admin', 'reviewer') and created_by = auth.uid() and public.can_see_ticket_id(ticket_id));
create policy "Billing changes invoices" on public.invoices
  for update to authenticated
  using (public.has_role('admin', 'reviewer')) with check (public.has_role('admin', 'reviewer'));

create policy "Office reads payments" on public.invoice_payments
  for select to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_id));
create policy "Billing records payments" on public.invoice_payments
  for insert to authenticated
  with check (public.has_role('admin', 'reviewer') and recorded_by = auth.uid() and exists (select 1 from public.invoices i where i.id = invoice_id));
create policy "Billing removes payments" on public.invoice_payments
  for delete to authenticated
  using (public.has_role('admin', 'reviewer'));

-- This project doesn't expose new tables to the API automatically.
-- Invoices are voided, never deleted.
grant select, insert, update on public.invoices to authenticated;
grant select, insert, delete on public.invoice_payments to authenticated;
grant usage on sequence public.invoice_number_seq to authenticated;
