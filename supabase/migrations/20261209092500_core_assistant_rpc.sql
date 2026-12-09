-- Core only. RPCs execute with the caller's normal app_state privileges and RLS.
begin;

create function public.adwaa_assistant_status()
returns jsonb
language plpgsql stable security invoker set search_path = pg_catalog
as $fn$
declare
  app public.app_state%rowtype;
begin
  if auth.uid() is null then
    raise exception 'An authenticated manager session is required' using errcode='42501';
  end if;
  select * into app from public.app_state where id='main';
  if not found then
    raise exception 'The Core state is not visible to this manager' using errcode='42501';
  end if;

  return jsonb_build_object(
    'revision',app.updated_at,
    'bookings',jsonb_array_length(coalesce(app.data->'bookings','[]'::jsonb)),
    'expenses',jsonb_array_length(coalesce(app.data->'expenses','[]'::jsonb)),
    'finance_events',jsonb_array_length(coalesce(app.data#>'{bankReconciliation,events}','[]'::jsonb))
  );
end;
$fn$;
revoke all on function public.adwaa_assistant_status() from public, anon, authenticated, service_role;
grant execute on function public.adwaa_assistant_status() to authenticated;

-- This reports the latest saved comparison, which may differ from today's balance.
create function public.adwaa_assistant_last_reconciliation(account_name text)
returns jsonb
language plpgsql stable security invoker set search_path = pg_catalog
as $fn$
declare
  app public.app_state%rowtype;
  observation jsonb;
begin
  if auth.uid() is null then
    raise exception 'An authenticated manager session is required' using errcode='42501';
  end if;
  if account_name is null or account_name not in ('bank','cash') then
    raise exception 'Account must be bank or cash' using errcode='22023';
  end if;
  select * into app from public.app_state where id='main';
  if not found then
    raise exception 'The Core state is not visible to this manager' using errcode='42501';
  end if;
  select event into observation
  from jsonb_array_elements(coalesce(app.data#>'{bankReconciliation,events}','[]'::jsonb))
       with ordinality as e(event,position)
  where event->>'account'=account_name and event->>'type'='reconciliation'
  order by position desc limit 1;

  return jsonb_build_object(
    'account',account_name,'snapshot_only',true,'as_of_date',observation->'date',
    'recorded_at',observation->'at','actual_halala',observation->'actual',
    'calculated_halala',observation->'amount','difference_halala',observation->'difference',
    'status',observation->'status'
  );
end;
$fn$;
revoke all on function public.adwaa_assistant_last_reconciliation(text) from public, anon, authenticated, service_role;
grant execute on function public.adwaa_assistant_last_reconciliation(text) to authenticated;

create function public.adwaa_assistant_record_outflow(
  operation text, request_id uuid, expected_revision timestamptz, movement_date date,
  title text, category text, amount numeric, funding_account text, evidence_reference text
)
returns jsonb
language plpgsql security invoker set search_path = pg_catalog
as $fn$
declare
  app public.app_state%rowtype;
  existing jsonb;
  movement jsonb;
  audit jsonb;
  saved jsonb;
  stamp timestamptz;
  folder jsonb;
  next_ref text;
  collection text;
  amount_field text;
  entity_name text;
  ref text := btrim(evidence_reference);
begin
  if auth.uid() is null then
    raise exception 'An authenticated manager session is required' using errcode='42501';
  end if;
  if operation is null or operation not in ('expense','advance') then
    raise exception 'Unsupported financial operation' using errcode='22023';
  end if;
  collection := case operation when 'expense' then 'expenses' else 'accountingNotes' end;
  amount_field := case operation when 'expense' then 'amount' else 'principalAmount' end;
  entity_name := case operation when 'expense' then 'مصروف' else 'ملاحظة حسابية' end;
  if request_id is null or expected_revision is null or movement_date is null
    or movement_date > (clock_timestamp() at time zone 'Asia/Riyadh')::date
    or title is null or length(btrim(title)) not between 1 and 240
    or (operation='expense' and (category is null or category not in ('كهرباء','ماء','رواتب وأجور','صيانة','مشتريات ومستلزمات','أخرى')))
    or (operation='advance' and category is not null)
    or amount is null or not (amount > 0 and amount < 100000000 and amount=round(amount,2))
    or funding_account is null or funding_account not in ('bank','cash')
    or ref is null or length(ref) not between 1 and 160 then
    raise exception 'Invalid financial inputs or missing evidence reference' using errcode='22023';
  end if;

  select * into app from public.app_state where id='main' for update;
  if not found then
    raise exception 'The Core state is not writable by this manager' using errcode='42501';
  end if;
  folder := coalesce(app.data->collection,'[]'::jsonb);
  movement := jsonb_build_object(
    'id',request_id,
    'title',btrim(title),'date',movement_date,amount_field,amount,
    'fundingAccount',funding_account,'externalRef',ref
  );
  if operation='expense' then
    movement := movement || jsonb_build_object('cat',category);
  end if;
  select x into existing from jsonb_array_elements(folder) x where x->>'id'=request_id::text;
  if found then
    if not coalesce(existing @> movement,false) then
      raise exception 'The request ID belongs to a different or subsequently edited movement' using errcode='23505';
    end if;
    return jsonb_build_object(operation||'_id',request_id,'revision',app.updated_at,'replayed',true);
  end if;
  if app.updated_at is distinct from expected_revision then
    raise exception 'The Core state changed; refresh and review before retrying' using errcode='40001';
  end if;
  if exists (
    select 1 from jsonb_array_elements(folder) x
    where lower(btrim(x->>'externalRef'))=lower(ref)
      or (x->>'date'=movement_date::text and x->amount_field=to_jsonb(amount)
        and lower(btrim(x->>'title'))=lower(btrim(title)))
  ) then
    raise exception 'A possible duplicate movement already exists; review the original' using errcode='23505';
  end if;

  stamp := greatest(date_trunc('milliseconds',clock_timestamp()),app.updated_at+interval '1 millisecond');
  movement := movement || jsonb_build_object('createdAt',stamp,'updatedAt',stamp);
  if operation='expense' then
    select (coalesce(max(nullif(regexp_replace(x->>'ref','[^0-9]','','g'),'')::numeric),0)+1)::text
    into next_ref from jsonb_array_elements(folder) x;
    next_ref := 'EXP-' || lpad(next_ref,greatest(4,length(next_ref)),'0');
    movement := movement || jsonb_build_object('ref',next_ref,'paymentMethod','غير محدد','notes','');
  else
    movement := movement || jsonb_build_object('note',ref,'payments','[]'::jsonb);
  end if;
  audit := jsonb_build_object(
    'id','assistant-'||operation||':'||request_id,'at',stamp,'user',auth.uid(),
    'action','إضافة','entity',entity_name,'details',coalesce(next_ref,ref),'before',null,'after',movement
  );
  update public.app_state
  set data=jsonb_set(
    jsonb_set(app.data,array[collection],folder || jsonb_build_array(movement)),
    '{auditLog}',jsonb_build_array(audit) || coalesce(app.data->'auditLog','[]'::jsonb)
  ), updated_at=stamp
  where id='main' and updated_at=expected_revision
  returning data into saved;

  if not found or not (saved->collection @> jsonb_build_array(movement))
    or not (saved->'auditLog' @> jsonb_build_array(audit)) then
    raise exception 'The persisted movement could not be verified' using errcode='40001';
  end if;
  return jsonb_build_object(operation||'_id',request_id,'revision',stamp,'replayed',false);
end;
$fn$;
revoke all on function public.adwaa_assistant_record_outflow(text,uuid,timestamptz,date,text,text,numeric,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.adwaa_assistant_record_outflow(text,uuid,timestamptz,date,text,text,numeric,text,text)
  to authenticated;

create function public.adwaa_assistant_record_expense(
  request_id uuid, expected_revision timestamptz, movement_date date,
  title text, category text, amount numeric, funding_account text, evidence_reference text
)
returns jsonb
language sql security invoker set search_path = pg_catalog
as $fn$
  select public.adwaa_assistant_record_outflow('expense',request_id,expected_revision,
    movement_date,title,category,amount,funding_account,evidence_reference);
$fn$;
revoke all on function public.adwaa_assistant_record_expense(uuid,timestamptz,date,text,text,numeric,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.adwaa_assistant_record_expense(uuid,timestamptz,date,text,text,numeric,text,text)
  to authenticated;

create function public.adwaa_assistant_record_advance(
  request_id uuid, expected_revision timestamptz, movement_date date,
  title text, amount numeric, funding_account text, evidence_reference text
)
returns jsonb
language sql security invoker set search_path = pg_catalog
as $fn$
  select public.adwaa_assistant_record_outflow('advance',request_id,expected_revision,
    movement_date,title,null,amount,funding_account,evidence_reference);
$fn$;
revoke all on function public.adwaa_assistant_record_advance(uuid,timestamptz,date,text,numeric,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.adwaa_assistant_record_advance(uuid,timestamptz,date,text,numeric,text,text)
  to authenticated;

commit;
