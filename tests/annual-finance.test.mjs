import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const req=createRequire(import.meta.url);
const core=req('../resort-account-core.js');
const {annualReport,recordedDay}=req('../annual-finance.js');
const fixture={
  bookings:[
    {id:'future',date:'2027-01-08',total:900,paid:200,payments:[{id:'deposit',date:'2026-12-31',amount:200}]},
    {id:'unpaid',date:'2027-01-09',total:600,paid:0},
    {id:'legacy',date:'2027-01-09',paid:310},
    {id:'missing-date',date:'2027-01-09',payments:[{id:'p',amount:19}]},
    {id:'credit',date:'2026-12-30',paid:50,customerCreditApplied:50},
    {id:'family',date:'2026-12-27',recordType:'family',payments:[{id:'p',date:'2026-12-27',amount:20}]},
    {id:'refund',date:'2026-12-15',depositCancellation:{status:'refunded',refundAmount:20,recordedAt:'2026-12-18T10:00:00Z'}},
    {id:'commission',date:'2026-12-19',commissionSnapshot:{status:'received',amount:10,receivedAt:'2026-12-20T12:00:00Z'}}
  ],
  subscriptions:[{id:'sub',paid:40,paymentHistory:[{id:'a',date:'2026-12-29',amount:40}]}],
  expenses:[{id:'e1',date:'2026-12-12',amount:27},{id:'e2',date:'2026-12-31',amount:73},{id:'later',date:'2027-01-07',amount:70}],
  accountingNotes:[{id:'advance',principalAmount:40,date:'2026-12-20'}],
  resortAccount:{manualMovements:[{id:'bank-transfer',date:'2026-12-22',amount:90,direction:'in'}]}
};
test('Riyadh New Year opens at zero without moving historical cash or future bookings',()=>{
  const snapshot=structuredClone(fixture);
  const dec=annualReport(fixture,core,'',new Date('2026-12-31T20:59:59Z'));
  assert.deepEqual([dec.year,dec.income,dec.expense,dec.refund,dec.commission,dec.net],['2026',240,100,20,10,110]);
  const jan=annualReport(fixture,core,'',new Date('2026-12-31T21:00:00Z'));
  assert.deepEqual([jan.year,jan.income,jan.expense,jan.net,jan.years],['2027',0,0,0,['2027','2026']]);
  const archive=annualReport(fixture,core,'2026',new Date('2026-12-31T21:00:00Z'));
  assert.deepEqual(archive.entries,dec.entries);
  assert.deepEqual(jan.undated.map(row=>row.amount).sort((a,b)=>a-b),[19,310]);
  assert.deepEqual(fixture,snapshot);
});
test('a later payment for the same booking belongs to the year it was received',()=>{
  const data=structuredClone(fixture);
  data.bookings[0].payments.push({id:'final',date:'2027-01-04',amount:700});
  const report=annualReport(data,core,'',new Date('2027-01-08T10:00:00Z'));
  assert.deepEqual([report.income,report.expense,report.net],[700,70,630]);
});
test('explicit dates survive timezone boundaries; invalid or vague dates are rejected',()=>{
  assert.equal(recordedDay('2026-12-31T21:00:00Z'),'2027-01-01');
  assert.equal(recordedDay('2026-12-31'),'2026-12-31');
  assert.equal(recordedDay('2027-02-29'),'');
  assert.equal(recordedDay('2027-01-01T03:10:10'),'');
});
