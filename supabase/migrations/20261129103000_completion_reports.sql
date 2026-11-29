-- =====================================================================
-- Completion reports (roadmap chunk M4)
--
--   completion_reports  one per time a job is marked complete (a job sent
--                       back from Review and finished again gets a second
--                       one): the scope items with which ones were done,
--                       the scope notes, the tech's notes, the before and
--                       after photos on the ticket at that moment, who and
--                       when.
--
-- job_scope(ticket) builds the checklist: the lines of the signed estimate
-- version (else the newest saved version, else the newest draft), then the
-- approved onsite upsells. It gives names and quantities only, never prices,
-- so a tech's phone can read it.
--
-- complete_job(ticket, done keys, notes) is the only way to write a report.
-- It rebuilds the scope on the server (so the checklist can't be made up),
-- records which items were done, snapshots the photos, moves the ticket to
-- Review (through Onsite when it was still Scheduled) and logs a
-- 'completed' event. Moving Onsite -> Review any other way is refused, so
-- "Mark job complete" always leaves a report behind.
-- =====================================================================

create table public.completion_reports (
  id            uuid primary key default gen_random_uuid(),
  ticket_id     uuid not null references public.tickets (id) on delete cascade,
  -- 1 for the first completion, 2 after a send-back, ...
  number        integer not null,
  -- Where the checklist came from, e.g. "Deck rebuild, version 2".
  source        text not null default '',
  -- [{key, text, detail, source: 'estimate' | 'upsell', done}]
  scope         jsonb not null,
  -- The customer-facing scope words (estimate notes, else the ticket's scope).
  scope_notes   text not null default '',
  notes         text not null default '',
  -- [{id, tag}] of ticket_photos at completion.
  photos        jsonb not null default '[]'::jsonb,
  completed_by  uuid references public.profiles (id) on delete set null,
  completed_at  timestamptz not null default now(),
  constraint completion_reports_number unique (ticket_id, number),
  constraint completion_reports_scope_shape check (jsonb_typeof(scope) = 'array'),
  constraint completion_reports_photos_shape check (jsonb_typeof(photos) = 'array'),
  constraint completion_reports_notes_short check (length(notes) <= 4000)
);
comment on table public.completion_reports is 'The tech''s report when a job is marked complete: scope items checked off, notes, before/after photos.';
create index completion_reports_ticket_idx on public.completion_reports (ticket_id, number desc);

-- ---------- Timeline --------------------------------------------------
do $$
declare
  def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
  where conname = 'ticket_events_kind' and conrelid = 'public.ticket_events'::regclass;
  if def is not null and position('''completed''' in def) = 0 then
    execute 'alter table public.ticket_events drop constraint ticket_events_kind';
    execute 'alter table public.ticket_events add constraint ticket_events_kind ' || replace(def, 'ARRAY[', 'ARRAY[''completed''::text, ');
  end if;
end;
$$;

-- ---------- Scope -----------------------------------------------------

-- "12 hr", "3.5 ea", "" when the quantity is missing.
create or replace function public.scope_quantity(q jsonb, unit text) returns text
language sql immutable set search_path = public as $$
  select case
    when jsonb_typeof(q) = 'number' then btrim(trim_scale((q::text)::numeric)::text || ' ' || coalesce(unit, ''))
    else ''
  end;
$$;

create or replace function public.job_scope(p_ticket uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  est uuid;
  ver integer;
  v_lines jsonb;
  v_notes text;
  v_title text;
  v_source text := '';
  items jsonb;
  ticket_scope text;
begin
  if not public.can_see_ticket_id(p_ticket) then
    raise exception 'You can''t open this job.' using errcode = 'insufficient_privilege';
  end if;
  select coalesce(scope, '') into ticket_scope from public.tickets where id = p_ticket;

  -- The version the customer signed...
  select r.estimate_id, r.version into est, ver from public.signing_requests r
  where r.ticket_id = p_ticket and r.status = 'signed'
  order by r.signed_at desc limit 1;
  if est is not null then
    select v.lines, v.notes, v.title into v_lines, v_notes, v_title
    from public.estimate_versions v where v.estimate_id = est and v.version = ver;
  end if;
  -- ...else the newest saved version...
  if v_lines is null then
    select v.lines, v.notes, v.title, v.version into v_lines, v_notes, v_title, ver
    from public.estimate_versions v join public.estimates e on e.id = v.estimate_id
    where e.ticket_id = p_ticket order by v.created_at desc, v.version desc limit 1;
  end if;
  -- ...else the newest draft.
  if v_lines is null then
    ver := null;
    select e.lines, e.notes, e.title into v_lines, v_notes, v_title
    from public.estimates e where e.ticket_id = p_ticket order by e.updated_at desc limit 1;
  end if;
  if v_lines is not null then
    v_source := coalesce(nullif(btrim(v_title), ''), 'Estimate') || case when ver is not null then ', version ' || ver else ', draft' end;
  end if;

  select coalesce(jsonb_agg(x order by sec, ord), '[]'::jsonb) into items from (
    select s.sec, l.ord, jsonb_build_object(
      'key', s.name || ':' || coalesce(nullif(l.v ->> 'id', ''), l.ord::text),
      'text', coalesce(nullif(btrim(l.v ->> 'name'), ''), 'Unnamed line'),
      'detail', public.scope_quantity(l.v -> 'quantity', l.v ->> 'unit'),
      'source', 'estimate') as x
    from (values (1, 'labor'), (2, 'materials'), (3, 'adders')) as s(sec, name)
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(v_lines -> s.name) = 'array' then v_lines -> s.name else '[]'::jsonb end
    ) with ordinality as l(v, ord)
    union all
    select 4, row_number() over (order by u.created_at, u.id), jsonb_build_object(
      'key', 'upsell:' || u.id::text,
      'text', u.name,
      'detail', public.scope_quantity(to_jsonb(u.quantity), u.unit),
      'source', 'upsell')
    from public.ticket_upsells u where u.ticket_id = p_ticket and u.status = 'approved'
  ) q;

  return jsonb_build_object(
    'source', v_source,
    'notes', coalesce(nullif(btrim(v_notes), ''), ticket_scope),
    'items', items);
end;
$$;

revoke execute on function public.job_scope(uuid) from public;
grant execute on function public.job_scope(uuid) to authenticated;

-- ---------- Completing ------------------------------------------------

create or replace function public.complete_job(p_ticket uuid, p_done text[], p_notes text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.tickets;
  r public.app_role := public.current_app_role();
  notes_clean text := btrim(coalesce(p_notes, ''));
  done_keys text[] := coalesce(p_done, '{}');
  js jsonb;
  items jsonb;
  item_count integer;
  done_count integer;
  pics jsonb;
  before_count integer;
  after_count integer;
  n integer;
  rid uuid := gen_random_uuid();
  actor uuid := auth.uid();
begin
  if not public.can_see_ticket_id(p_ticket) then
    raise exception 'You can''t complete this job.' using errcode = 'insufficient_privilege';
  end if;
  select * into t from public.tickets where id = p_ticket for update;
  if t.stage not in ('scheduled', 'onsite') then
    raise exception 'Only a scheduled or onsite job can be marked complete.' using errcode = 'check_violation';
  end if;
  if r is null or not public.role_can_edit_stage(r, t.stage) or not public.role_can_edit_stage(r, 'review') then
    raise exception 'Your role can''t mark this job complete.' using errcode = 'insufficient_privilege';
  end if;
  if length(notes_clean) > 4000 then
    raise exception 'The notes are too long (4,000 characters at most).' using errcode = 'check_violation';
  end if;

  js := public.job_scope(p_ticket);
  select coalesce(jsonb_agg(i || jsonb_build_object('done', (i ->> 'key') = any (done_keys)) order by o), '[]'::jsonb)
  into items from jsonb_array_elements(js -> 'items') with ordinality as s(i, o);

  if exists (
    select 1 from unnest(done_keys) d
    where not exists (select 1 from jsonb_array_elements(items) i where i ->> 'key' = d)
  ) then
    raise exception 'The scope changed while you were working. Refresh and try again.' using errcode = 'check_violation';
  end if;

  item_count := jsonb_array_length(items);
  select count(*) into done_count from jsonb_array_elements(items) i where (i ->> 'done')::boolean;
  if item_count = 0 and notes_clean = '' then
    raise exception 'Write what was done in the notes.' using errcode = 'check_violation';
  end if;
  if done_count < item_count and notes_clean = '' then
    raise exception 'Say in the notes why some scope items weren''t done.' using errcode = 'check_violation';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'tag', p.tag) order by p.created_at, p.id), '[]'::jsonb),
         count(*) filter (where p.tag = 'before'), count(*) filter (where p.tag = 'after')
  into pics, before_count, after_count
  from public.ticket_photos p where p.ticket_id = p_ticket;

  select coalesce(max(number), 0) + 1 into n from public.completion_reports where ticket_id = p_ticket;
  if actor is not null and not exists (select 1 from public.profiles where id = actor) then
    actor := null;
  end if;

  insert into public.completion_reports (id, ticket_id, number, source, scope, scope_notes, notes, photos, completed_by)
  values (rid, p_ticket, n, js ->> 'source', items, coalesce(js ->> 'notes', ''), notes_clean, pics, actor);

  if t.stage = 'scheduled' then
    update public.tickets set stage = 'onsite' where id = p_ticket;
  end if;
  update public.tickets set stage = 'review' where id = p_ticket;

  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (p_ticket, actor, 'completed', jsonb_build_object(
    'report', rid, 'number', n, 'done', done_count, 'total', item_count,
    'before', before_count, 'after', after_count));

  return jsonb_build_object('id', rid, 'number', n);
end;
$$;

revoke execute on function public.complete_job(uuid, text[], text) from public;
grant execute on function public.complete_job(uuid, text[], text) to authenticated;

-- "Mark job complete" must leave a report: Onsite -> Review needs one made
-- since the ticket went Onsite (complete_job writes it just before moving).
create or replace function public.tickets_need_report() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.stage = 'onsite' and new.stage = 'review' and not exists (
    select 1 from public.completion_reports c
    where c.ticket_id = new.id and c.completed_at >= old.stage_changed_at
  ) then
    raise exception 'Mark the job complete with its completion report.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger tickets_need_report before update of stage on public.tickets
  for each row execute function public.tickets_need_report();

-- ---------- Access ----------------------------------------------------

alter table public.completion_reports enable row level security;
create policy "People see reports on tickets they can see" on public.completion_reports
  for select to authenticated using (public.can_see_ticket_id(ticket_id));

-- This project doesn't expose new tables to the API automatically.
-- Reports are written only by complete_job, so they're read-only here.
grant select on public.completion_reports to authenticated;
