-- Read-only catalog snapshot used by trial-migration.mjs (rollback rehearsal): schemas, extensions,
-- default ACLs, relations (RLS + ACL), functions (definition + ACL), event triggers, auth triggers, policies, roles.
with s as (
  select 1 o, 'schema' section, n.nspname name, jsonb_build_object('owner', pg_get_userbyid(n.nspowner), 'acl', n.nspacl::text[]) detail
    from pg_namespace n where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  union all
  select 2, 'extension', e.extname, jsonb_build_object('schema', e.extnamespace::regnamespace::text, 'version', e.extversion) from pg_extension e
  union all
  select 3, 'default_acl', pg_get_userbyid(d.defaclrole) || ' / ' || coalesce(d.defaclnamespace::regnamespace::text, '(global)') || ' / ' || d.defaclobjtype::text,
         jsonb_build_object('acl', d.defaclacl::text[]) from pg_default_acl d
  union all
  select 4, 'relation', c.oid::regclass::text, jsonb_build_object('kind', c.relkind::text, 'rls', c.relrowsecurity, 'acl', c.relacl::text[])
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private', 'audit', 'supabase_migrations') and c.relkind in ('r','v','m','p','S')
  union all
  select 5, 'function', p.oid::regprocedure::text, jsonb_build_object('owner', pg_get_userbyid(p.proowner), 'security_definer', p.prosecdef, 'config', p.proconfig, 'acl', p.proacl::text[], 'definition', pg_get_functiondef(p.oid))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private', 'audit') and p.prokind = 'f'
  union all
  select 6, 'event_trigger', evtname, jsonb_build_object('event', evtevent, 'function', evtfoid::regproc::text, 'enabled', evtenabled::text, 'owner', pg_get_userbyid(evtowner)) from pg_event_trigger
  union all
  select 7, 'trigger_on_auth', t.tgname, jsonb_build_object('table', t.tgrelid::regclass::text, 'function', t.tgfoid::regproc::text)
    from pg_trigger t where t.tgrelid in ('auth.users'::regclass) and not t.tgisinternal
  union all
  select 8, 'policy', pol.polrelid::regclass::text || ' / ' || pol.polname, '{}'::jsonb from pg_policy pol join pg_class c on c.oid = pol.polrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public','private','audit','storage')
  union all
  select 9, 'role', r.rolname, jsonb_build_object('super', r.rolsuper, 'bypassrls', r.rolbypassrls, 'createrole', r.rolcreaterole, 'login', r.rolcanlogin)
    from pg_roles r where r.rolname in ('postgres', 'anon', 'authenticated', 'service_role', 'authenticator', 'supabase_auth_admin', 'supabase_admin')
)
select section, name, detail from s order by o, name;
