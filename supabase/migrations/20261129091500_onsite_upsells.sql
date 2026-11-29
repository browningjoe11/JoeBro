-- =====================================================================
-- Onsite upsells (roadmap chunk M2)
--
--   ticket_upsells    extra work a tech adds onsite from the price book:
--                     a copy of the price book line (name, unit, numbers,
--                     so later price changes never change it) and what the
--                     customer pays for it, worked out by the app's one
--                     estimate math engine (calculateEstimate). It starts
--                     'proposed', then the customer approves it (or the
--                     tech marks it declined).
--   upsell_approvals  the customer's approval, taken on the tech's device
--                     with the same signature box as e-signing (S7): typed
--                     name, drawn signature, server time, IP address,
--                     device, a frozen list of the items and their total,
--                     and a SHA-256 fingerprint of the whole record.
--
-- approve_upsells(ticket, ids, name, signature, device) is the only way to
-- approve: it locks the lines, records the approval, adds the total to the
-- ticket (tickets.upsell_total and estimated_value) and logs an 'upsell'
-- event on the timeline. Approved lines and approvals are never edited.
--
-- Who can do what:
--   anyone who can see the ticket   sees its upsells, adds them, changes or
--                                   removes ones not yet approved, and takes
--                                   the customer's approval (technicians:
--                                   tickets assigned to them or booked to
--                                   their crew)
--   technicians now also read the price book, to pick items onsite.
-- =====================================================================

-- What the ticket's approved upsells add to the job, kept by approve_upsells.
alter table public.tickets add column upsell_total numeric(12, 2) not null default 0;
alter table public.tickets add constraint tickets_upsell_total_positive check (upsell_total >= 0);

create table public.upsell_approvals (
  id             uuid primary key default gen_random_uuid(),
  ticket_id      uuid not null references public.tickets (id) on delete cascade,
  signer_name    text not null,
  signature      text not null,
  signed_at      timestamptz not null default now(),
  signer_ip      text,
  signer_device  text,
  -- [{name, unit, quantity, amount}] exactly as the customer saw them.
  items          jsonb not null,
  total          numeric(12, 2) not null,
  fingerprint    text not null,
  taken_by       uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  constraint upsell_approvals_items_shape check (jsonb_typeof(items) = 'array'),
  constraint upsell_approvals_total_positive check (total >= 0)
);
comment on table public.upsell_approvals is 'The customer''s signed approval of extra work added onsite (name, drawn signature, time, IP, device, items, total, fingerprint).';
create index upsell_approvals_ticket_idx on public.upsell_approvals (ticket_id, signed_at);

create table public.ticket_upsells (
  id             uuid primary key default gen_random_uuid(),
  ticket_id      uuid not null references public.tickets (id) on delete cascade,
  price_item_id  uuid references public.price_items (id) on delete set null,
  -- Which estimate section the line belongs to, and the line itself (EstimateLine in src/core/estimate/math.ts).
  section        text not null,
  line           jsonb not null,
  name           text not null,
  unit           text not null default '',
  quantity       numeric(12, 2) not null,
  -- What the customer pays for this line, before tax.
  amount         numeric(12, 2) not null,
  note           text,
  status         text not null default 'proposed',
  approval_id    uuid references public.upsell_approvals (id),
  added_by       uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint ticket_upsells_section check (section in ('labor', 'materials', 'adders')),
  constraint ticket_upsells_line_shape check (jsonb_typeof(line) = 'object'),
  constraint ticket_upsells_name_present check (length(btrim(name)) between 1 and 200),
  constraint ticket_upsells_quantity_positive check (quantity > 0 and quantity <= 100000),
  constraint ticket_upsells_amount_range check (amount >= 0 and amount <= 1000000),
  constraint ticket_upsells_note_short check (note is null or length(note) <= 500),
  constraint ticket_upsells_status check (status in ('proposed', 'approved', 'declined')),
  constraint ticket_upsells_approved_has_record check ((status = 'approved') = (approval_id is not null))
);
comment on table public.ticket_upsells is 'Extra work added onsite from the price book, waiting for or carrying the customer''s approval.';
create index ticket_upsells_ticket_idx on public.ticket_upsells (ticket_id, created_at);

create trigger ticket_upsells_updated_at before update on public.ticket_upsells
  for each row execute function public.set_updated_at();

-- Approval only happens inside approve_upsells, and approved lines are locked.
create or replace function public.ticket_upsells_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  approving boolean := coalesce(current_setting('joebros.approving_upsells', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    if new.status <> 'proposed' or new.approval_id is not null then
      raise exception 'New upsells start as proposed; the customer approves them on the device.' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    -- Deleting the whole ticket takes its upsells with it.
    if old.status = 'approved' and exists (select 1 from public.tickets where id = old.ticket_id) then
      raise exception 'An approved upsell is part of the job and can''t be removed.' using errcode = 'check_violation';
    end if;
    return old;
  end if;
  if old.status = 'approved' then
    raise exception 'An approved upsell is part of the job and can''t be changed.' using errcode = 'check_violation';
  end if;
  if (new.status = 'approved' or new.approval_id is not null) and not approving then
    raise exception 'Upsells are approved by the customer''s signature.' using errcode = 'check_violation';
  end if;
  if new.ticket_id is distinct from old.ticket_id or new.added_by is distinct from old.added_by then
    raise exception 'An upsell stays on its ticket.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger ticket_upsells_guard before insert or update or delete on public.ticket_upsells
  for each row execute function public.ticket_upsells_guard();

-- ---------- Timeline --------------------------------------------------
-- Add 'upsell' to the allowed event kinds, keeping whatever kinds other
-- migrations have added.
do $$
declare
  def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
  where conname = 'ticket_events_kind' and conrelid = 'public.ticket_events'::regclass;
  if def is not null and position('''upsell''' in def) = 0 then
    execute 'alter table public.ticket_events drop constraint ticket_events_kind';
    execute 'alter table public.ticket_events add constraint ticket_events_kind ' || replace(def, 'ARRAY[', 'ARRAY[''upsell''::text, ');
  end if;
end;
$$;

-- ---------- Approving -------------------------------------------------

create or replace function public.approve_upsells(p_ticket uuid, p_ids uuid[], p_name text, p_signature text, p_device text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.tickets;
  name_clean text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  at_time timestamptz := now();
  ip text := public.request_ip();
  device text := left(coalesce(p_device, ''), 400);
  wanted int := coalesce(array_length(p_ids, 1), 0);
  found_count int;
  sum_total numeric(12, 2);
  snapshot jsonb;
  fp text;
  approval uuid := gen_random_uuid();
  actor uuid := auth.uid();
begin
  if not public.can_see_ticket_id(p_ticket) then
    raise exception 'You can''t add work to this ticket.' using errcode = 'insufficient_privilege';
  end if;
  select * into t from public.tickets where id = p_ticket for update;
  if t.stage not in ('signed', 'scheduling', 'scheduled', 'onsite') then
    raise exception 'Upsells are approved while the job is scheduled or onsite.' using errcode = 'check_violation';
  end if;
  if wanted = 0 then
    raise exception 'Pick the work the customer is approving.' using errcode = 'check_violation';
  end if;
  if length(name_clean) < 2 or length(name_clean) > 120 then
    raise exception 'Type the customer''s full name to approve.' using errcode = 'check_violation';
  end if;
  if p_signature is null or p_signature !~ '^data:image/png;base64,[A-Za-z0-9+/=]+$' or length(p_signature) > 400000 or length(p_signature) < 200 then
    raise exception 'Have the customer draw their signature in the box.' using errcode = 'check_violation';
  end if;

  perform 1 from public.ticket_upsells where id = any (p_ids) for update;
  select count(*), coalesce(sum(amount), 0),
         coalesce(jsonb_agg(jsonb_build_object('name', name, 'unit', unit, 'quantity', quantity, 'amount', amount) order by created_at, id), '[]'::jsonb)
  into found_count, sum_total, snapshot
  from public.ticket_upsells
  where id = any (p_ids) and ticket_id = p_ticket and status = 'proposed';
  if found_count <> wanted then
    raise exception 'Some of that work was changed or already approved. Refresh and try again.' using errcode = 'check_violation';
  end if;

  fp := public.sha256_hex(concat_ws('|',
    approval::text, p_ticket::text, snapshot::text, sum_total::text, name_clean, public.sha256_hex(p_signature),
    to_char(at_time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), coalesce(ip, ''), device));

  if actor is not null and not exists (select 1 from public.profiles where id = actor) then
    actor := null;
  end if;

  insert into public.upsell_approvals (id, ticket_id, signer_name, signature, signed_at, signer_ip, signer_device, items, total, fingerprint, taken_by)
  values (approval, p_ticket, name_clean, p_signature, at_time, ip, device, snapshot, sum_total, fp, actor);

  perform set_config('joebros.approving_upsells', 'on', true);
  update public.ticket_upsells set status = 'approved', approval_id = approval where id = any (p_ids);
  perform set_config('joebros.approving_upsells', '', true);

  update public.tickets
  set upsell_total = upsell_total + sum_total,
      estimated_value = coalesce(estimated_value, 0) + sum_total
  where id = p_ticket;

  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (p_ticket, actor, 'upsell', jsonb_build_object(
    'signer', name_clean,
    'total', sum_total,
    'items', snapshot,
    'approval', approval,
    'fingerprint', fp
  ));

  return jsonb_build_object('id', approval, 'signedAt', at_time, 'signerIp', ip, 'total', sum_total, 'fingerprint', fp);
end;
$$;

revoke execute on function public.approve_upsells(uuid, uuid[], text, text, text) from public;
grant execute on function public.approve_upsells(uuid, uuid[], text, text, text) to authenticated;

-- A new estimate version replaces the estimate part of the job value, but
-- the approved upsells stay on top of it.
create or replace function public.estimate_versions_record() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  tid uuid;
begin
  update public.estimates set version_count = new.version where id = new.estimate_id returning ticket_id into tid;
  update public.tickets set estimated_value = new.total + upsell_total
  where id = tid and estimated_value is distinct from new.total + upsell_total;
  return new;
end;
$$;

-- ---------- Access ----------------------------------------------------

alter table public.ticket_upsells enable row level security;
alter table public.upsell_approvals enable row level security;

create policy "People see upsells on tickets they can see" on public.ticket_upsells
  for select to authenticated using (public.can_see_ticket_id(ticket_id));
create policy "People add upsells to tickets they can see" on public.ticket_upsells
  for insert to authenticated
  with check (public.can_see_ticket_id(ticket_id) and added_by = auth.uid());
create policy "People change upsells on tickets they can see" on public.ticket_upsells
  for update to authenticated
  using (public.can_see_ticket_id(ticket_id)) with check (public.can_see_ticket_id(ticket_id));
create policy "People remove upsells on tickets they can see" on public.ticket_upsells
  for delete to authenticated using (public.can_see_ticket_id(ticket_id));

create policy "People see approvals on tickets they can see" on public.upsell_approvals
  for select to authenticated using (public.can_see_ticket_id(ticket_id));

-- Techs pick upsells from the price book onsite.
create policy "Technicians read the price book" on public.price_items
  for select to authenticated using (public.has_role('technician'));

-- This project doesn't expose new tables to the API automatically.
-- Approvals are written only by approve_upsells, so they're read-only here.
grant select, insert, update, delete on public.ticket_upsells to authenticated;
grant select on public.upsell_approvals to authenticated;
