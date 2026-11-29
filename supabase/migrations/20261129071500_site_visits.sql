-- =====================================================================
-- Pre-estimate site visits (roadmap chunk S9)
--
-- A site visit is a calendar_events row (kind 'site_visit') linked to the
-- ticket; booking it is done by the app (S8 already allows that). This adds
-- the customer confirmation email:
--
--   email_templates  a second kind, 'site_visit', with its own main template.
--                    The fixed list of kinds becomes a shape check, so later
--                    chunks (O5 day notices, invoices) add kinds without
--                    touching the constraint again.
--   visit_emails     every site visit confirmation sent: to whom, for which
--                    booking and time, and whether it went out through the
--                    app or from someone's own email app. Each row adds an
--                    entry to the ticket's timeline.
--
-- Who can do what:
--   admin, sales, operations   read and add visit confirmations (the same
--                              roles that book calendar events); the log
--                              is never changed afterwards
-- =====================================================================

-- ---------- Template kinds --------------------------------------------

alter table public.email_templates drop constraint if exists email_templates_kind;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'email_templates_kind_shape') then
    alter table public.email_templates add constraint email_templates_kind_shape check (kind ~ '^[a-z_]+$');
  end if;
end;
$$;

insert into public.email_templates (kind, name, subject, body, is_default)
select
  'site_visit',
  'Site visit confirmation',
  'Your site visit with {{company_name}} on {{visit_date}}',
  E'Hi {{customer_first_name}},\n\nThanks for reaching out about the {{job_title}}. This confirms our visit to {{property}} on {{visit_date}}, {{visit_time}}.\n\n{{visitor_name}} will come by to look over the work, take measurements and answer your questions. It usually takes under an hour. After the visit we''ll put together your estimate.\n\nIf that time no longer works, just reply to this email or call us at {{company_phone}} and we''ll find another one.\n\nThank you,\n{{sender_first_name}}',
  true
where not exists (select 1 from public.email_templates where kind = 'site_visit' and is_default);

-- ---------- Confirmation log ------------------------------------------

create table public.visit_emails (
  id           uuid primary key default gen_random_uuid(),
  ticket_id    uuid not null references public.tickets (id) on delete cascade,
  event_id     uuid references public.calendar_events (id) on delete set null,
  visit_start  timestamptz not null,
  to_email     text not null,
  subject      text not null,
  body         text not null,
  method       text not null default 'sent',
  provider_id  text,
  sent_by      uuid references public.profiles (id) on delete set null default auth.uid(),
  sent_at      timestamptz not null default now(),
  constraint visit_emails_method check (method in ('sent', 'manual')),
  constraint visit_emails_to_shape check (to_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);
comment on table public.visit_emails is 'Log of site visit confirmations: sent through the app (method sent) or from someone''s own email app (manual).';

create index visit_emails_ticket_idx on public.visit_emails (ticket_id, sent_at desc);
create index visit_emails_event_idx on public.visit_emails (event_id);

create or replace function public.visit_emails_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := new.sent_by;
begin
  if actor is not null and not exists (select 1 from public.profiles where id = actor) then
    actor := null;
  end if;
  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (new.ticket_id, actor, 'email', jsonb_build_object(
    'type', 'site_visit',
    'to', new.to_email,
    'subject', new.subject,
    'visit_start', new.visit_start,
    'method', new.method
  ));
  return new;
end;
$$;
create trigger visit_emails_log_event after insert on public.visit_emails
  for each row execute function public.visit_emails_log_event();

-- ---------- Access ----------------------------------------------------

alter table public.visit_emails enable row level security;

create policy "Schedulers read visit emails" on public.visit_emails
  for select to authenticated using (public.has_role('admin', 'sales', 'operations'));
-- Logged as the person sending it, for a site visit booked on this ticket.
create policy "Schedulers log visit emails" on public.visit_emails
  for insert to authenticated
  with check (
    public.has_role('admin', 'sales', 'operations')
    and sent_by = auth.uid()
    and exists (select 1 from public.tickets t where t.id = ticket_id)
    and (
      event_id is null
      or exists (
        select 1 from public.calendar_events e
        where e.id = event_id and e.ticket_id = visit_emails.ticket_id and e.kind = 'site_visit'
      )
    )
  );

-- This project doesn't expose new tables to the API automatically.
-- The log is never changed or deleted.
grant select, insert on public.visit_emails to authenticated;
