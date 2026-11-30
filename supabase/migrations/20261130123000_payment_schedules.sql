-- =====================================================================
-- Payment schedules: partial invoices (roadmap chunk I4)
--
-- A payment schedule is agreed on the estimate (for example a 30% deposit
-- on signing, 40% when work starts and the rest on completion). It is
-- saved inside the estimate lines JSON (`lines.schedule`, see
-- src/core/estimate/schedule.ts), so saved versions and the signed copy
-- keep it and invoice_basis already returns it. No change to estimates.
--
-- Each part is billed as its own invoice once the ticket reaches the
-- part's milestone:
--   signed      Signed, Scheduling, Scheduled, Onsite, Review, Invoicing
--   start       Onsite, Review, Invoicing
--   completion  Invoicing
--
--   invoices.part   null on a whole-job invoice; on a part invoice
--                   {key, index, count, label, milestone, terms, job_total}.
--                   The part's amount is the invoice total. The app works
--                   it out so the parts add up exactly to the job total
--                   (the last part is whatever is left).
--
-- Rules added here:
--   * a part can be billed only once its milestone is reached;
--   * one open invoice per part;
--   * a job is billed either whole or by parts, never both at once;
--   * the part never changes after the invoice is made.
-- =====================================================================

alter table public.invoices
  add column part jsonb,
  add constraint invoices_part_shape check (
    part is null or (
      jsonb_typeof(part) = 'object'
      and jsonb_typeof(part -> 'key') = 'string' and length(part ->> 'key') between 1 and 100
      and jsonb_typeof(part -> 'index') = 'number' and jsonb_typeof(part -> 'count') = 'number'
      and (part ->> 'index')::numeric >= 1 and (part ->> 'count')::numeric between 2 and 6
      and (part ->> 'index')::numeric <= (part ->> 'count')::numeric
      and jsonb_typeof(part -> 'label') = 'string' and length(btrim(part ->> 'label')) between 1 and 60
      and (part ->> 'milestone') in ('signed', 'start', 'completion')
    )
  );
comment on column public.invoices.part is 'Which part of the estimate''s payment schedule this invoice bills (I4); null for the whole job.';

create unique index invoices_open_part_idx on public.invoices (ticket_id, (part ->> 'key'))
  where status = 'open' and part is not null;

-- Whole jobs still need Invoicing; a part needs its milestone.
create or replace function public.invoices_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  st public.ticket_stage;
  allowed public.ticket_stage[];
begin
  select stage into st from public.tickets where id = new.ticket_id for update;
  if new.part is null then
    if st is distinct from 'invoicing' then
      raise exception 'Only a ticket in Invoicing can be invoiced.' using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.invoices where ticket_id = new.ticket_id and status = 'open' and part is not null) then
      raise exception 'This job is billed by parts of its payment schedule.' using errcode = 'check_violation';
    end if;
  else
    allowed := case new.part ->> 'milestone'
      when 'signed' then array['signed', 'scheduling', 'scheduled', 'onsite', 'review', 'invoicing']::public.ticket_stage[]
      when 'start' then array['onsite', 'review', 'invoicing']::public.ticket_stage[]
      else array['invoicing']::public.ticket_stage[]
    end;
    if st is null or not (st = any (allowed)) then
      raise exception 'This part can''t be billed yet: the job hasn''t reached its milestone.' using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.invoices where ticket_id = new.ticket_id and status = 'open' and part is null) then
      raise exception 'This job already has an invoice for the whole amount.' using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.invoices where ticket_id = new.ticket_id and status = 'open' and part ->> 'key' = new.part ->> 'key') then
      raise exception 'That part already has an open invoice.' using errcode = 'check_violation';
    end if;
  end if;
  new.status := 'open';
  new.void_reason := '';
  return new;
end;
$$;

-- The part is frozen with the lines and total.
create or replace function public.invoices_before_update() returns trigger
language plpgsql as $$
begin
  if new.number <> old.number or new.ticket_id <> old.ticket_id or new.lines <> old.lines or new.total <> old.total
     or new.estimate_id is distinct from old.estimate_id or new.estimate_version is distinct from old.estimate_version
     or new.upsell_ids <> old.upsell_ids or new.issued_on <> old.issued_on or new.title <> old.title
     or new.part is distinct from old.part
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

-- The timeline names the part ("Deposit") on a part invoice.
create or replace function public.invoices_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  part_label jsonb := case when new.part is null then '{}'::jsonb else jsonb_build_object('part', new.part ->> 'label') end;
begin
  if tg_op = 'INSERT' then
    insert into public.ticket_events (ticket_id, actor_id, kind, data)
    values (new.ticket_id, public.event_actor(new.created_by), 'invoice', jsonb_build_object(
      'action', 'created', 'invoice', new.id, 'number', new.number, 'total', new.total, 'due_on', new.due_on) || part_label);
  elsif new.status = 'void' and old.status <> 'void' then
    insert into public.ticket_events (ticket_id, actor_id, kind, data)
    values (new.ticket_id, public.event_actor(auth.uid()), 'invoice', jsonb_build_object(
      'action', 'voided', 'invoice', new.id, 'number', new.number, 'total', new.total, 'reason', new.void_reason) || part_label);
  elsif new.due_on <> old.due_on then
    insert into public.ticket_events (ticket_id, actor_id, kind, data)
    values (new.ticket_id, public.event_actor(auth.uid()), 'invoice', jsonb_build_object(
      'action', 'due_changed', 'invoice', new.id, 'number', new.number, 'from', old.due_on, 'to', new.due_on) || part_label);
  end if;
  return new;
end;
$$;
