-- =====================================================================
-- Estimate emails (roadmap chunk S6)
--
--   email_templates   the wording of customer emails, with {{merge_fields}}
--                     the app fills in per customer (first name, property,
--                     scope of work, price...). One main template per kind,
--                     plus optional ones for a trade (e.g. Roofing).
--   estimate_emails   every estimate email sent: to whom, which version,
--                     the subject and text, and whether it went out through
--                     the app or was sent from someone's own email app and
--                     marked as sent. Each row adds an entry to the ticket's
--                     timeline.
--
-- Who can do what:
--   active users         read templates
--   admin                add and change templates
--   admin, sales         read and add estimate emails (never changed after)
-- =====================================================================

create table public.email_templates (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null default 'estimate',
  name        text not null,
  trade       text,
  subject     text not null,
  body        text not null,
  is_default  boolean not null default false,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint email_templates_kind check (kind in ('estimate')),
  constraint email_templates_name_present check (length(btrim(name)) > 0),
  constraint email_templates_subject_present check (length(btrim(subject)) between 1 and 200),
  constraint email_templates_body_present check (length(btrim(body)) > 0),
  constraint email_templates_default_live check (not is_default or (active and trade is null))
);
comment on table public.email_templates is 'Customer email wording with {{merge_fields}}; one main template per kind, optional ones per trade.';

create unique index email_templates_one_default on public.email_templates (kind) where is_default;
create unique index email_templates_one_per_trade on public.email_templates (kind, lower(trade)) where trade is not null and active;

create trigger email_templates_updated_at before update on public.email_templates
  for each row execute function public.set_updated_at();

insert into public.email_templates (kind, name, subject, body, is_default) values (
  'estimate',
  'Estimate (any job)',
  'Your {{estimate_title}} estimate from {{company_name}}',
  E'Hi {{customer_first_name}},\n\nThank you for having us out to {{property}}. Your estimate for the {{estimate_title}} is attached as a PDF.\n\nHere is the work we''d do:\n{{scope}}\n\nThe total comes to {{total}}, and this price holds until {{valid_until}}.\n\nIf you have questions or want to change anything, just reply to this email or call us at {{company_phone}}. When you''re ready to go ahead, reply and let us know and we''ll get you on the schedule.\n\nThank you,\n{{sender_first_name}}',
  true
);

create table public.estimate_emails (
  id           uuid primary key default gen_random_uuid(),
  ticket_id    uuid not null references public.tickets (id) on delete cascade,
  estimate_id  uuid not null references public.estimates (id) on delete cascade,
  version      integer not null,
  to_email     text not null,
  subject      text not null,
  body         text not null,
  total        numeric(12, 2) not null,
  method       text not null default 'sent',
  provider_id  text,
  sent_by      uuid references public.profiles (id) on delete set null default auth.uid(),
  sent_at      timestamptz not null default now(),
  constraint estimate_emails_method check (method in ('sent', 'manual')),
  constraint estimate_emails_to_shape check (to_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  constraint estimate_emails_version_positive check (version > 0)
);
comment on table public.estimate_emails is 'Log of estimate emails: sent through the app (method sent) or from someone''s own email app (manual).';

create index estimate_emails_ticket_idx on public.estimate_emails (ticket_id, sent_at desc);
create index estimate_emails_estimate_idx on public.estimate_emails (estimate_id, sent_at desc);

-- ---------- Ticket timeline -------------------------------------------

alter table public.ticket_events drop constraint ticket_events_kind;
alter table public.ticket_events
  add constraint ticket_events_kind check (kind in ('created', 'stage_changed', 'updated', 'note', 'email'));

create or replace function public.estimate_emails_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := new.sent_by;
  est_title text;
begin
  if actor is not null and not exists (select 1 from public.profiles where id = actor) then
    actor := null;
  end if;
  select title into est_title from public.estimates where id = new.estimate_id;
  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (new.ticket_id, actor, 'email', jsonb_build_object(
    'to', new.to_email,
    'subject', new.subject,
    'estimate', coalesce(est_title, ''),
    'version', new.version,
    'total', new.total,
    'method', new.method
  ));
  return new;
end;
$$;
create trigger estimate_emails_log_event after insert on public.estimate_emails
  for each row execute function public.estimate_emails_log_event();

-- ---------- Access ----------------------------------------------------

alter table public.email_templates enable row level security;
alter table public.estimate_emails enable row level security;

create policy "Active users read email templates" on public.email_templates
  for select to authenticated using (public.current_app_role() is not null);
create policy "Admins add email templates" on public.email_templates
  for insert to authenticated with check (public.has_role('admin'));
create policy "Admins change email templates" on public.email_templates
  for update to authenticated using (public.has_role('admin')) with check (public.has_role('admin'));

create policy "Sales and admins read estimate emails" on public.estimate_emails
  for select to authenticated using (public.has_role('admin', 'sales'));
-- The email must match its estimate and ticket, and be logged as the person sending it.
create policy "Sales and admins log estimate emails" on public.estimate_emails
  for insert to authenticated
  with check (
    public.has_role('admin', 'sales')
    and sent_by = auth.uid()
    and exists (select 1 from public.estimates e where e.id = estimate_id and e.ticket_id = estimate_emails.ticket_id)
  );

-- This project doesn't expose new tables to the API automatically.
-- Templates are retired (active = false), not deleted; the email log is never changed.
grant select, insert, update on public.email_templates to authenticated;
grant select, insert on public.estimate_emails to authenticated;
