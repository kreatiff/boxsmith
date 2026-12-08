create table public.projects (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null default 'Untitled project' check (char_length(name) between 1 and 120),
  doc         jsonb not null check (
                jsonb_typeof(doc) = 'object'
                and jsonb_typeof(doc -> 'boxes') = 'array'
                and pg_column_size(doc) < 262144),
  box_count   int generated always as (
                case when jsonb_typeof(doc -> 'boxes') = 'array'
                then jsonb_array_length(doc -> 'boxes') else 0 end
              ) stored,
  revision    int not null default 1,
  share_id    uuid unique,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index projects_owner_updated_idx on public.projects (owner_id, updated_at desc);

revoke all on table public.projects from anon;
grant select, insert, update, delete on table public.projects to authenticated;

alter table public.projects enable row level security;
create policy "read own projects"   on public.projects for select to authenticated using ((select auth.uid()) = owner_id);
create policy "create own projects" on public.projects for insert to authenticated with check ((select auth.uid()) = owner_id);
create policy "update own projects" on public.projects for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "delete own projects" on public.projects for delete to authenticated using ((select auth.uid()) = owner_id);

create function public.projects_before_update() returns trigger language plpgsql set search_path = '' as $$
begin
  new.revision   := old.revision + 1;
  new.updated_at := now();
  new.created_at := old.created_at;
  return new;
end $$;
revoke all on function public.projects_before_update() from public;
create trigger projects_before_update before update on public.projects
  for each row execute function public.projects_before_update();

create function public.projects_limit() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.projects where owner_id = new.owner_id) >= 500 then
    raise exception 'You have reached the limit of 500 projects' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.projects_limit() from public;
create trigger projects_limit before insert on public.projects for each row execute function public.projects_limit();

create function public.get_shared_project(p_share_id uuid)
returns table (name text, doc jsonb, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.name, p.doc, p.updated_at from public.projects p where p.share_id = p_share_id;
$$;
revoke all on function public.get_shared_project(uuid) from public;
grant execute on function public.get_shared_project(uuid) to anon, authenticated;
