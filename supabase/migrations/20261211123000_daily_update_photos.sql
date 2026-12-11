-- Daily update photos.
--
-- Jobs that run more than one day need photos of each day's progress, not just before and
-- after. A third photo tag, 'progress' ("Daily update" in the app), joins 'before' and
-- 'after'. The app groups them by the day they were taken (Delaware time). Nothing else
-- changes: complete_job already snapshots every photo on the ticket, and the photo timeline
-- trigger logs whatever tag a photo has.

alter table public.ticket_photos drop constraint ticket_photos_tag;
alter table public.ticket_photos add constraint ticket_photos_tag check (tag in ('before', 'progress', 'after'));

comment on table public.ticket_photos is 'Before, daily update (tag progress) and after photos on a ticket. The files are in the private Storage bucket ticket-photos.';
