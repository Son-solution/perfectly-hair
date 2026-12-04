-- =====================================================================================
-- ROLLBACK for 20261204140000_catalogue.sql
-- Manual only (rules: 20261204120000_foundation.down.sql). Deletes the catalogue, all
-- prices, the price history and employee assignments. Steps 1–2 stay intact.
-- WARNING: once appointments reference price versions (later steps) this must not be run.
-- Afterwards: npx supabase migration repair --status reverted 20261204140000 --remote=<url>
-- =====================================================================================
begin;

drop function if exists private.current_service_price(text, public.audience, uuid, public.hair_length);

drop table if exists public.employee_services;
-- the history table blocks DELETE/TRUNCATE by trigger; DROP is allowed
drop table if exists public.service_price_history;
drop table if exists public.service_prices;
drop table if exists public.services;
drop table if exists public.service_categories;

drop function if exists private.record_price_history();
drop function if exists private.guard_price_history();
drop function if exists private.guard_services();
drop function if exists private.guard_employee_services();

drop type if exists public.hair_length;
drop type if exists public.service_status;

commit;
