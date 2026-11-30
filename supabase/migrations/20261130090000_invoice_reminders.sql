-- =====================================================================
-- Payment reminders (roadmap chunk I3)
--
-- A polite reminder for an unpaid invoice (I1), with the balance and how
-- many days past due it is. Built on the invoice email (I2):
--
--   email_templates  a new kind, 'invoice_reminder', with its own main
--                    template (kinds are a shape check, so no constraint
--                    changes).
--   invoice_emails   gains kind ('invoice' or 'reminder') and
--                    days_past_due. A reminder needs a balance; the days
--                    past due are worked out here from the due date (in
--                    Delaware time), never taken from the browser. Each
--                    reminder adds an 'invoice' entry with action
--                    'reminded' to the ticket's timeline.
--
-- Who can do what is unchanged from I2: admin and reviewer send (open
-- invoices only), sales and operations read the log, techs see nothing.
-- =====================================================================

insert into public.email_templates (kind, name, subject, body, is_default)
select
  'invoice_reminder',
  'Payment reminder',
  'Reminder: invoice {{invoice_number}} from {{company_name}}',
  E'Hi {{customer_first_name}},\n\nI hope you''re enjoying your {{job_title}} at {{property}}. This is a friendly reminder that invoice {{invoice_number}} {{due_status}}, and there is a balance of {{amount_due}} left on it.\n\nI''ve attached the invoice again as a PDF for easy reference. If you''ve already sent payment, thank you, and please ignore this note.\n\nIf you have any questions, or if something isn''t right, just reply to this email or call us at {{company_phone}}. We''re happy to help.\n\nThank you,\n{{sender_first_name}}',
  true
where not exists (select 1 from public.email_templates where kind = 'invoice_reminder' and is_default);

alter table public.invoice_emails
  add column kind text not null default 'invoice',
  add column days_past_due integer,
  add constraint invoice_emails_kind check (kind in ('invoice', 'reminder')),
  add constraint invoice_emails_reminder_balance check (kind <> 'reminder' or amount_due > 0);

comment on column public.invoice_emails.kind is 'invoice: the invoice itself (I2). reminder: a payment reminder (I3).';
comment on column public.invoice_emails.days_past_due is 'Reminders only: days between the due date and the day it went out (Delaware time), 0 when not yet due.';

-- Days past due come from the due date, not from the sender.
create or replace function public.invoice_emails_days_past_due() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.kind = 'reminder' then
    new.days_past_due := greatest(0, (now() at time zone 'America/New_York')::date - new.due_on);
  else
    new.days_past_due := null;
  end if;
  return new;
end;
$$;
create trigger invoice_emails_days_past_due before insert on public.invoice_emails
  for each row execute function public.invoice_emails_days_past_due();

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
    'action', case when new.kind = 'reminder' then 'reminded' else 'emailed' end,
    'invoice', new.invoice_id,
    'number', new.invoice_number,
    'amount_due', new.amount_due,
    'due_on', new.due_on,
    'days_past_due', new.days_past_due,
    'to', new.to_email,
    'subject', new.subject,
    'method', new.method
  ));
  return new;
end;
$$;
