import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';

const module = process.env.ADWAA_PGLITE_MODULE || '@electric-sql/pglite';
const {PGlite} = await import(module);
const source = name => readFile(new URL('../../supabase/migrations/'+name, import.meta.url),'utf8');

test('Core migrations preserve audit events and constrain session-bound expense RPCs',async()=>{
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      grant usage on schema auth to authenticated;
      create function auth.jwt() returns jsonb language sql stable
        as 'select coalesce(nullif(current_setting(''request.jwt.claims'',true),''''),''{}'')::jsonb';
      create function auth.uid() returns uuid language sql stable
        as 'select nullif(auth.jwt()->>''sub'','''')::uuid';
      create table public.app_state(id text primary key,data jsonb not null,updated_at timestamptz not null);
      alter table public.app_state enable row level security;
      grant select,insert,update on public.app_state to authenticated;
      insert into app_state values ('main',
        '{"bookings":[],"expenses":[],"auditLog":[{"id":"historical","details":"original"}],"bankReconciliation":{"events":[{"id":"initial-open"}]}}',
        '2026-11-01T00:00:00Z');
    `);
    await db.exec(await source('20260818141102_optimize_app_state_rls.sql'));
    await db.exec(await source('20261209092000_core_audit_archive.sql'));
    await db.exec(await source('20261209092500_core_assistant_rpc.sql'));
    const {rows: historical} = await db.query('select origin, archived_by from adwaa_audit.events order by stream');
    assert.deepEqual(historical,[{origin:'historical',archived_by:null},{origin:'historical',archived_by:null}]);

    const setRole = async (role, email, uid) => {
      await db.exec(`reset role; set role ${role}`);
      await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({email,sub:uid})]);
    };
    const uid='00000000-0000-0000-0000-000000000123';
    const requestId='00000000-0000-0000-0000-000000000456';
    const expense=[requestId,'2026-11-01T00:00:00Z','2026-11-01','Synthetic electricity','كهرباء','12.50','bank','QA-EXT-1'];
    const call='select adwaa_assistant_record_expense($1,$2,$3,$4,$5,$6,$7,$8) result';
    const status='select adwaa_assistant_status() result';
    await setRole('anon');
    await assert.rejects(db.query(status),{code:'42501'});
    await assert.rejects(db.query(call,expense),{code:'42501'});
    await assert.rejects(db.query("select adwaa_assistant_last_reconciliation('bank')"),{code:'42501'});

    await setRole('authenticated','other@example.test',uid);
    await assert.rejects(db.query(status),{code:'42501'});
    await assert.rejects(db.query(call,expense),{code:'42501'});
    assert.equal((await db.query("update app_state set data='{}' where id='main'")).affectedRows,0);

    await setRole('authenticated','asm114@hotmail.com',uid);
    assert.equal((await db.query(status)).rows[0].result.expenses,0);
    assert.equal((await db.query("select adwaa_assistant_last_reconciliation('bank') as result")).rows[0].result.actual_halala,null);
    await assert.rejects(db.query('delete from adwaa_audit.events'),{code:'42501'});
    await assert.rejects(db.query('update adwaa_audit.events set payload=null'),{code:'42501'});
    await assert.rejects(db.query("update app_state set data=data-'auditLog' where id='main'"),{code:'23514'});
    await assert.rejects(db.query("update app_state set data=jsonb_set(data,'{auditLog,0,details}','\"changed\"') where id='main'"),{code:'23514'});
    await assert.rejects(db.query("update app_state set data=data-'bankReconciliation' where id='main'"),{code:'23514'});
    await assert.rejects(db.query("update app_state set data=jsonb_set(data,'{bankReconciliation,events}','[{\"id\":\"new\"},{\"id\":\"initial-open\"}]') where id='main'"),{code:'23514'});
    await assert.rejects(db.query(call,[...expense.slice(0,4),'وقود',...expense.slice(5)]),{code:'22023'});
    await assert.rejects(db.query(call,[...expense.slice(0,5),'NaN',...expense.slice(6)]),{code:'22023'});

    const result=(await db.query(call,expense)).rows[0].result;
    assert.equal(result.expense_id,requestId);
    assert.equal(result.replayed,false);
    assert.equal((await db.query("select data#>>'{expenses,0,ref}' as ref from app_state where id='main'")).rows[0].ref,'EXP-0001');
    assert.equal((await db.query(call,expense)).rows[0].result.replayed,true);
    assert.equal((await db.query(status)).rows[0].result.expenses,1);
    const secondId='00000000-0000-0000-0000-000000000457';
    await assert.rejects(db.query(call,[secondId,...expense.slice(1)]),{code:'40001'});
    await assert.rejects(db.query(call,[secondId,result.revision,...expense.slice(2)]),{code:'23505'});
    await assert.rejects(db.query(call,[...expense.slice(0,5),13,...expense.slice(6)]),{code:'23505'});
    await db.query("update app_state set data=jsonb_set(data,'{bankReconciliation,events}','[{\"id\":\"initial-open\"},{\"id\":\"next\",\"type\":\"reconciliation\",\"account\":\"bank\",\"actual\":10000,\"amount\":12000,\"difference\":-2000}]') where id='main'");

    const callAdvance='select adwaa_assistant_record_advance($1,$2,$3,$4,$5,$6,$7) result';
    const advanceId='00000000-0000-0000-0000-000000000458';
    const advanceArgs=[advanceId,result.revision,'2026-11-02','Synthetic advance','50.00','cash','QA-ADVANCE-1'];
    const advance=(await db.query(callAdvance,advanceArgs)).rows[0].result;
    assert.equal(advance.advance_id,advanceId);
    assert.equal((await db.query(callAdvance,advanceArgs)).rows[0].result.replayed,true);
    const local=(await db.query("select data from app_state where id='main'")).rows[0].data;
    assert.equal(local.expenses.length,1);
    assert.equal(local.accountingNotes[0].principalAmount,50);
    assert.equal(local.accountingNotes[0].fundingAccount,'cash');
    assert.deepEqual(local.accountingNotes[0].payments,[]);
    const {default: ResortAccountCore}=await import('../../resort-account-core.js');
    const {default: BankReconciliationCore}=await import('../../bank-reconciliation-core.js');
    const cash=BankReconciliationCore.project(local.bankReconciliation,ResortAccountCore.buildMovements(local)).rows;
    assert.ok(cash.some(row=>row.kind==='personal_advance'&&row.amount===-5000&&row.account==='cash'));
    const last=(await db.query("select adwaa_assistant_last_reconciliation('bank') as result")).rows[0].result;
    assert.equal(last.snapshot_only,true);
    assert.equal(last.difference_halala,-2000);
    await db.exec('reset role');
    const {rows} = await db.query("select stream,event_id,archived_by from adwaa_audit.events where origin='application' order by stream,event_id");
    assert.deepEqual(rows,[
      {stream:'finance',event_id:'next',archived_by:uid},
      {stream:'operations',event_id:'assistant-advance:'+advanceId,archived_by:uid},
      {stream:'operations',event_id:'assistant-expense:'+requestId,archived_by:uid}
    ]);
  } finally {
    await db.close();
  }
});
