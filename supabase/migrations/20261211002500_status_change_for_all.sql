-- Status change for everyone (Joe, 2026-12-10: "for now, just make the status
-- selectable to all"). admin_set_stage keeps its name and its skip of the move
-- rules, but any active user who can see the ticket may call it now, not only admins.
-- To go back to admins only, put the has_role('admin') check back.

create or replace function public.admin_set_stage(ticket uuid, target public.ticket_stage, reason text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  row_t public.tickets;
  cur public.ticket_stage;
  why text := nullif(trim(coalesce(reason, '')), '');
begin
  if public.current_app_role() is null then
    raise exception 'Sign in with an active account to change a ticket''s status.' using errcode = 'insufficient_privilege';
  end if;
  select * into row_t from public.tickets t where t.id = ticket for update;
  if not found or not public.can_see_ticket(row_t) then
    raise exception 'That ticket no longer exists.' using errcode = 'no_data_found';
  end if;
  cur := row_t.stage;
  if cur = target then
    raise exception 'The ticket is already at that status.' using errcode = 'check_violation';
  end if;
  if target = 'lost' and why is null then
    raise exception 'Say why the job was lost.' using errcode = 'check_violation';
  end if;

  perform set_config('joebros.stage_override', 'on', true);
  perform set_config('joebros.stage_override_reason', coalesce(why, ''), true);
  update public.tickets
     set stage = target,
         lost_reason = case when target = 'lost' then why else lost_reason end
   where id = ticket;
  perform set_config('joebros.stage_override', '', true);
  perform set_config('joebros.stage_override_reason', '', true);
end;
$$;
