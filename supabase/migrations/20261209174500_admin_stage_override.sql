-- Admin status override: an admin may put a ticket in any stage directly,
-- skipping the usual move rules (ticket_stage_transitions, "Mark job complete"
-- needs a report, "Mark paid" needs nothing owing). Only admin_set_stage()
-- switches the checks off, and only for its own transaction. The timeline
-- entry is a normal stage_changed event with data.override = true and the reason.

create or replace function public.stage_override_on() returns boolean
language sql stable as $$
  select coalesce(current_setting('joebros.stage_override', true), '') = 'on';
$$;

-- Same as 20261128120000_crm_import.sql, plus the override skip on updates.
create or replace function public.tickets_enforce_stage() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.stage not in ('lead', 'site_visit', 'estimating') and not new.is_example then
      if not (new.import_source is not null and (auth.uid() is null or public.has_role('admin'))) then
        raise exception 'New tickets start at lead, site_visit or estimating, not %', new.stage
          using errcode = 'check_violation';
      end if;
    end if;
    new.stage_changed_at := now();
    return new;
  end if;

  if new.stage is distinct from old.stage then
    if not public.stage_override_on() and not exists (
      select 1 from public.ticket_stage_transitions t
      where t.from_stage = old.stage and t.to_stage = new.stage
    ) then
      raise exception 'A ticket cannot move from % to %', old.stage, new.stage
        using errcode = 'check_violation';
    end if;
    new.stage_changed_at := now();
    if old.stage = 'lost' then
      new.lost_reason := null;
    end if;
  end if;
  return new;
end;
$$;

-- Same as 20261129103000_completion_reports.sql, skipped by the override.
create or replace function public.tickets_need_report() returns trigger
language plpgsql set search_path = public as $$
begin
  if public.stage_override_on() then
    return new;
  end if;
  if old.stage = 'onsite' and new.stage = 'review' and not exists (
    select 1 from public.completion_reports c
    where c.ticket_id = new.id and c.completed_at >= old.stage_changed_at
  ) then
    raise exception 'Mark the job complete with its completion report.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- Same as 20261130223000_paid_and_review_request.sql, skipped by the override.
create or replace function public.tickets_paid_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  owing numeric;
  inv_number integer;
begin
  if public.stage_override_on() then
    return new;
  end if;
  if new.stage = 'paid' and old.stage is distinct from 'paid' then
    select i.total - coalesce((select sum(p.amount) from public.invoice_payments p where p.invoice_id = i.id), 0), i.number
      into owing, inv_number
    from public.invoices i
    where i.ticket_id = new.id and i.status = 'open'
      and i.total > coalesce((select sum(p.amount) from public.invoice_payments p where p.invoice_id = i.id), 0)
    order by i.number limit 1;
    if owing is not null then
      raise exception 'Invoice % still has $% owing. Record the payment on the invoice and the job closes on its own.', inv_number, to_char(owing, 'FM999,999,990.00')
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

-- Same as 20261127000000_core_data_model.sql, plus override and reason on the stage entry.
create or replace function public.tickets_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  changes jsonb := '{}'::jsonb;
  stage_data jsonb;
  col text;
begin
  -- Only reference a profile that exists (service jobs and imports have none).
  if actor is not null and not exists (select 1 from public.profiles where id = actor) then
    actor := null;
  end if;

  if tg_op = 'INSERT' then
    insert into public.ticket_events (ticket_id, actor_id, kind, to_stage, data)
    values (new.id, actor, 'created', new.stage, jsonb_build_object('title', new.title));
    return new;
  end if;

  if new.stage is distinct from old.stage then
    stage_data := case when new.stage = 'lost' then jsonb_build_object('lost_reason', new.lost_reason) else '{}'::jsonb end;
    if public.stage_override_on() then
      stage_data := stage_data || jsonb_build_object('override', true)
        || case when coalesce(current_setting('joebros.stage_override_reason', true), '') <> ''
                then jsonb_build_object('reason', current_setting('joebros.stage_override_reason', true))
                else '{}'::jsonb end;
    end if;
    insert into public.ticket_events (ticket_id, actor_id, kind, from_stage, to_stage, data)
    values (new.id, actor, 'stage_changed', old.stage, new.stage, stage_data);
  end if;

  foreach col in array array['title', 'scope', 'trade', 'assigned_to', 'estimated_value', 'property_id', 'next_action_at'] loop
    if (to_jsonb(new) -> col) is distinct from (to_jsonb(old) -> col) then
      changes := changes || jsonb_build_object(col, jsonb_build_object('from', to_jsonb(old) -> col, 'to', to_jsonb(new) -> col));
    end if;
  end loop;
  if changes <> '{}'::jsonb then
    insert into public.ticket_events (ticket_id, actor_id, kind, data) values (new.id, actor, 'updated', changes);
  end if;
  return new;
end;
$$;

-- The only way to override. Admins only; a reason is needed for Lost (it becomes the lost reason).
create or replace function public.admin_set_stage(ticket uuid, target public.ticket_stage, reason text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  cur public.ticket_stage;
  why text := nullif(trim(coalesce(reason, '')), '');
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can change a ticket''s status directly.' using errcode = 'insufficient_privilege';
  end if;
  select t.stage into cur from public.tickets t where t.id = ticket for update;
  if not found then
    raise exception 'That ticket no longer exists.' using errcode = 'no_data_found';
  end if;
  if cur = target then
    raise exception 'The ticket is already at that status.' using errcode = 'check_violation';
  end if;
  if target = 'lost' and why is null then
    raise exception 'Say why the job was lost.' using errcode = 'check_violation';
  end if;

  perform set_config('joebros.stage_override', 'on', true);
  perform set_config('joebros.stage_override_reason', coalesce(why, ''), true);
  update public.tickets
     set stage = target,
         lost_reason = case when target = 'lost' then why else lost_reason end
   where id = ticket;
  perform set_config('joebros.stage_override', '', true);
  perform set_config('joebros.stage_override_reason', '', true);
end;
$$;

revoke execute on function public.admin_set_stage(uuid, public.ticket_stage, text) from public, anon;
grant execute on function public.admin_set_stage(uuid, public.ticket_stage, text) to authenticated;
