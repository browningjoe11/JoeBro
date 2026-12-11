-- Materials stage rules (Joe, 2026-12-11): Signed -> Materials -> Scheduling.
-- Signed -> Scheduling stays allowed, so the scheduling board can still take a
-- signed job straight away. Signing online now lands the job in Materials.

insert into public.ticket_stage_transitions (from_stage, to_stage, label)
select f, t, l from (values
  ('signed'::public.ticket_stage,    'materials'::public.ticket_stage,  'Order materials'),
  ('materials'::public.ticket_stage, 'scheduling'::public.ticket_stage, 'Start scheduling'),
  ('materials'::public.ticket_stage, 'lost'::public.ticket_stage,       'Mark lost')
) v(f, t, l)
where not exists (select 1 from public.ticket_stage_transitions x where x.from_stage = v.f and x.to_stage = v.t);

-- Sales and operations both work in Materials (same as Signed).
create or replace function public.role_can_edit_stage(r public.app_role, s public.ticket_stage) returns boolean
language sql immutable as $$
  select case r
    when 'admin'      then true
    when 'sales'      then s in ('lead', 'site_visit', 'estimating', 'estimate_sent', 'signed', 'materials', 'lost')
    when 'operations' then s in ('signed', 'materials', 'scheduling', 'scheduled', 'onsite', 'review', 'lost')
    when 'technician' then s in ('scheduled', 'onsite', 'review')
    when 'reviewer'   then s in ('onsite', 'review', 'invoicing', 'paid')
    else false
  end;
$$;

-- Online signing walks Estimate sent -> Signed -> Materials (was Scheduling).
create or replace function public.sign_estimate(p_token text, p_name text, p_signature text, p_device text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.signing_requests;
  t public.tickets;
  name_clean text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  at_time timestamptz := now();
  ip text := public.request_ip();
  device text := left(coalesce(p_device, ''), 400);
  fp text;
  moved boolean := false;
begin
  select * into r from public.signing_requests where token = p_token for update;
  if not found or length(coalesce(p_token, '')) < 32 then
    raise exception 'This signing link is not valid.' using errcode = 'no_data_found';
  end if;
  if r.status = 'signed' then
    raise exception 'This estimate has already been signed.' using errcode = 'check_violation';
  end if;
  if r.status = 'void' then
    raise exception 'This signing link was replaced by a newer one.' using errcode = 'check_violation';
  end if;
  if r.expires_at < now() then
    raise exception 'This signing link has expired.' using errcode = 'check_violation';
  end if;
  if length(name_clean) < 2 or length(name_clean) > 120 then
    raise exception 'Type your full name to sign.' using errcode = 'check_violation';
  end if;
  if p_signature is null or p_signature !~ '^data:image/png;base64,[A-Za-z0-9+/=]+$' or length(p_signature) > 400000 or length(p_signature) < 200 then
    raise exception 'Draw your signature in the box to sign.' using errcode = 'check_violation';
  end if;

  fp := public.sha256_hex(concat_ws('|',
    r.id::text, r.document_hash, name_clean, public.sha256_hex(p_signature),
    to_char(at_time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), coalesce(ip, ''), device));

  update public.signing_requests
  set status = 'signed', signer_name = name_clean, signature = p_signature, signed_at = at_time,
      signer_ip = ip, signer_device = device, fingerprint = fp
  where id = r.id;

  -- Any other open link on this ticket (another option) is now out of date.
  update public.signing_requests set status = 'void' where ticket_id = r.ticket_id and status = 'open';

  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (r.ticket_id, null, 'signed', jsonb_build_object(
    'signer', name_clean,
    'estimate', coalesce(r.document ->> 'title', ''),
    'version', r.version,
    'total', r.total,
    'ip', ip,
    'fingerprint', fp
  ));

  -- Hand the job to Operations: walk the ticket along the normal stage path.
  select * into t from public.tickets where id = r.ticket_id for update;
  if t.stage = 'estimating' then
    update public.tickets set stage = 'estimate_sent' where id = t.id;
    t.stage := 'estimate_sent';
  end if;
  if t.stage = 'estimate_sent' then
    update public.tickets set stage = 'signed', estimated_value = r.total where id = t.id;
    t.stage := 'signed';
  end if;
  if t.stage = 'signed' then
    update public.tickets set stage = 'materials' where id = t.id;
    moved := true;
  end if;

  return jsonb_build_object('signedAt', at_time, 'signerIp', ip, 'fingerprint', fp, 'recordId', r.id, 'documentHash', r.document_hash, 'moved', moved);
end;
$$;

-- Onsite upsells may also be approved while materials are being ordered.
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
  if t.stage not in ('signed', 'materials', 'scheduling', 'scheduled', 'onsite') then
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

-- A "signed" payment milestone is also reached in Materials.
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
      when 'signed' then array['signed', 'materials', 'scheduling', 'scheduled', 'onsite', 'review', 'invoicing']::public.ticket_stage[]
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
