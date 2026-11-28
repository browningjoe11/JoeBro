-- O4 route optimizing and arrival windows. "Optimize day" on the job map puts a
-- crew's bookings in the best driving order, re-times them (next start = the
-- job before's end + the drive) and saves, on each booking, its place in the
-- route, the drive from the stop before and the customer's arrival window.

alter table public.calendar_events
  add column route_order smallint,
  add column drive_minutes integer,
  add column arrival_start timestamptz,
  add column arrival_end timestamptz,
  add constraint calendar_events_route_order_positive check (route_order is null or route_order >= 1),
  add constraint calendar_events_drive_minutes_valid check (drive_minutes is null or drive_minutes between 0 and 1440),
  add constraint calendar_events_arrival_window_valid check (
    (arrival_start is null and arrival_end is null)
    or (arrival_start is not null and arrival_end is not null and arrival_end > arrival_start)
  );

comment on column public.calendar_events.route_order is 'Stop number in the crew''s optimized route for the day (1 = first). Null until the day is optimized.';
comment on column public.calendar_events.drive_minutes is 'Planned drive from the stop before (or the shop) in minutes, from route optimizing.';
comment on column public.calendar_events.arrival_start is 'Start of the arrival window given to the customer (2 to 4 hours wide).';
comment on column public.calendar_events.arrival_end is 'End of the arrival window given to the customer.';

-- A booking moved by hand so that it no longer starts inside its arrival
-- window, or handed to another crew, no longer fits the route it was planned
-- in. Its route details are cleared until the day is optimized again.
create or replace function public.calendar_events_reset_route()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.arrival_start is not null and (new.starts_at < new.arrival_start or new.starts_at >= new.arrival_end))
     or (new.crew_id is distinct from old.crew_id
         and (new.route_order, new.arrival_start, new.arrival_end, new.drive_minutes)
             is not distinct from (old.route_order, old.arrival_start, old.arrival_end, old.drive_minutes)) then
    new.route_order := null;
    new.drive_minutes := null;
    new.arrival_start := null;
    new.arrival_end := null;
  end if;
  return new;
end;
$$;

comment on function public.calendar_events_reset_route() is
  'Clears a booking''s route order and arrival window when it is moved by hand.';

create trigger calendar_events_reset_route before update on public.calendar_events
  for each row execute function public.calendar_events_reset_route();
