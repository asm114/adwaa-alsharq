const {test}=require('node:test');
const assert=require('node:assert/strict');
const bank=require('../bank-reconciliation-core');
const resort=require('../resort-account-core');
const options={account:'bank',date:'2026-11-01',evidence:'كشف رسمي'};
let seq=0;
function append(ledger,rows,values){
  const id='bank-event-'+(++seq);
  return bank.append(ledger,rows,{...options,...values},{id,actor:'manager',at:new Date(Date.UTC(2026,11,9,0,0,seq)).toISOString(),today:'2026-12-09'});
}
function opening(rows,amount='100.10'){return append(null,rows,{type:'opening',amount})}
function payment(id,amount,method,date,type='deposit'){
  return {id,amount,method,date,type,createdAt:'2026-12-07T12:00:00Z'};
}

test('bank and cash balances use actual movement date, ignoring customer credit reuse and future movements',()=>{
  const rows=resort.buildMovements({bookings:[
    {id:'original',status:'ملغي',paid:500,payments:[payment('deposit',500,'transfer','2026-11-02')],depositCancellation:{status:'credit'}},
    {id:'new',total:750,paid:500,customerCreditApplied:500,payments:[]},
    {id:'cash',paid:30,payments:[payment('cash-payment',30,'cash','2026-11-03')]},
    {id:'before',paid:300,payments:[payment('before-payment',300,'transfer','2026-11-01')]},
    {id:'future',paid:250,payments:[payment('future-payment',250,'transfer','2026-11-05')]}
  ]});
  const ledger=append(opening(rows),rows,{type:'opening',account:'cash',amount:'0.00'});
  assert.equal(bank.balance(ledger,rows,'bank','2026-11-03').amount,60010);
  assert.equal(bank.balance(ledger,rows,'cash','2026-11-03').amount,3000);
  assert.equal(rows.find(row=>row.amount===500).at,'2026-12-07T12:00:00.000Z');
  assert.equal(bank.balance(ledger,rows,'bank','2026-11-03').rows.length,1);
});

test('refunds, old expense defaults, advances and card settlements require substantiation',()=>{
  const rows=resort.buildMovements({
    bookings:[{id:'a',paid:500,payments:[payment('a1',500,'transfer','2026-11-02')],
      depositCancellation:{status:'refunded',refundAmount:50,recordedAt:'2026-12-07T12:00:00Z'}},
    {id:'b',paid:10,payments:[payment('b1',10,'card','2026-11-03')]}],
    expenses:[{id:'expense',amount:20,date:'2026-11-03',paymentMethod:'نقد'},
      {id:'known',amount:25,date:'2026-11-03',fundingAccount:'bank'}],
    accountingNotes:[{id:'advance',principalAmount:70,date:'2026-11-03',payments:[]}]
  });
  let ledger=opening(rows);
  const unresolved=bank.balance(ledger,rows,'bank','2026-11-30').unresolved;
  assert.equal(unresolved.length,4);
  for(const item of unresolved){
    ledger=append(ledger,rows,{type:'classification',sourceKey:item.key,sourceId:item.id,date:'2026-11-04',evidence:'إثبات '+item.id});
  }
  const snapshot=bank.balance(ledger,rows,'bank','2026-11-30');
  assert.equal(snapshot.amount,44510);
  assert.equal(snapshot.unresolved.length,0);
  const changed=[...rows];
  changed[changed.findIndex(row=>row.id==='expense:expense')]={...rows.find(row=>row.id==='expense:expense'),amount:-21};
  assert.equal(bank.balance(ledger,changed,'bank','2026-11-30').unresolved.length,1);
});

test('observed differences and explanatory settlements never alter calculated funds',()=>{
  const rows=[];
  let ledger=opening(rows,'300');
  ledger=append(ledger,rows,{type:'reconciliation',date:'2026-11-30',amount:'200'});
  const match=ledger.events.at(-1);
  assert.equal(match.status,'open');
  assert.equal(match.difference,-10000);
  ledger=append(ledger,rows,{type:'settlement',date:'2026-12-01',matchId:match.id,evidence:'الفرق قيد التحقيق'});
  assert.equal(bank.balance(ledger,rows,'bank','2026-12-01').amount,30000);
  assert.equal(ledger.events.find(row=>row.id===match.id).difference,-10000);
  assert.throws(()=>append(ledger,rows,{type:'close',date:'2026-11-30'}),/تطابق مؤكد/);
});

test('monthly close requires a matched month-end and detects late backdated changes',()=>{
  const rows=[];
  let ledger=append(opening(rows),rows,{type:'reconciliation',date:'2026-11-30',amount:'١٠٠٫١٠'});
  assert.throws(()=>append(ledger,rows,{type:'reconciliation',date:'2026-11-30',amount:'100.10'}),/مسجلة سابقًا/);
  const updated=resort.buildMovements({expenses:[{id:'late',amount:10,date:'2026-11-30',fundingAccount:'bank'}]});
  assert.equal(bank.review(ledger,updated,'bank','2026-11-30').changed.length,1);
  assert.throws(()=>append(ledger,updated,{type:'close',date:'2026-11-30'}),/تطابق مؤكد/);
  ledger=append(ledger,updated,{type:'reconciliation',date:'2026-11-30',amount:'90.10'});
  ledger=append(ledger,updated,{type:'close',date:'2026-11-30'});
  assert.equal(ledger.events.at(-1).report.outgoing,1000);
  assert.throws(()=>append(ledger,updated,{type:'close',date:'2026-11-30'}),/مسجل/);
});

test('verified transfer posts opposite sides without becoming income or expense',()=>{
  let ledger=append(opening([]),[],{type:'opening',account:'cash',amount:'0'});
  ledger=append(ledger,[],{type:'verified_movement',kind:'transfer',date:'2026-11-10',amount:'10',evidence:'TR-1'});
  assert.equal(bank.balance(ledger,[],'bank','2026-11-10').amount,9010);
  assert.equal(bank.balance(ledger,[],'cash','2026-11-10').amount,1000);
  assert.throws(()=>append(ledger,[],{type:'verified_movement',kind:'transfer',date:'2026-11-10',amount:'10',evidence:'TR-1'}),/موثق سابقًا/);
  assert.throws(()=>append(ledger,[],{type:'verified_movement',kind:'bank_fee',date:'2026-11-10',amount:'10',evidence:'OTHER'}),/حركة بالقيمة/);
  assert.deepEqual(bank.mergeHistory(ledger,null),ledger);
});

test('statement review identifies unmatched and ambiguous entries without posting anything',()=>{
  const rows=[
    {id:'1',date:'2026-11-01',amount:1000},
    {id:'2',date:'2026-11-01',amount:1000},
    {id:'3',date:'2026-11-02',amount:-500}
  ];
  const result=bank.compareStatement('2026-11-01, 10\n2026-11-02, -5\n2026-11-03, -9',rows);
  assert.equal(result.ambiguous.length,1);
  assert.equal(result.unmatched.length,1);
  assert.equal(result.missing.length,2);
  assert.equal(rows.length,3);
  assert.throws(()=>bank.compareStatement('2026-02-30, 1',rows),/صيغة السطر/);
});

test('duplicate movements prevent a match even when ledger balance equals actual balance',()=>{
  const rows=resort.buildMovements({bookings:[{id:'dup',payments:[
    payment('same',20,'transfer','2026-11-03'),payment('same',20,'transfer','2026-11-03')
  ]}]});
  const ledger=append(opening(rows,'0'),rows,{type:'reconciliation',amount:'0',date:'2026-11-03'});
  assert.equal(ledger.events.at(-1).status,'open');
  assert.equal(ledger.events.at(-1).unresolved,2);
});

test('a later contradictory bank observation prevents closing an earlier matched month',()=>{
  let ledger=append(opening([]),[],{type:'reconciliation',date:'2026-11-30',amount:'100.10'});
  ledger=append(ledger,[],{type:'reconciliation',date:'2026-11-30',amount:'100.09'});
  assert.throws(()=>append(ledger,[],{type:'close',date:'2026-11-30'}),/تطابق مؤكد/);
});

test('audit observations retain affected area and actor without touching the balance',()=>{
  const ledger=append(opening([]),[],{type:'issue',date:'2026-11-30',area:'المصروفات',evidence:'تعذر تأكيد حساب حركة'});
  assert.equal(ledger.events.at(-1).area,'المصروفات');
  assert.equal(ledger.events.at(-1).actor,'manager');
  assert.equal(bank.balance(ledger,[],'bank','2026-11-30').amount,10010);
});

test('a difference can suggest a recorded bank movement or an unclassified movement without posting either',()=>{
  const rows=resort.buildMovements({expenses:[
    {id:'known',amount:20,date:'2026-11-03',fundingAccount:'bank'},
    {id:'unverified',amount:20,date:'2026-11-04'}
  ]});
  const ledger=opening(rows,'100');
  const review=bank.review(ledger,rows,'bank','2026-11-30');
  assert.deepEqual(bank.differenceCandidates(review,2000).map(row=>row.id),['expense:known']);
  assert.deepEqual(bank.differenceCandidates(review,-2000).map(row=>row.id),['expense:unverified']);
  assert.equal(review.amount,8000);
});
