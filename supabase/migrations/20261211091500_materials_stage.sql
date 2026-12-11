-- New ticket stage "Materials" between Signed and Scheduling (Joe, 2026-12-11).
-- On its own file: a new enum value can't be used in the transaction that adds it.
alter type public.ticket_stage add value if not exists 'materials' after 'signed';
