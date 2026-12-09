-- Public welcome page: adverts and featured products the administrator controls, readable by anyone through one RPC.
insert into public.staff_permission_catalog(permission_key, module, label, description, sensitive, sort_order)
values ('site_content', 'Settings', 'Website adverts and featured products', 'Manage the public welcome page: adverts, banners and featured products.', false, 70)
on conflict (permission_key) do nothing;
insert into public.staff_role_permissions(role, permission_key) values ('admin', 'site_content') on conflict do nothing;

create table if not exists public.site_ads (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) between 1 and 120),
  body text check (body is null or length(body) <= 400),
  image_path text,
  link_url text check (link_url is null or link_url ~* '^(https?://|/)'),
  active boolean not null default true,
  sort_order integer not null default 0,
  starts_at timestamptz,
  ends_at timestamptz,
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);
create table if not exists public.site_featured (
  drug_id uuid primary key references public.drugs(id) on delete cascade,
  headline text check (headline is null or length(headline) <= 120),
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.site_ads enable row level security;
alter table public.site_featured enable row level security;
revoke all on public.site_ads, public.site_featured from anon, authenticated;
grant select, insert, update, delete on public.site_ads, public.site_featured to authenticated;
drop policy if exists site_ads_manage on public.site_ads;
create policy site_ads_manage on public.site_ads for all to authenticated
  using ((select 'site_content' = any(public.my_staff_permissions()))) with check ((select 'site_content' = any(public.my_staff_permissions())));
drop policy if exists site_featured_manage on public.site_featured;
create policy site_featured_manage on public.site_featured for all to authenticated
  using ((select 'site_content' = any(public.my_staff_permissions()))) with check ((select 'site_content' = any(public.my_staff_permissions())));

insert into storage.buckets(id, name, public) values ('site-media', 'site-media', true) on conflict (id) do nothing;
drop policy if exists site_media_write on storage.objects;
create policy site_media_write on storage.objects for insert to authenticated
  with check (bucket_id = 'site-media' and (select 'site_content' = any(public.my_staff_permissions())));
drop policy if exists site_media_update on storage.objects;
create policy site_media_update on storage.objects for update to authenticated
  using (bucket_id = 'site-media' and (select 'site_content' = any(public.my_staff_permissions())));
drop policy if exists site_media_delete on storage.objects;
create policy site_media_delete on storage.objects for delete to authenticated
  using (bucket_id = 'site-media' and (select 'site_content' = any(public.my_staff_permissions())));

-- Everything a visitor may see. No costs, no stock quantities, no customer data.
create or replace function public.public_site()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'business', jsonb_build_object(
      'name', coalesce((select value #>> '{}' from public.app_settings where key = 'business_name'), 'AKAA PHARMACY'),
      'address', coalesce((select value #>> '{}' from public.app_settings where key = 'business_address'), ''),
      'phone', coalesce((select value #>> '{}' from public.app_settings where key = 'business_phone'), '')
    ),
    'ads', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'body', a.body, 'image_path', a.image_path, 'link_url', a.link_url) order by a.sort_order, a.created_at desc)
      from public.site_ads a
      where a.active and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at >= now())
    ), '[]'::jsonb),
    'featured', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'generic_name', d.generic_name, 'category', d.category, 'price', d.selling_price, 'headline', f.headline, 'requires_prescription', d.requires_prescription) order by f.sort_order, d.name)
      from public.site_featured f join public.drugs d on d.id = f.drug_id and d.is_active
    ), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(c order by c) from (select distinct coalesce(nullif(trim(category), ''), 'Other') c from public.drugs where is_active limit 40) x), '[]'::jsonb)
  )
$$;
revoke all on function public.public_site() from public;
grant execute on function public.public_site() to anon, authenticated;
