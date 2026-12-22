const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const core=require('../resort-account-core.js');
const bank=require('../bank-match.js');
const read=file=>fs.readFileSync(require('node:path').join(__dirname,'..',file),'utf8');
const state=()=>({resortAccount:{calibration:{balance:100,at:'2026-06-01T00:00:00Z'}},
  bookings:[{id:'B',date:'2026-09-01',paid:225,customerCreditApplied:25,payments:[{id:'P',amount:200,createdAt:'2026-06-05T00:00:00Z'}]}],
  expenses:[{id:'E',amount:10.01,date:'2026-06-03'}],accountingNotes:[{id:'A',principalAmount:40,date:'2026-06-05',payments:[{id:'R',date:'2026-06-06',amount:10}]}],auditLog:[]});
test('bank amount entry is strict to one halala',()=>{
  for(const [s,n] of [['١٢٣٫٤٥',12345],['۰',0],['-5.9',-590],['٢٬٠٠٠٫٠١',200001],['10,50',1050]])assert.equal(bank.parseBalance(s),n);
  for(const s of ['','١.٢٣٤','12e2','5.2.2','1,000','1 00','abc','--3'])assert.equal(bank.parseBalance(s),null);
});
test('same current balance as resort ledger and no duplicate deposit or applied credit',()=>{
  const data=state(),before=structuredClone(data),snap=bank.snapshot(data,core);
  assert.equal(snap.book,25999);assert.equal(snap.principal,4000);assert.equal(snap.repaid,1000);assert.equal(snap.due,3000);
  assert.deepEqual(data,before);
  data.expenses.push({amount:10,date:'2026-06-12'});
  assert.ok(!bank.sameBasis(snap,bank.snapshot(data,core)));
});
function setup(){
  const data=state(),nodes={},events={};
  const node=()=>({value:'',dataset:{},append(){},replaceChildren(){},addEventListener(k,fn){events[k]=fn}});
  const input=node(),memo=node(),btn=node(),form={elements:{actual:input,memo},querySelector:()=>btn,reset(){input.value=memo.value=''},addEventListener:node().addEventListener};
  const panel={querySelector:id=>id==='#bmForm'?form:(nodes[id]??=node())};
  const model={db:data,currentUser:{id:'user'},writes:0,async persist(){model.writes++;return true}};
  const context={document:{getElementById:()=>panel,createElement:node},ResortAccountCore:core,
    __adwaaReconciliationContext:()=>model,remoteReady:true,coreWriteInFlight:false,readPendingCoreSnapshot:()=>null,
    db:data,currentUserLabel:()=> 'test',crypto:require('node:crypto')};
  const html=read('index.html');
  vm.createContext(context);
  vm.runInContext(html.slice(html.indexOf('function auditSnapshot('),html.indexOf('function formatDateTime(')),context);
  vm.runInContext(read('bank-match.js'),context);
  const render=context.AdwaaBankMatch.render;
  render();
  return {model,input,memo,btn,nodes,context,render,enter:v=>{input.value=v;events.input()},save:()=>events.submit({preventDefault(){}})};
}
test('save a mismatch, block a double submit, retain history after a new movement',async()=>{
  const h=setup(),before=structuredClone(h.model.db);
  h.enter('٢٥٠');h.memo.value='<test>';
  await Promise.all([h.save(),h.save()]);
  assert.equal(h.model.writes,1);
  const record=bank.matches(h.model.db.auditLog)[0];
  assert.equal(record.after.delta,-999);assert.equal(record.after.memo,'<test>');
  assert.deepEqual({...h.model.db,auditLog:[]},before);
  h.enter('250');h.memo.value='<test>';await h.save();assert.equal(h.model.writes,1);
  h.model.db.expenses.push({amount:5,date:'2026-06-12'});h.render();
  assert.match(h.nodes['#bmState'].textContent,/حدّث/);
  assert.equal(record.after.book,25999);
});
test('stale preview and pending sync never produce a confirmed match',async()=>{
  const h=setup();h.enter('0');h.model.db.expenses.push({date:'2026-06-09',amount:1});await h.save();
  assert.equal(h.model.writes,0);h.context.readPendingCoreSnapshot=()=>({});await h.save();assert.equal(h.model.writes,0);
  h.context.readPendingCoreSnapshot=()=>null;h.model.persist=async()=>false;await h.save();
  assert.match(h.nodes['#bmFeedback'].textContent,/لم يتأكد/);assert.equal(h.input.value,'0');assert.equal(h.model.db.auditLog.length,0);
});
test('finance navigation includes the new panel',()=>{
  const html=read('index.html');assert.match(html,/id="bankMatch"/);assert.match(read('admin-workspace-core.js'),/bankMatch:'bank'/);
  for(const [,id] of read('bank-match.js').matchAll(/el\('([A-Z]\w+)'\)/g))assert.ok(html.includes('id="bm'+id+'"'),id);
});
