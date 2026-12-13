-- Per-person menu: an admin can hide modules from one person's menu
-- (e.g. a new admin who shouldn't see Sales yet). This is a menu choice, not
-- a security rule: what someone may read or change is still decided by their
-- role and the row-level security policies.

alter table public.profiles add column hidden_modules text[] not null default '{}';
comment on column public.profiles.hidden_modules is 'Module ids hidden from this person''s menu (set by an admin in Settings > Team).';

-- Only admins change roles, switch accounts on and off, or hide modules;
-- the last active admin can't be removed (so nobody gets locked out of Settings).
create or replace function public.profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.hidden_modules is distinct from old.hidden_modules
     and auth.uid() is not null and not public.has_role('admin') then
    raise exception 'Only an admin can change which modules someone sees' using errcode = 'insufficient_privilege';
  end if;
  if new.role is distinct from old.role or new.active is distinct from old.active then
    if auth.uid() is not null and not public.has_role('admin') then
      raise exception 'Only an admin can change roles or activate accounts' using errcode = 'insufficient_privilege';
    end if;
    if old.role = 'admin' and old.active and not (new.role = 'admin' and new.active)
       and not exists (select 1 from public.profiles where role = 'admin' and active and id <> old.id) then
      raise exception 'Keep at least one active admin' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

-- The team list now says what each person has hidden. The return shape
-- changes, so the function is dropped and made again.
drop function public.admin_team_list();
create function public.admin_team_list()
returns table (
  id uuid, email text, full_name text, phone text, role public.app_role, active boolean,
  invited_at timestamptz, confirmed_at timestamptz, last_sign_in_at timestamptz, hidden_modules text[]
)
language sql stable security definer set search_path = public, auth as $$
  select p.id, p.email, p.full_name, p.phone, p.role, p.active,
         u.invited_at, u.email_confirmed_at, u.last_sign_in_at, p.hidden_modules
  from public.profiles p
  left join auth.users u on u.id = p.id
  where public.has_role('admin')
  order by lower(coalesce(nullif(p.full_name, ''), p.email));
$$;
revoke execute on function public.admin_team_list() from public, anon;
grant execute on function public.admin_team_list() to authenticated;
