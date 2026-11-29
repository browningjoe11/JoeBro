-- =====================================================================
-- Day notices (roadmap chunk O5)
--
-- One button on the Operations "Day notices" view emails every customer
-- booked on a day their crew's arrival window (from O4 route planning).
--
--   email_templates   gains the kind 'day_notice' and a main template for it.
--   day_notices       every notice sent: which booking and ticket, the day,
--                     the window it promised, to whom, the subject and text,
--                     and whether it went out through the app or was sent
--                     from someone's own email app and marked as sent. Each
--                     row adds an entry to the ticket's timeline.
--
-- Who can do what:
--   admin, operations   read and add day notices (never changed after)
-- =====================================================================

-- Template kinds: a shape check instead of a fixed list, so later kinds (site
-- visits, invoices...) need no constraint change. S9 makes the same change;
-- whichever migration runs second leaves it as it is.
alter table public.email_templates drop constraint if exists email_templates_kind;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'email_templates_kind_shape') then
    alter table public.email_templates add constraint email_templates_kind_shape check (kind ~ '^[a-z_]+$');
  end if;
end;
$$;

insert into public.email_templates (kind, name, subject, body, is_default) values (
  'day_notice',
  'Day notice (any job)',
  'Your {{company_name}} crew arrives {{day}}, {{arrival_window}}',
  E'Hi {{customer_first_name}},\n\nThis is a note to let you know our crew is scheduled for your {{job_title}} at {{property}} on {{day}}.\n\nWe expect to arrive {{arrival_window}}. If anything changes on our end, we''ll let you know.\n\nIf this day no longer works for you, just reply to this email or call us at {{company_phone}}.\n\nThank you,\n{{sender_first_name}}\n{{company_name}}',
  true
);

create table public.day_notices (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid references public.calendar_events (id) on delete set null,
  ticket_id      uuid not null references public.tickets (id) on delete cascade,
  notice_date    date not null,
  arrival_start  timestamptz not null,
  arrival_end    timestamptz not null,
  to_email       text not null,
  subject        text not null,
  body           text not null,
  method         text not null default 'sent',
  provider_id    text,
  sent_by        uuid references public.profiles (id) on delete set null default auth.uid(),
  sent_at        timestamptz not null default now(),
  constraint day_notices_method check (method in ('sent', 'manual')),
  constraint day_notices_to_shape check (to_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  constraint day_notices_window_valid check (arrival_end > arrival_start),
  constraint day_notices_subject_present check (length(btrim(subject)) between 1 and 200)
);
comment on table public.day_notices is 'Log of day notices: a customer''s arrival window for a booked day, sent through the app (sent) or from someone''s own email app (manual).';

create index day_notices_date_idx on public.day_notices (notice_date, sent_at desc);
create index day_notices_ticket_idx on public.day_notices (ticket_id, sent_at desc);

-- ---------- Ticket timeline -------------------------------------------

create or replace function public.day_notices_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := new.sent_by;
begin
  if actor is not null and not exists (select 1 from public.profiles where id = actor) then
    actor := null;
  end if;
  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (new.ticket_id, actor, 'email', jsonb_build_object(
    'notice', 'day',
    'to', new.to_email,
    'subject', new.subject,
    'day', new.notice_date,
    'arrival_start', new.arrival_start,
    'arrival_end', new.arrival_end,
    'method', new.method
  ));
  return new;
end;
$$;
create trigger day_notices_log_event after insert on public.day_notices
  for each row execute function public.day_notices_log_event();

-- ---------- Access ----------------------------------------------------

alter table public.day_notices enable row level security;

create policy "Schedulers read day notices" on public.day_notices
  for select to authenticated using (public.has_role('admin', 'operations'));
-- Logged as the person sending it, for a booking that belongs to the ticket.
create policy "Schedulers log day notices" on public.day_notices
  for insert to authenticated
  with check (
    public.has_role('admin', 'operations')
    and sent_by = auth.uid()
    and (event_id is null or exists (select 1 from public.calendar_events e where e.id = event_id and e.ticket_id = day_notices.ticket_id))
  );

-- This project doesn't expose new tables to the API automatically. The log is never changed.
grant select, insert on public.day_notices to authenticated;
