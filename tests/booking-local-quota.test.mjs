import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const writer=html.slice(html.indexOf('function pendingCoreKey'),html.indexOf('async function persist(){'));
function harness({offline=false,unknownCache=false,tooLarge=false,changedPending=false}={}){
  const baseline={bookings:[{id:'existing',date:'2026-12-24',paid:450,total:900}],expenses:[{id:'expense',amount:50}]};
  const snapshot=structuredClone(baseline);snapshot.bookings.push({id:'family',recordType:'family',date:'2026-12-31',paid:0,total:0});
  const cache=JSON.stringify(unknownCache?{unsaved:'must survive'}:baseline);
  const storage=new Map([['adwaaDB',cache],['auth-token','keep'],['adwaaPendingCore:other-project:/other:other-user','keep'],['backup-history','keep']]);
  const removed=[];let writes=0,remote=baseline;
  const builder={eq(){return builder},select(){return builder},maybeSingle:async()=>offline?{error:{message:'offline'}}:{data:{data:remote,updated_at:'new-revision'}}};
  const ctx=vm.createContext({console,Date,JSON,Error,currentUser:{id:'owner'},SUPABASE_PROJECT_REF:'test',location:{pathname:'/'},STATE_ROW_ID:'main',
    coreRevision:'base-revision',coreWriteInFlight:false,lastConfirmedRemoteHash:JSON.stringify(baseline),dataStateHash:async data=>{
      if(changedPending)storage.set('adwaaPendingCore:test:/:owner','newer edit');return JSON.stringify(data);
    },
    localStorage:{getItem:key=>storage.get(key)??null,setItem(key,value){
      if(key.startsWith('adwaaPendingCore:test:')&&(storage.has('adwaaDB')||tooLarge)){
        const error=new Error('The quota has been exceeded.');error.name='QuotaExceededError';throw error;
      }
      storage.set(key,value);
    },removeItem:key=>{removed.push(key);storage.delete(key)}},
    supabaseClient:{from(){return{update(payload){writes++;if(!offline)remote=structuredClone(payload.data);return builder},select(){return builder}}}}
  });
  vm.runInContext(writer,ctx);
  return {ctx,storage,removed,snapshot,baseline,cache,get writes(){return writes},get remote(){return remote},save:()=>ctx.writeCoreSnapshot(snapshot)};
}
test('quota replaces only confirmed rebuildable cache and verifies the complete cloud snapshot',async()=>{
  const h=harness();const result=await h.save();
  assert.deepEqual(result.data,h.snapshot);assert.equal(h.writes,1);
  assert.deepEqual(h.remote.bookings[0],h.baseline.bookings[0]);assert.deepEqual(h.remote.expenses,h.baseline.expenses);
  assert.deepEqual(h.removed,['adwaaDB','adwaaPendingCore:test:/:owner']);
  for(const key of ['auth-token','backup-history','adwaaPendingCore:other-project:/other:other-user'])assert.equal(h.storage.get(key),'keep');
  assert.equal(h.ctx.coreWriteInFlight,false);
});
test('failed connection keeps durable pending family record for recovery after reload',async()=>{
  const h=harness({offline:true});await assert.rejects(h.save());
  const pending=JSON.parse(h.storage.get('adwaaPendingCore:test:/:owner'));
  assert.deepEqual(pending.snapshot,h.snapshot);assert.equal(pending.revision,'base-revision');
  assert.deepEqual(h.remote,h.baseline);assert.equal(h.ctx.coreWriteInFlight,false);
});
test('an unconfirmed local cache is never removed to make room',async()=>{
  const h=harness({unknownCache:true});await assert.rejects(h.save(),{code:'LOCAL_PENDING_STORAGE_FAILED'});
  assert.equal(h.storage.get('adwaaDB'),h.cache);assert.equal(h.writes,0);assert.deepEqual(h.removed,[]);
});
test('if the pending snapshot cannot fit, restore the cache and never write the cloud',async()=>{
  const h=harness({tooLarge:true});await assert.rejects(h.save(),{code:'LOCAL_PENDING_STORAGE_FAILED'});
  assert.equal(h.storage.get('adwaaDB'),h.cache);assert.equal(h.writes,0);assert.equal(h.ctx.coreWriteInFlight,false);
});
test('a concurrent newer pending edit survives quota recovery',async()=>{
  const h=harness({changedPending:true});await assert.rejects(h.save(),/تغيرت البيانات المحلية/);
  assert.equal(h.storage.get('adwaaDB'),h.cache);assert.equal(h.storage.get('adwaaPendingCore:test:/:owner'),'newer edit');assert.equal(h.writes,0);
});
