-- Example: a dedicated Supabase user for the AI, with read access to orders and products only.
-- 1. Create the user in Authentication > Users (for example ai-analyst@yourcompany.com).
-- 2. Mark it with a role in app_metadata, which users cannot edit themselves:
update auth.users
set raw_app_meta_data = raw_app_meta_data || '{"app_role": "ai_analyst"}'
where email = 'ai-analyst@yourcompany.com';

-- 3. Policies that recognize that role. Your existing policies for customers keep working.
create policy "ai analyst reads orders" on public.orders
  for select to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'app_role') = 'ai_analyst');

create policy "ai analyst reads products" on public.products
  for select to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'app_role') = 'ai_analyst');

create policy "ai analyst adds support notes" on public.support_notes
  for insert to authenticated
  with check ((auth.jwt() -> 'app_metadata' ->> 'app_role') = 'ai_analyst');

-- 4. Since late 2026, new tables are not exposed to the Data API automatically. Grant what the AI needs:
grant select on public.orders, public.products to authenticated;
grant select, insert on public.support_notes to authenticated;
