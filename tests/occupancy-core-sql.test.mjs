import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const path = process.env.ADWAA_TEST_PGLITE_MODULE;
const token = 'a'.repeat(64);
const manifest = new URL('../supabase/occupancy/core-occupancy.sql',import.meta.url);

test('executes the read-only candidate on isolated PostgreSQL with constrained access', {
  skip: !path && 'set ADWAA_TEST_PGLITE_MODULE to the pinned PGlite runtime',
},async()=>{
  const { PGlite }=await import(path);
  const db=new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create schema vault; create table vault.decrypted_secrets (name text primary key,decrypted_secret text); create table public.app_state(id text primary key,data jsonb not null); alter table public.app_state enable row level security;");
    const hash=createHash('sha256').update(token).digest('hex');
    await db.query("insert into vault.decrypted_secrets values ('adwaa_portal_occupancy_token_sha256_v1',$1)",[hash]);
    const dates=(await db.query("select to_char((now() at time zone 'Asia/Riyadh')::date+n, 'YYYY-MM-DD') as d from generate_series(0,65) s(n)")).rows.map(({d})=>d);
    const fixture={
      bookings:[
        {id:'private-1',name:'Synthetic secret',phone:'secret',code:'ID5',date:dates[3],type:'يومي',status:'مؤكد'},
        {id:'private-2',date:dates[4],type:'مبيت',stayDays:3,status:'مؤكد'},
        {id:'private-3',date:dates[5],type:'يومي',status:'مؤكد'},
        {id:'private-4',date:dates[7],type:'يومي',status:'ملغي'},
        {id:'private-5',date:dates[8],type:'يومي',status:'مؤجل'},
        {id:'private-6',date:dates[9],type:'يومي',status:'غير مؤكد'},
        {id:'private-7',date:dates[10],type:'يومي',recordType:'family',status:'مؤكد'},
        {id:'private-8',status:'مؤجل'}
      ]
    };
    const install = readFileSync(manifest,'utf8');
    await db.query("insert into public.app_state values ('main',$1::jsonb)",[JSON.stringify(fixture)]);
    await db.exec(install);
    const fetchDates = async(start=dates[0],end=dates[12],key=token)=>
      (await db.query('select public.customer_portal_core_occupancy($1::date,$2::date,$3::text) as days',[start,end,key])).rows[0].days;
    await db.exec('set role anon');
    await assert.rejects(db.query('select data from public.app_state'),/permission denied/);
    await assert.rejects(db.query('select * from vault.decrypted_secrets'),/permission denied/);
    await assert.rejects(fetchDates(dates[0],dates[12],'b'.repeat(64)),/not authorized/);
    await assert.rejects(fetchDates(dates[0],dates[62]),/Invalid occupancy window/);
    assert.deepEqual(await fetchDates(),[3,4,5,6,9,10].map(n=>dates[n]));
    assert.deepEqual(await fetchDates(dates[7],dates[7]),[]);
    assert.deepEqual(await fetchDates(dates[5],dates[5]),[dates[5]]);

    await db.exec('reset role; set role authenticated');
    await assert.rejects(fetchDates(),/permission denied/);
    await db.exec('reset role');
    // Direct Core writer: no browser or projection job is open.
    fixture.bookings.push({id:'direct-writer',date:dates[11],type:'يومي',status:'مؤكد'});
    await db.query("update public.app_state set data=$1::jsonb where id='main'",[JSON.stringify(fixture)]);
    await db.exec('set role anon');
    assert.deepEqual(await fetchDates(dates[11],dates[11]),[dates[11]]);
    await db.exec('reset role');
    fixture.bookings[0].status='ملغي';
    await db.query("update public.app_state set data=$1::jsonb where id='main'",[JSON.stringify(fixture)]);
    await db.exec('set role anon');
    assert.deepEqual(await fetchDates(dates[3],dates[3]),[]);
    await db.exec('reset role');
    await db.exec("update public.app_state set data='{}' where id='main'; set role anon");
    await assert.rejects(fetchDates(),/Occupancy source unavailable/);
  } finally { await db.close(); }
});
