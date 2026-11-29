-- =====================================================================
-- Built-in e-signature (roadmap chunk S7)
--
--   signing_requests  one private signing link for a saved estimate
--                     version. It holds a frozen copy of the customer
--                     document (the same EstimateDocument the web page and
--                     PDF draw), so the customer signs exactly what was
--                     sent, and a long random token that is the link.
--
-- The customer has no login. The signing page calls three functions with
-- the token (granted to anon):
--   signing_request_for(token)        what to show: document, status
--   sign_estimate(token, name, signature, device)
--                                     records the typed name, drawn
--                                     signature, server time, IP address
--                                     and device; works out a SHA-256
--                                     fingerprint of the whole record;
--                                     moves the ticket to Operations
--                                     (Estimate sent -> Signed ->
--                                     Scheduling) and logs it on the
--                                     timeline
--   attach_signed_pdf(token, pdf)     stores the signed PDF once; its
--                                     SHA-256 is kept, so any later change
--                                     to the file is detected
--                                     (verify_signed_pdf)
-- signed_copy_for_email(token) lets the send-signed-copy edge function
-- email the PDF to the customer and the office, once.
--
-- Who can do what:
--   admin, sales   create links, read requests and signed records
--   anyone with the link   the functions above, for that link only
--   Nobody edits a signed record; there is no update or delete grant.
-- =====================================================================

create table public.signing_requests (
  id              uuid primary key default gen_random_uuid(),
  -- 64 hex characters (two random UUIDs): the private part of the link.
  token           text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  ticket_id       uuid not null references public.tickets (id) on delete cascade,
  estimate_id     uuid not null references public.estimates (id) on delete cascade,
  version         integer not null,
  -- The customer document as sent (EstimateDocument in src/core/estimate/document.ts).
  document        jsonb not null,
  -- SHA-256 of the document text, set by the database.
  document_hash   text not null default '',
  total           numeric(12, 2) not null,
  customer_email  text not null default '',
  status          text not null default 'open',
  expires_at      timestamptz not null default (now() + interval '60 days'),
  created_by      uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  -- Filled in by sign_estimate.
  signer_name     text,
  signature       text,
  signed_at       timestamptz,
  signer_ip       text,
  signer_device   text,
  fingerprint     text,
  -- Filled in once by attach_signed_pdf.
  pdf             bytea,
  pdf_sha256      text,
  pdf_attached_at timestamptz,
  copy_emailed_at timestamptz,
  constraint signing_requests_status check (status in ('open', 'signed', 'void')),
  constraint signing_requests_version_positive check (version > 0),
  constraint signing_requests_document_shape check (jsonb_typeof(document) = 'object'),
  constraint signing_requests_signed_complete check (
    status <> 'signed' or (signer_name is not null and signature is not null and signed_at is not null and fingerprint is not null)
  )
);
comment on table public.signing_requests is 'Private signing links for saved estimate versions, and the signed record (name, drawn signature, time, IP, device, fingerprint, locked PDF).';

create index signing_requests_ticket_idx on public.signing_requests (ticket_id, created_at desc);
create index signing_requests_estimate_idx on public.signing_requests (estimate_id, created_at desc);
create index signing_requests_pdf_idx on public.signing_requests (pdf_sha256) where pdf_sha256 is not null;

create or replace function public.sha256_hex(t text) returns text
language sql immutable as $$
  select encode(sha256(convert_to(coalesce(t, ''), 'UTF8')), 'hex');
$$;

-- A new link starts open and unsigned, gets its document fingerprint, and
-- replaces any open link for the same estimate.
create or replace function public.signing_requests_prepare() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.status := 'open';
  new.signer_name := null; new.signature := null; new.signed_at := null;
  new.signer_ip := null; new.signer_device := null; new.fingerprint := null;
  new.pdf := null; new.pdf_sha256 := null; new.pdf_attached_at := null; new.copy_emailed_at := null;
  new.document_hash := public.sha256_hex(new.document::text);
  update public.signing_requests set status = 'void'
  where estimate_id = new.estimate_id and status = 'open';
  return new;
end;
$$;
create trigger signing_requests_prepare before insert on public.signing_requests
  for each row execute function public.signing_requests_prepare();

-- ---------- Timeline --------------------------------------------------
-- Add 'signed' to the allowed event kinds, keeping whatever kinds other
-- migrations have added.
do $$
declare
  def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
  where conname = 'ticket_events_kind' and conrelid = 'public.ticket_events'::regclass;
  if def is not null and position('''signed''' in def) = 0 then
    execute 'alter table public.ticket_events drop constraint ticket_events_kind';
    execute 'alter table public.ticket_events add constraint ticket_events_kind ' || replace(def, 'ARRAY[', 'ARRAY[''signed''::text, ');
  end if;
end;
$$;

-- ---------- What the customer's page reads ----------------------------

create or replace function public.signing_request_for(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r public.signing_requests;
begin
  select * into r from public.signing_requests where token = p_token;
  if not found or length(coalesce(p_token, '')) < 32 then
    return null;
  end if;
  return jsonb_build_object(
    'status', case when r.status = 'open' and r.expires_at < now() then 'expired' else r.status end,
    'document', r.document,
    'total', r.total,
    'expiresAt', r.expires_at,
    'signerName', r.signer_name,
    'signature', r.signature,
    'signedAt', r.signed_at,
    'signerIp', r.signer_ip,
    'signerDevice', r.signer_device,
    'fingerprint', r.fingerprint,
    'documentHash', r.document_hash,
    'recordId', r.id,
    'pdfSha256', r.pdf_sha256
  );
end;
$$;

-- ---------- Signing ---------------------------------------------------

create or replace function public.request_ip() returns text
language plpgsql stable as $$
declare
  h jsonb;
begin
  begin
    h := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    return null;
  end;
  if h is null then return null; end if;
  return nullif(btrim(split_part(coalesce(h ->> 'cf-connecting-ip', h ->> 'x-real-ip', h ->> 'x-forwarded-for', ''), ',', 1)), '');
end;
$$;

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
    update public.tickets set stage = 'scheduling' where id = t.id;
    moved := true;
  end if;

  return jsonb_build_object('signedAt', at_time, 'signerIp', ip, 'fingerprint', fp, 'recordId', r.id, 'documentHash', r.document_hash, 'moved', moved);
end;
$$;

-- Stores the signed PDF once. The customer's page sends it right after
-- signing (within a day); admins and sales may make it later if that failed.
create or replace function public.attach_signed_pdf(p_token text, p_pdf_base64 text) returns text
language plpgsql security definer set search_path = public as $$
declare
  r public.signing_requests;
  bytes bytea;
  staff boolean := public.has_role('admin', 'sales');
begin
  select * into r from public.signing_requests where token = p_token for update;
  if not found or length(coalesce(p_token, '')) < 32 then
    raise exception 'This signing link is not valid.' using errcode = 'no_data_found';
  end if;
  if r.status <> 'signed' then
    raise exception 'Only a signed estimate gets a signed PDF.' using errcode = 'check_violation';
  end if;
  if r.pdf is not null then
    raise exception 'The signed PDF is already locked and cannot be replaced.' using errcode = 'check_violation';
  end if;
  if not staff and r.signed_at < now() - interval '1 day' then
    raise exception 'Ask the office for your signed copy.' using errcode = 'insufficient_privilege';
  end if;
  begin
    bytes := decode(p_pdf_base64, 'base64');
  exception when others then
    raise exception 'That is not a PDF.' using errcode = 'check_violation';
  end;
  if bytes is null or length(bytes) < 100 or length(bytes) > 5000000 or substring(bytes from 1 for 5) <> '\x255044462d'::bytea then
    raise exception 'That is not a PDF.' using errcode = 'check_violation';
  end if;
  update public.signing_requests
  set pdf = bytes, pdf_sha256 = encode(sha256(bytes), 'hex'), pdf_attached_at = now()
  where id = r.id;
  return encode(sha256(bytes), 'hex');
end;
$$;

-- The locked PDF, for the customer (with the link) or the office.
create or replace function public.signed_pdf(p_token text) returns text
language sql stable security definer set search_path = public as $$
  select encode(pdf, 'base64') from public.signing_requests
  where token = p_token and length(coalesce(p_token, '')) >= 32 and pdf is not null;
$$;

-- Is this file (by its SHA-256) a signed PDF exactly as it was locked?
create or replace function public.verify_signed_pdf(p_sha256 text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'number', r.document ->> 'number',
    'title', r.document ->> 'title',
    'signerName', r.signer_name,
    'signedAt', r.signed_at,
    'fingerprint', r.fingerprint
  )
  from public.signing_requests r
  where r.pdf_sha256 = lower(btrim(p_sha256)) and r.status = 'signed'
  limit 1;
$$;

-- For the send-signed-copy edge function: the PDF and who to send it to,
-- handed out once per signed record.
create or replace function public.signed_copy_for_email(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.signing_requests;
  office text;
begin
  select * into r from public.signing_requests where token = p_token for update;
  if not found or length(coalesce(p_token, '')) < 32 or r.status <> 'signed' or r.pdf is null or r.copy_emailed_at is not null then
    return null;
  end if;
  update public.signing_requests set copy_emailed_at = now() where id = r.id;
  select email into office from public.company_settings limit 1;
  return jsonb_build_object(
    'customerEmail', r.customer_email,
    'officeEmail', coalesce(office, ''),
    'companyName', coalesce(r.document #>> '{company,name}', ''),
    'title', coalesce(r.document ->> 'title', ''),
    'number', coalesce(r.document ->> 'number', ''),
    'signerName', r.signer_name,
    'signedAt', r.signed_at,
    'fingerprint', r.fingerprint,
    'pdfSha256', r.pdf_sha256,
    'pdf', encode(r.pdf, 'base64')
  );
end;
$$;

revoke execute on function public.signing_request_for(text) from public;
revoke execute on function public.sign_estimate(text, text, text, text) from public;
revoke execute on function public.attach_signed_pdf(text, text) from public;
revoke execute on function public.signed_pdf(text) from public;
revoke execute on function public.verify_signed_pdf(text) from public;
revoke execute on function public.signed_copy_for_email(text) from public;
grant execute on function public.signing_request_for(text) to anon, authenticated;
grant execute on function public.sign_estimate(text, text, text, text) to anon, authenticated;
grant execute on function public.attach_signed_pdf(text, text) to anon, authenticated;
grant execute on function public.signed_pdf(text) to anon, authenticated;
grant execute on function public.verify_signed_pdf(text) to anon, authenticated;
grant execute on function public.signed_copy_for_email(text) to anon, authenticated;

-- ---------- Office access ---------------------------------------------

alter table public.signing_requests enable row level security;

create policy "Sales and admins read signing requests" on public.signing_requests
  for select to authenticated using (public.has_role('admin', 'sales'));
create policy "Sales and admins create signing links" on public.signing_requests
  for insert to authenticated
  with check (
    public.has_role('admin', 'sales')
    and created_by = auth.uid()
    and exists (select 1 from public.estimates e where e.id = estimate_id and e.ticket_id = signing_requests.ticket_id)
    and exists (select 1 from public.estimate_versions v where v.estimate_id = signing_requests.estimate_id and v.version = signing_requests.version)
  );

-- This project doesn't expose new tables to the API automatically.
-- Signed records are never changed or deleted through the API.
grant select, insert on public.signing_requests to authenticated;

-- ---------- Email wording ---------------------------------------------
-- The main estimate email now carries the signing link (if nobody has
-- reworded that sentence yet).
update public.email_templates
set body = replace(body,
  'When you''re ready to go ahead, reply and let us know and we''ll get you on the schedule.',
  'When you''re ready to go ahead, you can review and sign the estimate online here: {{signing_link}}' || E'\n\n' || 'Once it''s signed we''ll get you on the schedule.')
where kind = 'estimate' and is_default;
