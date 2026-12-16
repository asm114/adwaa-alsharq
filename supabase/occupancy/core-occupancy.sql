-- Core-only reviewed migration candidate. Intentionally outside automatic migrations.
-- Apply to the approved isolated Core first; never to the Portal database.
begin;

create schema if not exists adwaa_portal_occupancy_private;
revoke all on schema adwaa_portal_occupancy_private from public, anon, authenticated;
grant usage on schema adwaa_portal_occupancy_private to anon;

-- Narrow privilege boundary: app_state and Vault stay private. This function
-- does not change either; it returns only the occupied Gregorian dates.
create or replace function adwaa_portal_occupancy_private.read_dates(
  p_start_date date, p_end_date date, p_reader_token text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Riyadh')::date;
  v_expected text;
  v_expected_bytes bytea;
  v_supplied bytea;
  v_difference integer := 0;
  v_day date;
  v_booking jsonb;
  v_bookings jsonb;
  v_dates date[] := '{}'::date[];
  v_start date;
  v_nights integer;
  v_date_text text;
  v_nights_text text;
begin
  if p_reader_token is null or p_reader_token !~ '^[0-9a-f]{64}$' then
    raise exception using errcode='42501', message='Occupancy reader not authorized';
  end if;

  select decrypted_secret into v_expected
  from vault.decrypted_secrets where name='adwaa_portal_occupancy_token_sha256_v1';
  if v_expected is null or v_expected !~ '^[0-9a-f]{64}$' then
    raise exception using errcode='42501', message='Occupancy reader not authorized';
  end if;
  v_expected_bytes := pg_catalog.decode(v_expected,'hex');
  v_supplied := pg_catalog.sha256(pg_catalog.convert_to(p_reader_token,'UTF8'));
  for i in 0..31 loop
    v_difference := v_difference | (pg_catalog.get_byte(v_expected_bytes,i) # pg_catalog.get_byte(v_supplied,i));
  end loop;
  if v_difference <> 0 then
    raise exception using errcode='42501', message='Occupancy reader not authorized';
  end if;

  if p_start_date is null or p_end_date is null
     or p_start_date < v_today - 62 or p_end_date > v_today + 366
     or p_end_date < p_start_date or p_end_date - p_start_date > 61 then
    raise exception using errcode='22023', message='Invalid occupancy window';
  end if;

  select s.data::jsonb -> 'bookings' into v_bookings
  from public.app_state s where s.id = 'main';
  if pg_catalog.jsonb_typeof(v_bookings) is distinct from 'array' then
    raise exception using errcode='22000', message='Occupancy source unavailable';
  end if;

  for v_booking in select value from pg_catalog.jsonb_array_elements(v_bookings) loop
    if pg_catalog.jsonb_typeof(v_booking) is distinct from 'object' then
      raise exception using errcode='22000', message='Occupancy source unavailable';
    end if;

    -- Same date, stay, and cancellation semantics as the existing calendar.
    if v_booking->>'status' in ('ملغي','مؤجل') then continue; end if;
    v_date_text := v_booking->>'date';
    if v_date_text is null or v_date_text = '' then continue; end if;
    if v_date_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception using errcode='22000', message='Occupancy source unavailable';
    end if;
    begin
      v_start := v_date_text::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception using errcode='22000', message='Occupancy source unavailable';
    end;
    if v_start > p_end_date then continue; end if;

    v_nights := 1;
    if v_booking->>'type' = 'مبيت' then
      v_nights_text := v_booking->>'stayDays';
      if v_nights_text is not null and v_nights_text <> '' then
        if v_nights_text !~ '^[0-9]{1,9}$' then
          raise exception using errcode='22000', message='Occupancy source unavailable';
        end if;
        v_nights := greatest(1,v_nights_text::integer);
      end if;
    end if;

    -- Generate only requested dates, never an unbounded reservation span.
    for v_day in
      select p_start_date + n from pg_catalog.generate_series(
        greatest(0,v_start-p_start_date),p_end_date-p_start_date
      ) as days(n)
    loop
      if v_day-v_start < v_nights and not (v_day = any(v_dates)) then
        v_dates := pg_catalog.array_append(v_dates,v_day);
      end if;
    end loop;
  end loop;

  return (
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_char(occupied,'YYYY-MM-DD') order by occupied),'[]'::jsonb)
    from pg_catalog.unnest(v_dates) as dates(occupied)
  );
end;
$$;

revoke all on function adwaa_portal_occupancy_private.read_dates(date,date,text)
  from public, anon, authenticated;
grant execute on function adwaa_portal_occupancy_private.read_dates(date,date,text) to anon;

-- PostgREST sees only this invoker wrapper; the definer remains in a non-exposed
-- schema. No grants on Core app_state or Vault are added to any client role.
create or replace function public.customer_portal_core_occupancy(
  p_start_date date, p_end_date date, p_reader_token text
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select adwaa_portal_occupancy_private.read_dates(p_start_date,p_end_date,p_reader_token);
$$;
revoke all on function public.customer_portal_core_occupancy(date,date,text)
  from public, anon, authenticated;
grant execute on function public.customer_portal_core_occupancy(date,date,text) to anon;
notify pgrst, 'reload schema';

commit;
