-- =====================================================================
-- Paid and review request (roadmap chunk I5)
--
-- Recording the payment that brings a job's balance to zero closes the
-- ticket (Invoicing -> Paid), and the app then emails the customer a
-- request for a Google review, as the old CRM's "Ask for a review" step
-- did by hand.
--
--   job_paid_in_full(ticket)  true when the job has at least one open
--                    invoice, every open invoice has a zero balance, and a
--                    job billed by parts (I4) has an open invoice for every
--                    part of its schedule.
--   invoice_payments a new payment that pays the job in full moves an
--                    Invoicing ticket to Paid. Removing a payment from a
--                    paid job moves it back to Invoicing (new transition
--                    Paid -> Invoicing, "Reopen billing").
--   tickets          "Mark paid" by hand is refused while an open invoice
--                    still has money owing.
--   company_settings google_review_url (the company's Google review link)
--                    and review_request_auto (send the request on its own
--                    once a job is paid; on by default).
--   email_templates  a new kind, 'review_request' (kinds are a shape
--                    check, so no constraint change).
--   review_requests  every review request: to whom, the wording, whether it
--                    went out on its own when the job was paid (auto) or
--                    was sent by hand, through the app or from someone's
--                    own email app. Each row adds an 'email' entry with
--                    type 'review_request' to the ticket's timeline.
--
-- Who can do what: admin and reviewer (the roles that record payments)
-- send review requests, for paid jobs only; sales and operations read the
-- log; technicians see nothing.
-- =====================================================================

-- ---------- Settings --------------------------------------------------

alter table public.company_settings
  add column google_review_url text not null default '',
  add column review_request_auto boolean not null default true,
  add constraint company_settings_google_review_url check (
    google_review_url = '' or (length(google_review_url) <= 500 and google_review_url ~ '^https://[^\s]+$')
  );

comment on column public.company_settings.google_review_url is 'Link customers follow to leave a Google review (from Google Business Profile, "Ask for reviews"). Empty = not set up.';
comment on column public.company_settings.review_request_auto is 'Email the review request on its own when a job is paid in full.';

-- ---------- Template --------------------------------------------------

insert into public.email_templates (kind, name, subject, body, is_default)
select
  'review_request',
  'Review request',
  'Thank you from {{company_name}}',
  E'Hi {{customer_first_name}},\n\nThank you for your payment, and thank you again for choosing {{company_name}} for your {{job_title}} at {{property}}. It was a pleasure working with you.\n\nWe''re a small local business, and most of our work comes from people recommending us. If you were happy with the job, would you take a minute to leave us a Google review? It helps more than you might think.\n\n{{review_link}}\n\nIf anything isn''t right, please reply to this email or call us at {{company_phone}} first so we can make it right.\n\nThank you,\n{{sender_first_name}}',
  true
where not exists (select 1 from public.email_templates where kind = 'review_request' and is_default);

-- ---------- When is a job paid ----------------------------------------

create or replace function public.job_paid_in_full(p_ticket uuid) returns boolean
language sql stable security definer set search_path = public as $$
  with open_inv as (
    select i.total, i.part,
           coalesce((select sum(p.amount) from public.invoice_payments p where p.invoice_id = i.id), 0) as paid
    from public.invoices i
    where i.ticket_id = p_ticket and i.status = 'open'
  )
  select exists (select 1 from open_inv)
    and not exists (select 1 from open_inv where total - paid > 0)
    and (
      not exists (select 1 from open_inv where part is not null)
      or (select count(distinct (part ->> 'index')::numeric) from open_inv where part is not null)
         >= (select max((part ->> 'count')::numeric) from open_inv where part is not null)
    );
$$;
comment on function public.job_paid_in_full(uuid) is 'True when every open invoice on the ticket is paid and, for a job billed by parts, every part has been billed.';
revoke execute on function public.job_paid_in_full(uuid) from public;
grant execute on function public.job_paid_in_full(uuid) to authenticated;

-- A paid job can go back to billing (a bounced check, a payment entered by mistake).
insert into public.ticket_stage_transitions (from_stage, to_stage, label)
select 'paid', 'invoicing', 'Reopen billing'
where not exists (select 1 from public.ticket_stage_transitions where from_stage = 'paid' and to_stage = 'invoicing');

-- The last payment closes the job; removing one from a paid job reopens it.
create or replace function public.invoice_payments_settle_job() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p public.invoice_payments := case when tg_op = 'DELETE' then old else new end;
  tid uuid;
  st public.ticket_stage;
begin
  select i.ticket_id into tid from public.invoices i where i.id = p.invoice_id;
  if tid is null then
    return null; -- the invoice is being deleted with its ticket
  end if;
  select stage into st from public.tickets where id = tid for update;
  if tg_op = 'INSERT' and st = 'invoicing' and public.job_paid_in_full(tid) then
    update public.tickets set stage = 'paid' where id = tid;
  elsif tg_op = 'DELETE' and st = 'paid' and not public.job_paid_in_full(tid) then
    update public.tickets set stage = 'invoicing' where id = tid;
  end if;
  return null;
end;
$$;
-- Runs after invoice_payments_log_event (alphabetical), so the timeline shows the payment, then the move.
create trigger invoice_payments_settle_job after insert or delete on public.invoice_payments
  for each row execute function public.invoice_payments_settle_job();

-- "Mark paid" by hand only once nothing is owed on an open invoice.
create or replace function public.tickets_paid_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  owing numeric;
  inv_number integer;
begin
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
create trigger tickets_paid_guard before update of stage on public.tickets
  for each row execute function public.tickets_paid_guard();

-- ---------- Review request log ----------------------------------------

create table public.review_requests (
  id           uuid primary key default gen_random_uuid(),
  ticket_id    uuid not null references public.tickets (id) on delete cascade,
  to_email     text not null,
  subject      text not null,
  body         text not null,
  -- true when it went out on its own as the job was paid; false when sent by hand.
  auto         boolean not null default false,
  method       text not null default 'sent',
  provider_id  text,
  sent_by      uuid references public.profiles (id) on delete set null default auth.uid(),
  sent_at      timestamptz not null default now(),
  constraint review_requests_method check (method in ('sent', 'manual')),
  constraint review_requests_to_shape check (to_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  constraint review_requests_subject_short check (length(subject) between 1 and 200),
  constraint review_requests_body_short check (length(body) <= 20000)
);
comment on table public.review_requests is 'Log of Google review requests sent to customers once their job was paid (I5).';
create index review_requests_ticket_idx on public.review_requests (ticket_id, sent_at desc);

create or replace function public.review_requests_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (new.ticket_id, public.event_actor(new.sent_by), 'email', jsonb_build_object(
    'type', 'review_request',
    'to', new.to_email,
    'subject', new.subject,
    'auto', new.auto,
    'method', new.method
  ));
  return new;
end;
$$;
create trigger review_requests_log_event after insert on public.review_requests
  for each row execute function public.review_requests_log_event();

-- ---------- Access ----------------------------------------------------

alter table public.review_requests enable row level security;

create policy "Office reads review requests" on public.review_requests
  for select to authenticated
  using (public.has_role('admin', 'reviewer', 'sales', 'operations') and public.can_see_ticket_id(ticket_id));
-- Logged as the person sending it, for a paid job.
create policy "Billing logs review requests" on public.review_requests
  for insert to authenticated
  with check (
    public.has_role('admin', 'reviewer')
    and sent_by = auth.uid()
    and public.can_see_ticket_id(ticket_id)
    and exists (select 1 from public.tickets t where t.id = ticket_id and t.stage = 'paid')
  );

-- This project doesn't expose new tables to the API automatically.
-- The log is never changed or deleted.
grant select, insert on public.review_requests to authenticated;
