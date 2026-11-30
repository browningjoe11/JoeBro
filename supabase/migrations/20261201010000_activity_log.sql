-- L3: full customer activity log.
-- The ticket timeline (ticket_events) already records stage moves, edits, notes,
-- emails, signing, onsite work, reviews and invoices. This adds what was missing:
--   * contact:  calls, texts, emails, visits and voicemails logged by hand (who, how, which way, when, what was said)
--   * estimate: each saved estimate version
--   * booking:  site visits and jobs booked, moved, confirmed or removed on the calendar
--   * photo:    before/after photos added or removed
-- plus indexes for the admin Activity log page (filter by user, type and date across all tickets).

-- ---------- Kinds -------------------------------------------------------
do $$
declare
  def text;
  k text;
begin
  foreach k in array array['contact', 'estimate', 'booking', 'photo'] loop
    select pg_get_constraintdef(oid) into def from pg_constraint
    where conname = 'ticket_events_kind' and conrelid = 'public.ticket_events'::regclass;
    if def is not null and position('''' || k || '''' in def) = 0 then
      execute 'alter table public.ticket_events drop constraint ticket_events_kind';
      execute 'alter table public.ticket_events add constraint ticket_events_kind ' || replace(def, 'ARRAY[', 'ARRAY[''' || k || '''::text, ');
    end if;
  end loop;
end;
$$;

-- A logged contact: {method, direction, summary, at?}. "at" is when it happened if logged later.
alter table public.ticket_events
  add constraint ticket_events_contact_shape check (
    kind <> 'contact' or (
      data ->> 'method' in ('call', 'text', 'email', 'in_person', 'voicemail')
      and data ->> 'direction' in ('outgoing', 'incoming')
      and length(trim(coalesce(data ->> 'summary', ''))) between 1 and 2000
      and (data -> 'at' is null or jsonb_typeof(data -> 'at') = 'string')
    )
  );

create index if not exists ticket_events_created_idx on public.ticket_events (created_at desc);
create index if not exists ticket_events_actor_idx on public.ticket_events (actor_id, created_at desc);
create index if not exists contact_changes_created_idx on public.contact_changes (created_at desc);

-- Anyone who can see a ticket can log a contact on it, as themselves.
create policy "Log customer contacts on tickets you may see" on public.ticket_events
  for insert to authenticated
  with check (kind = 'contact' and actor_id = auth.uid() and exists (select 1 from public.tickets t where t.id = ticket_id));

-- ---------- Who did it --------------------------------------------------
-- The signed-in person, when they have a profile (service jobs and the public signing page have none).
create or replace function public.activity_actor() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.profiles where id = auth.uid();
$$;

-- ---------- Saved estimate versions ------------------------------------
create or replace function public.estimate_versions_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  tid uuid;
begin
  select ticket_id into tid from public.estimates where id = new.estimate_id;
  if tid is null then
    return new;
  end if;
  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (
    tid,
    coalesce(public.activity_actor(), (select id from public.profiles where id = new.created_by)),
    'estimate',
    jsonb_build_object('action', 'version_saved', 'estimate', new.title, 'version', new.version, 'total', new.total, 'label', new.label)
  );
  return new;
end;
$$;
create trigger estimate_versions_log_event after insert on public.estimate_versions
  for each row execute function public.estimate_versions_log_event();

-- ---------- Calendar bookings ------------------------------------------
create or replace function public.log_booking(tid uuid, act text, e public.calendar_events, prev_start timestamptz)
returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Skip when the ticket is gone (deleting a ticket unlinks its bookings).
  if tid is null or not exists (select 1 from public.tickets where id = tid) then
    return;
  end if;
  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (
    tid,
    public.activity_actor(),
    'booking',
    jsonb_strip_nulls(jsonb_build_object(
      'action', act,
      'event_kind', e.kind::text,
      'title', e.title,
      'start', e.starts_at,
      'end', e.ends_at,
      'status', e.status::text,
      'crew', (select name from public.crews where id = e.crew_id),
      'from_start', prev_start
    ))
  );
end;
$$;

create or replace function public.calendar_events_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.log_booking(new.ticket_id, 'booked', new, null);
  elsif tg_op = 'DELETE' then
    perform public.log_booking(old.ticket_id, 'removed', old, null);
  elsif new.ticket_id is distinct from old.ticket_id then
    perform public.log_booking(old.ticket_id, 'removed', old, null);
    perform public.log_booking(new.ticket_id, 'booked', new, null);
  elsif new.status = 'confirmed' and old.status <> 'confirmed' then
    perform public.log_booking(new.ticket_id, 'confirmed', new, null);
  elsif new.starts_at is distinct from old.starts_at or new.ends_at is distinct from old.ends_at or new.crew_id is distinct from old.crew_id then
    -- "Optimize day" re-times a whole route at once; its saves set route_order, so they aren't logged as moves.
    if new.route_order is not null and new.route_order is distinct from old.route_order and new.crew_id is not distinct from old.crew_id then
      return new;
    end if;
    perform public.log_booking(new.ticket_id, 'moved', new, old.starts_at);
  end if;
  return coalesce(new, old);
end;
$$;
create trigger calendar_events_log_event after insert or update or delete on public.calendar_events
  for each row execute function public.calendar_events_log_event();

-- ---------- Photos -----------------------------------------------------
create or replace function public.ticket_photos_log_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p public.ticket_photos := coalesce(new, old);
begin
  if not exists (select 1 from public.tickets where id = p.ticket_id) then
    return p;
  end if;
  insert into public.ticket_events (ticket_id, actor_id, kind, data)
  values (
    p.ticket_id,
    coalesce(public.activity_actor(), case when tg_op = 'INSERT' then (select id from public.profiles where id = new.uploaded_by) end),
    'photo',
    jsonb_strip_nulls(jsonb_build_object('action', case when tg_op = 'INSERT' then 'added' else 'removed' end, 'tag', p.tag, 'caption', p.caption))
  );
  return p;
end;
$$;
create trigger ticket_photos_log_event after insert or delete on public.ticket_photos
  for each row execute function public.ticket_photos_log_event();

comment on table public.ticket_events is 'Activity log of everything that happened on a ticket, with who and when. Written by triggers, plus notes and logged customer contacts from the app.';
