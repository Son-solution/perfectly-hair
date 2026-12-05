#!/usr/bin/env node
/**
 * Synthetic data for a DEVELOPMENT database only (never production, never a restore target).
 * Fictional people with reserved example domains – no real data. Reference data (settings,
 * catalogue, holidays …) already comes from the migrations.
 *   PH_CONFIRM_TARGET=<dev project id> node --env-file=.env.development.local supabase/scripts/seed-synthetic.mjs
 */
import { sql } from "./lib/db.mjs";
import { assertTarget } from "./lib/target-guard.mjs";

let target;
try { target = await assertTarget({ tool: "seed", mode: "seed", sql }); } catch { process.exit(3); }
await sql(`do $$
begin
  if (select environment from private.environment) is distinct from 'development' or (select project_ref from private.environment) <> '${target.ref}' then
    raise exception 'PRODUCTION_GUARD (seed): only development databases receive synthetic data';
  end if;
  insert into public.employees (first_name, last_name, email, position, employment_type, audiences)
  values ('Mara', 'Beispiel', 'mara.beispiel@example.invalid', 'Friseurin', 'vollzeit', '{damen,kinder}'),
         ('Jonas', 'Muster', 'jonas.muster@example.invalid', 'Friseur', 'teilzeit', '{herren}')
  on conflict do nothing;
  insert into public.customers (first_name, last_name, phone_display, email, audience, source, legal_basis)
  values ('Erika', 'Testkundin', '0611 0000001', 'erika@example.invalid', 'damen', 'telefon', 'vertragsanbahnung'),
         ('Max', 'Testkunde', '0611 0000002', 'max@example.invalid', 'herren', 'vor_ort', 'vertragsanbahnung');
end $$`);
console.log("synthetic development data inserted (2 employees, 2 customers; accounts are created by invitation in the dev app)");
