import { createHandler } from '../customer-portal/supabase/functions/customer-portal-occupancy/handler.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const origin='https://booking.isolated.test';
const core='https://aaaaaaaaaaaaaaaaaaaa.supabase.co';
const portal='https://bbbbbbbbbbbbbbbbbbbb.supabase.co';
const syntheticToken='a'.repeat(64);
const allowedEnv={
  OCCUPANCY_ENABLED:'true', SUPABASE_URL:portal, OCCUPANCY_PORTAL_URL:portal,
  OCCUPANCY_CORE_URL:core, OCCUPANCY_CORE_PUBLISHABLE_KEY:'sb_publishable_synthetic',
  OCCUPANCY_CORE_READER_TOKEN:syntheticToken, OCCUPANCY_ALLOWED_ORIGINS:origin
};
const interval={start_date:'2026-12-01',end_date:'2026-12-31'};
function setup({env={},reply,overrideOrigin=origin,now='2026-12-16T23:00:00Z'}={}) {
  const requests=[];
  const handler=createHandler({
    getEnv:key=>({...allowedEnv,...env})[key],
    now:()=>new Date(now),
    request:async (url,options)=>{
      requests.push({url,options});
      if(typeof reply==='function') return reply();
      return Response.json(reply??['2026-12-22','2026-12-21']);
    }
  });
  const run=(value=interval,method='POST',raw=false)=>handler(new Request('https://edge.isolated.test',{
    method,headers:{'Origin':overrideOrigin,'Content-Type':'application/json'},
    ...(method==='POST'?{body:raw?value:JSON.stringify(value)}:{})
  }));
  return {run,requests};
}

test('fetches only the named Core RPC and returns a date-only uncached response',async()=>{
  const {run,requests}=setup();
  const response=await run();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'),origin);
  assert.deepEqual(await response.json(),{...interval,occupied_dates:['2026-12-21','2026-12-22']});
  assert.equal(requests[0].url,core+'/rest/v1/rpc/customer_portal_core_occupancy');
  assert.deepEqual(JSON.parse(requests[0].options.body),{
    p_start_date:interval.start_date,p_end_date:interval.end_date,p_reader_token:syntheticToken
  });
  assert.equal(requests[0].options.headers.apikey,'sb_publishable_synthetic');
  assert.equal(requests[0].options.redirect,'error');
});

test('supports allowed preflight but rejects alternate origins before a Core call',async()=>{
  const good=setup();
  assert.equal((await good.run(undefined,'OPTIONS')).status,204);
  assert.equal((await good.run(undefined,'GET')).status,405);
  assert.equal(good.requests.length,0);
  const bad=setup({overrideOrigin:'https://unapproved-preview.isolated.test'});
  const response=await bad.run();
  assert.equal(response.status,403);
  assert.equal(response.headers.get('access-control-allow-origin'),null);
  assert.equal(bad.requests.length,0);
});

test('fails closed when explicitly disabled, mispaired, or supplied a non-publishable key',async()=>{
  for(const env of [
    {OCCUPANCY_ENABLED:'false'},
    {SUPABASE_URL:'https://cccccccccccccccccccc.supabase.co'},
    {OCCUPANCY_CORE_URL:portal},
    {OCCUPANCY_CORE_URL:core+'/redirect'},
    {OCCUPANCY_CORE_PUBLISHABLE_KEY:'sb_secret_synthetic'},
    {OCCUPANCY_CORE_READER_TOKEN:'misconfigured'}
  ]) {
    const {run,requests}=setup({env});
    assert.equal((await run()).status,503);
    assert.equal(requests.length,0);
  }
});

test('rejects malformed, excessive, reversed, invalid-calendar or out-of-window requests',async()=>{
  const {run,requests}=setup();
  for(const window of [
    {start_date:'2026-11-01',end_date:'2027-01-02'},
    {start_date:'2026-12-18',end_date:'2026-12-16'},
    {start_date:'2026-11-31',end_date:'2026-12-16'},
    {start_date:'2026-10-15',end_date:'2026-10-15'},
    {start_date:'2028-01-01',end_date:'2028-01-01'},
    {...interval,projectUrl:core},
  ]) assert.equal((await run(window)).status,400);
  assert.equal((await run('x'.repeat(513),'POST',true)).status,400);
  assert.equal(requests.length,0);
});

test('only returns 200 for a valid complete data shape, including a confirmed empty set',async()=>{
  for(const reply of [
    {bookings:[]},
    ['2026-11-30'],
    ['2026-12-22','2026-12-22'],
    [null],
    ()=>new Response('synthetic private detail',{status:500}),
    ()=>{throw Error('synthetic private detail');}
  ]) {
    const {run}=setup({reply});
    const response=await run();
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{error:'availability_unavailable'});
  }
  const {run}=setup({reply:[]});
  assert.deepEqual(await (await run()).json(),{...interval,occupied_dates:[]});
});

test('exact-day recheck sends the same day for both bounds',async()=>{
  const {run,requests}=setup({reply:['2026-12-22']});
  const exact={start_date:'2026-12-22',end_date:'2026-12-22'};
  assert.deepEqual(await (await run(exact)).json(),{...exact,occupied_dates:['2026-12-22']});
  const body=JSON.parse(requests[0].options.body);
  assert.equal(body.p_start_date,body.p_end_date);
});
