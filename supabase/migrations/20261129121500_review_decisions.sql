-- =====================================================================
-- Review queue (roadmap chunk R1)
--
--   review_decisions  one per time the office reviews a completed job:
--                     approve (ticket moves Review -> Invoicing) or send
--                     back to the tech (Review -> Onsite) with notes the
--                     tech reads on My Day. Also records which scope items
--                     the reviewer ticked as checked.
--
-- review_job(ticket, decision, notes, checked) is the only writer. A send
-- back needs notes. The decision is tied to the newest completion report.
-- =====================================================================

create table public.review_decisions (
  id           uuid primary key default gen_random_uuid(),
  ticket_id    uuid not null references public.tickets (id) on delete cascade,
  report_id    uuid references public.completion_reports (id) on delete set null,
  decision     text not null,
  notes        text not null default '',
  -- Keys of the scope items the reviewer checked.
  checked      text[] not null default '{}',
  decided_by   uuid references public.profiles (id) on delete set null,
  decided_at   timestamptz not null default now(),
  constraint review_decisions_decision check (decision in ('approved', 'sent_back')),
  constraint review_decisions_notes_short check (length(notes) <= 4000),
  constraint review_decisions_send_back_notes check (decision = 'approved' or btrim(notes) <> '')
);
comment on table public.review_decisions is 'Office review of a completed job: approved for invoicing, or sent back to the tech with notes.';
create index review_decisions_ticket_idx on public.review_decisions (ticket_id, decided_at desc);

-- ---------- Timeline --------------------------------------------------
do $$
declare
  def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
  where conname = 'ticket_events_kind' and conrelid = 'public.ticket_events'::regclass;
  if def is not null and position('''reviewed''' in def) = 0 then
    execute 'alter table public.ticket_events drop constraint ticket_events_kind';
    execute 'alter table public.ticket_events add constraint ticket_events_kind ' || replace(def, 'ARRAY[', 'ARRAY[''reviewed''::text, ');
  end if;
end;
$$;

-- ---------- Deciding --------------------------------------------------

create or replace function public.review_job(p_ticket uuid, p_decision text, p_notes text, p_checked text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.tickets;
  r public.app_role := public.current_app_role();
  notes_clean text := btrim(coalesce(p_notes, ''));
  target public.ticket_stage;
  rep uuid;
  did uuid := gen_random_uuid();
  actor uuid := auth.uid();
begin
  if p_decision not in ('approved', 'sent_back') then
    raise exception 'Pick approve or send back.' using errcode = 'check_violation';
  end if;
  if not public.can_see_ticket_id(p_ticket) then
    raise exception 'You can''t review this job.' using errcode = 'insufficient_privilege';
  end if;
  select * into t from public.tickets where id = p_ticket for update;
  if t.stage <> 'review' then
    raise exception 'Only a job in Review can be approved or sent back.' using errcode = 'check_violation';
  end if;
  target := case when p_decision = 'approved' then 'invoicing'::public.ticket_stage else 'onsite'::public.ticket_stage end;
  if r is null or not public.role_can_edit_stage(r, 'review') or not public.role_can_edit_stage(r, target) then
    raise exception 'Your role can''t make this decision.' using errcode = 'insufficient_privilege';
  end if;
  if p_decision = 'sent_back' and notes_clean = '' then
    raise exception 'Tell the tech what to fix in the notes.' using errcode = 'check_violation';
  end if;
  if length(notes_clean) > 4000 then
    raise exception 'The notes are too long (4,000 characters at most).' using errcode = 'check_violation';
  end if;

  select id into rep from public.completion_reports where ticket_id = p_ticket order by number desc limit 1;
  if actor is not null and not exists (select 1 from public.profiles where id = actor) then
    actor := null;
  end if;

  insert into public.review_decisions (id, ticket_id, report_id, decision, notes, checked, decided_by)
  values (did, p_ticket, rep, p_decision, notes_clean, coalesce(p_checked, '{}'), actor);

  update public.tickets set stage = target where id = p_ticket;

  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (p_ticket, actor, 'reviewed', jsonb_build_object('decision', p_decision, 'report', rep, 'notes', notes_clean));

  return jsonb_build_object('id', did);
end;
$$;

revoke execute on function public.review_job(uuid, text, text, text[]) from public;
grant execute on function public.review_job(uuid, text, text, text[]) to authenticated;

-- ---------- Access ----------------------------------------------------

alter table public.review_decisions enable row level security;
create policy "People see reviews on tickets they can see" on public.review_decisions
  for select to authenticated using (public.can_see_ticket_id(ticket_id));

-- Written only by review_job, so read-only here.
grant select on public.review_decisions to authenticated;
