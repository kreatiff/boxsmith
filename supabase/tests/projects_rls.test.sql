begin;
create extension if not exists pgtap;

select plan(9);

-- Seed two auth users and one private project + one shared project owned by user A.
insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-1111-1111-111111111111', 'authenticated', 'authenticated', 'user-a@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'authenticated', 'authenticated', 'user-b@example.test');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

insert into public.projects (id, name, doc, share_id)
values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Private A', '{"app":"boxsmith","format":2,"name":"Private A","boxes":[{"id":"b1"}]}'::jsonb, null),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Shared A',  '{"app":"boxsmith","format":2,"name":"Shared A","boxes":[{"id":"b1"}]}'::jsonb,  'cccccccc-cccc-cccc-cccc-cccccccccccc');

-- 1. User B cannot select, update, or delete User A's project.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}', true);

select is(
  (select count(*) from public.projects where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  0::bigint,
  'user B cannot select user A project'
);

with updated as (
  update public.projects set name = 'Hijacked' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' returning id
)
select is((select count(*) from updated), 0::bigint, 'user B cannot update user A project');

with deleted as (
  delete from public.projects where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' returning id
)
select is((select count(*) from deleted), 0::bigint, 'user B cannot delete user A project');

-- 2. Anon cannot select from public.projects at all.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok(
  'select count(*) from public.projects',
  '42501',
  null,
  'anon cannot select from public.projects'
);

-- 3. get_shared_project returns a row only for a matching share_id.
select is(
  (select count(*) from public.get_shared_project('cccccccc-cccc-cccc-cccc-cccccccccccc')),
  1::bigint,
  'get_shared_project returns row for matching share_id'
);

select is(
  (select count(*) from public.get_shared_project('dddddddd-dddd-dddd-dddd-dddddddddddd')),
  0::bigint,
  'get_shared_project returns 0 rows for unknown share_id'
);

-- 4. Update bumps revision and a stale revision filter changes 0 rows.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

update public.projects set name = 'Private A v2' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and revision = 1;
select is(
  (select revision from public.projects where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  2,
  'update increments revision from 1 to 2'
);

with stale as (
  update public.projects set name = 'Stale write' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and revision = 1 returning id
)
select is((select count(*) from stale), 0::bigint, 'update with stale revision changes 0 rows');

-- 5. The 501st insert for one owner fails with P0001.
insert into public.projects (name, doc)
select
  'Filler ' || g,
  '{"app":"boxsmith","format":2,"name":"Filler","boxes":[{"id":"b1"}]}'::jsonb
from generate_series(1, 498) as g;

select throws_ok(
  $$insert into public.projects (name, doc) values ('Overflow', '{"app":"boxsmith","format":2,"name":"Overflow","boxes":[{"id":"b1"}]}'::jsonb)$$,
  'P0001',
  'You have reached the limit of 500 projects',
  '501st insert for the same owner fails'
);

select * from finish();
rollback;
