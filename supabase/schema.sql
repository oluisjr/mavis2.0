create schema if not exists mavis_private;
revoke all on schema mavis_private from public, anon, authenticated;
create table if not exists mavis_private.allowed_email (
  email text primary key,
  enabled boolean not null default true
);
alter table mavis_private.allowed_email enable row level security;
revoke all on mavis_private.allowed_email from public, anon, authenticated;
create or replace function mavis_private.has_access()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from auth.users u join mavis_private.allowed_email a
      on lower(u.email) = lower(a.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null and a.enabled
  );
$$;
revoke all on function mavis_private.has_access() from public, anon;
grant usage on schema mavis_private to authenticated;
grant execute on function mavis_private.has_access() to authenticated;

create table if not exists public.mavis_welds (
  weld_id bigint primary key,
  recipe_id integer not null,
  recorded_at timestamp without time zone not null,
  material_in integer,
  material_out integer,
  measp integer,
  points integer not null check(points >= 0),
  source text not null,
  thickness_in double precision,
  thickness_out double precision,
  width_in double precision,
  width_out double precision,
  means jsonb not null,
  features jsonb not null,
  score_curves double precision,
  score_mean double precision
);
create index if not exists mavis_welds_recipe_time_idx
  on public.mavis_welds(recipe_id, recorded_at desc, weld_id desc);
create index if not exists mavis_welds_comparable_idx
  on public.mavis_welds(recipe_id, material_in, material_out, measp, recorded_at desc);
create index if not exists mavis_welds_score_time_idx
  on public.mavis_welds(recorded_at desc, weld_id desc) where score_curves is not null;
create table if not exists public.mavis_curves (
  weld_id bigint primary key references public.mavis_welds(weld_id),
  encoding text not null check(encoding = 'mavis-f64-zlib-v1'),
  payload text not null
);
create table if not exists public.mavis_meta (
  key text primary key,
  value jsonb not null
);
create table if not exists public.mavis_maintenance (
  record_id text primary key,
  recorded_at timestamp without time zone not null,
  component text,
  payload jsonb not null
);
create index if not exists mavis_maintenance_component_time_idx
  on public.mavis_maintenance(component, recorded_at desc);

alter table public.mavis_welds enable row level security;
alter table public.mavis_curves enable row level security;
alter table public.mavis_meta enable row level security;
alter table public.mavis_maintenance enable row level security;
revoke all on public.mavis_welds, public.mavis_curves, public.mavis_meta, public.mavis_maintenance from public, anon, authenticated;
grant select on public.mavis_welds, public.mavis_curves, public.mavis_meta, public.mavis_maintenance to authenticated;
create policy mavis_owner_read on public.mavis_welds for select to authenticated using ((select mavis_private.has_access()));
create policy mavis_owner_read on public.mavis_curves for select to authenticated using ((select mavis_private.has_access()));
create policy mavis_owner_read on public.mavis_meta for select to authenticated using ((select mavis_private.has_access()));
create policy mavis_owner_read on public.mavis_maintenance for select to authenticated using ((select mavis_private.has_access()));
