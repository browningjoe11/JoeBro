-- =====================================================================
-- Send from your own Gmail
--
--   mail_accounts   one connected mailbox per login. Today that is a
--                   Google account connected with "Sign in with Google"
--                   for the gmail.send permission only. Estimate emails,
--                   site visit confirmations and day notices then go out
--                   from that person's own Gmail (and land in its Sent
--                   folder) instead of the shared Resend address.
--
-- The Google refresh token is stored encrypted (AES-GCM) by the
-- google-mail edge function with a key (MAIL_TOKEN_KEY) that exists only
-- in the edge function secrets, so the database never holds anything that
-- can send mail on its own.
--
-- Who can do what:
--   everyone signed in and switched on   reads, connects and removes their own
--   admin                                also sees who has connected (not the token)
-- =====================================================================

create table public.mail_accounts (
  profile_id     uuid primary key references public.profiles (id) on delete cascade,
  provider       text not null default 'google',
  email          text not null,
  token_cipher   text not null,
  scopes         text not null default '',
  connected_at   timestamptz not null default now(),
  last_used_at   timestamptz,
  last_error     text,
  constraint mail_accounts_provider check (provider in ('google')),
  constraint mail_accounts_email_shape check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  constraint mail_accounts_cipher_shape check (token_cipher ~ '^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$')
);
comment on table public.mail_accounts is 'The mailbox each login sends customer emails from (Gmail via Google sign-in). The token is encrypted with a key held only by the edge functions.';

alter table public.mail_accounts enable row level security;

create policy "People read their own mailbox, admins see all" on public.mail_accounts
  for select to authenticated
  using (public.current_app_role() is not null and (profile_id = auth.uid() or public.has_role('admin')));
create policy "People connect their own mailbox" on public.mail_accounts
  for insert to authenticated
  with check (public.current_app_role() is not null and profile_id = auth.uid());
create policy "People update their own mailbox" on public.mail_accounts
  for update to authenticated
  using (public.current_app_role() is not null and profile_id = auth.uid())
  with check (public.current_app_role() is not null and profile_id = auth.uid());
create policy "People remove their own mailbox, admins remove any" on public.mail_accounts
  for delete to authenticated
  using (profile_id = auth.uid() or public.has_role('admin'));

-- This project doesn't expose new tables to the API automatically.
-- Admins see who is connected, but only the owner reads the (encrypted) token.
grant select (profile_id, provider, email, scopes, connected_at, last_used_at, last_error) on public.mail_accounts to authenticated;
grant insert, update, delete on public.mail_accounts to authenticated;

-- The owner's own row, token included, for the edge functions that send as them.
create or replace function public.my_mail_account() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('email', email, 'tokenCipher', token_cipher, 'provider', provider)
  from public.mail_accounts
  where profile_id = auth.uid() and public.current_app_role() is not null;
$$;
revoke execute on function public.my_mail_account() from public;
grant execute on function public.my_mail_account() to authenticated;

-- After a customer signs, their signed copy goes out from the mailbox of the
-- person who sent them the signing link, when that person has connected one.
-- The signing token is the key, as for signed_copy_for_email, and it only
-- works for 15 minutes after signing; the token cipher is useless without
-- the edge functions' key anyway.
create or replace function public.signing_sender_mailbox(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('email', m.email, 'tokenCipher', m.token_cipher, 'provider', m.provider)
  from public.signing_requests r
  join public.mail_accounts m on m.profile_id = r.created_by
  where r.token = p_token and length(coalesce(p_token, '')) >= 32 and r.status = 'signed'
    and r.signed_at > now() - interval '15 minutes';
$$;
revoke execute on function public.signing_sender_mailbox(text) from public;
grant execute on function public.signing_sender_mailbox(text) to anon, authenticated;
