-- Core only. Run after reviewing a current backup and the existing manager policies.
begin;
lock table public.app_state in share row exclusive mode;

create schema adwaa_audit;
revoke all on schema adwaa_audit from public, anon, authenticated, service_role;

create table adwaa_audit.events (
  stream text not null check (stream in ('operations','finance')),
  event_id text not null check (length(event_id) between 1 and 180),
  payload jsonb not null,
  archived_at timestamptz not null default clock_timestamp(),
  archived_by uuid,
  origin text not null check (origin in ('historical','application')),
  primary key (stream, event_id)
);
alter table adwaa_audit.events enable row level security;
revoke all on table adwaa_audit.events from public, anon, authenticated, service_role;

create function adwaa_audit.entries(state jsonb)
returns table(stream text, payload jsonb)
language sql immutable set search_path = pg_catalog
as $fn$
  select 'operations', x from jsonb_array_elements(coalesce(state->'auditLog', '[]'::jsonb)) x
  union all
  select 'finance', x from jsonb_array_elements(coalesce(state#>'{bankReconciliation,events}', '[]'::jsonb)) x;
$fn$;
revoke all on function adwaa_audit.entries(jsonb) from public, anon, authenticated, service_role;

insert into adwaa_audit.events(stream,event_id,payload,origin)
select event.stream, event.payload->>'id', event.payload, 'historical'
from public.app_state as s cross join lateral adwaa_audit.entries(s.data) as event
where s.id = 'main';

create function adwaa_audit.archive_on_save()
returns trigger
language plpgsql security definer set search_path = pg_catalog
as $fn$
begin
  if tg_op = 'DELETE' then
    raise exception 'The main state cannot be removed while its audit archive is active' using errcode='23514';
  end if;
  if tg_op = 'UPDATE' and old.id is distinct from new.id then
    raise exception 'The main state identity cannot change' using errcode='23514';
  end if;
  if exists (
    select 1 from adwaa_audit.entries(new.data) e
    group by e.stream, e.payload->>'id'
    having count(*) > 1 or length(coalesce(e.payload->>'id','')) not between 1 and 180
  ) then
    raise exception 'Audit events require unique, nonempty identifiers' using errcode='23514';
  end if;
  if exists (
    select 1
    from adwaa_audit.events a
    left join adwaa_audit.entries(new.data) e
      on e.stream=a.stream and e.payload->>'id'=a.event_id
    where e.payload is distinct from a.payload
  ) then
    raise exception 'Existing audit events cannot be changed or removed' using errcode='23514';
  end if;
  if tg_op = 'UPDATE' and exists (
    select 1
    from jsonb_array_elements(coalesce(old.data#>'{bankReconciliation,events}', '[]'::jsonb))
      with ordinality as e(payload, position)
    where e.payload is distinct from new.data#>array['bankReconciliation','events',(e.position-1)::text]
  ) then
    raise exception 'Financial events must be appended in order' using errcode='23514';
  end if;
  insert into adwaa_audit.events(stream,event_id,payload,archived_by,origin)
  select e.stream,e.payload->>'id',e.payload,auth.uid(),'application'
  from adwaa_audit.entries(new.data) e
  on conflict (stream,event_id) do nothing;
  return new;
end;
$fn$;
revoke all on function adwaa_audit.archive_on_save() from public, anon, authenticated, service_role;

create trigger adwaa_archive_main_insert before insert on public.app_state
for each row when (new.id='main') execute function adwaa_audit.archive_on_save();
create trigger adwaa_archive_main_update before update on public.app_state
for each row when (old.id='main' or new.id='main') execute function adwaa_audit.archive_on_save();
create trigger adwaa_archive_main_delete before delete on public.app_state
for each row when (old.id='main') execute function adwaa_audit.archive_on_save();

commit;
