-- =====================================================================
-- Rename the company from Joebros Contracting Services to Rays FIXITOL.
-- New defaults, and the saved company profile is updated only where it
-- still holds the old default wording (anything an admin typed is kept).
-- =====================================================================

alter table public.company_settings
  alter column name set default 'Rays FIXITOL',
  alter column invoice_terms set default
    'Payment is due by the date shown above.' || E'\n' ||
    'We accept checks made out to Rays FIXITOL, cash and bank transfer.' || E'\n' ||
    'Please write the invoice number on your check. Thank you for your business.';

update public.company_settings
   set name = 'Rays FIXITOL'
 where name = 'Joebros Contracting Services';

update public.company_settings
   set invoice_terms = replace(invoice_terms,
         'checks made out to Joebros Contracting Services',
         'checks made out to Rays FIXITOL')
 where invoice_terms like '%checks made out to Joebros Contracting Services%';
