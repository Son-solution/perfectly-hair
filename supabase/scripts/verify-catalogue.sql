-- Read-only export for verify-catalogue.mjs (one JSON value).
select jsonb_build_object(
  'categories', (select coalesce(jsonb_agg(to_jsonb(c) order by c.sort_order), '[]') from public.service_categories c),
  'services',   (select coalesce(jsonb_agg(to_jsonb(s) order by s.sort_order), '[]') from public.services s),
  'prices',     (select coalesce(jsonb_agg(to_jsonb(p)), '[]') from public.service_prices p)
) as catalogue;
