-- =====================================================================
-- Invoice due email (roadmap chunk I2)
--
-- Emails the customer their invoice (I1) as a PDF, with the amount due,
-- the due date and a short thank-you, from an editable template:
--
--   email_templates  a new kind, 'invoice', with its own main template.
--                    Kinds are a shape check (email_templates_kind_shape,
--                    S9), so no constraint changes.
--   invoice_emails   every invoice email: to whom, which invoice, the
--                    amount due and due date at the time, and whether it
--                    went out through the app or from someone's own email
--                    app. Each row adds an 'invoice' entry (action
--                    'emailed') to the ticket's timeline.
--
-- Who can do what:
--   admin, reviewer            email open invoices (the roles that make
--                              invoices); the log is never changed
--   sales, operations          read the log
--   technician                 nothing (they don't see invoices)
-- =====================================================================

insert into public.email_templates (kind, name, subject, body, is_default)
select
  'invoice',
  'Invoice',
  'Invoice {{invoice_number}} from {{company_name}}: {{job_title}}',
  E'Hi {{customer_first_name}},\n\nThank you for choosing {{company_name}} for your {{job_title}} at {{property}}. We enjoyed working with you, and we hope you love how it turned out.\n\nHere is a quick recap of the work we did:\n{{work_done}}\n\nYour invoice {{invoice_number}} is attached as a PDF. The amount due is {{amount_due}}, due by {{due_date}}.\n\nIf you have any questions about the invoice or the work, just reply to this email or call us at {{company_phone}}.\n\nThanks again for your business,\n{{sender_first_name}}',
  true
where not exists (select 1 from public.email_templates where kind = 'invoice' and is_default);

-- ---------- Invoice email log -----------------------------------------

create table public.invoice_emails (
  id              uuid primary key default gen_random_uuid(),
  invoice_id      uuid not null references public.invoices (id) on delete cascade,
  ticket_id       uuid not null references public.tickets (id) on delete cascade,
  invoice_number  integer not null,
  amount_due      numeric(12, 2) not null,
  due_on          date not null,
  to_email        text not null,
  subject         text not null,
  body            text not null,
  method          text not null default 'sent',
  provider_id     text,
  sent_by         uuid references public.profiles (id) on delete set null default auth.uid(),
  sent_at         timestamptz not null default now(),
  constraint invoice_emails_method check (method in ('sent', 'manual')),
  constraint invoice_emails_to_shape check (to_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  constraint invoice_emails_amount check (amount_due >= 0)
);
comment on table public.invoice_emails is 'Log of invoice emails: sent through the app (method sent) or from someone''s own email app (manual).';

create index invoice_emails_invoice_idx on public.invoice_emails (invoice_id, sent_at desc);
create index invoice_emails_ticket_idx on public.invoice_emails (ticket_id, sent_at desc);

create or replace function public.invoice_emails_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := new.sent_by;
begin
  if actor is not null and not exists (select 1 from public.profiles where id = actor) then
    actor := null;
  end if;
  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (new.ticket_id, actor, 'invoice', jsonb_build_object(
    'action', 'emailed',
    'invoice', new.invoice_id,
    'number', new.invoice_number,
    'amount_due', new.amount_due,
    'due_on', new.due_on,
    'to', new.to_email,
    'subject', new.subject,
    'method', new.method
  ));
  return new;
end;
$$;
create trigger invoice_emails_log_event after insert on public.invoice_emails
  for each row execute function public.invoice_emails_log_event();

-- ---------- Access ----------------------------------------------------

alter table public.invoice_emails enable row level security;

create policy "Office reads invoice emails" on public.invoice_emails
  for select to authenticated
  using (public.has_role('admin', 'reviewer', 'sales', 'operations') and public.can_see_ticket_id(ticket_id));
-- Logged as the person sending it, for an open invoice on this ticket with this number.
create policy "Billing logs invoice emails" on public.invoice_emails
  for insert to authenticated
  with check (
    public.has_role('admin', 'reviewer')
    and sent_by = auth.uid()
    and exists (
      select 1 from public.invoices i
      where i.id = invoice_id
        and i.ticket_id = invoice_emails.ticket_id
        and i.number = invoice_emails.invoice_number
        and i.status = 'open'
    )
  );

-- This project doesn't expose new tables to the API automatically.
-- The log is never changed or deleted.
grant select, insert on public.invoice_emails to authenticated;
