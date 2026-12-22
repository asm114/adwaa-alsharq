/* Read-only cash-basis year report. Never use a booking's stay date as its payment date. */
(function(root){
'use strict';
const arr=value=>Array.isArray(value)?value:[];
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'});
function riyadhDay(value){
  const parts=Object.fromEntries(formatter.formatToParts(value).map(({type,value})=>[type,value]));
  return [parts.year,parts.month,parts.day].join('-');
}
function recordedDay(value){
  if(typeof value!=='string')return '';
  const day=value.slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return '';
  const check=new Date(day+'T00:00:00Z');
  if(!Number.isFinite(+check)||check.toISOString().slice(0,10)!==day)return '';
  if(value===day)return day;
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d\d:\d\d)$/i.test(value))return '';
  const stamp=new Date(value);
  return Number.isFinite(+stamp)?riyadhDay(stamp):'';
}
const kindGroups={
  booking_payment:'income', subscription_payment:'income',
  expense:'expense', maintenance_payment:'expense', salary_payment:'expense',
  customer_refund:'refund', commission_transfer:'commission'
};
function originalDates(state,core){
  const dates=new Map(), put=(id,date)=>dates.set(id,recordedDay(date));
  for(const row of arr(state?.bookings)){
    arr(row.payments).filter(p=>core.num(p?.amount)>0).forEach((p,i)=>put('booking-payment:'+String(row.id??'')+':'+String(p.id||i),p.date));
    put('booking-refund:'+String(row.id??''),row.depositCancellation?.recordedAt);
    put('commission:booking:'+String(row.id??''),row.commissionSnapshot?.receivedAt||row.commissionReceivedAt);
  }
  for(const row of arr(state?.subscriptions)){
    arr(row.paymentHistory).filter(p=>core.num(p?.amount)>0).forEach((p,i)=>put('subscription-payment:'+String(row.id??'')+':'+String(p.id||i),p.date));
    put('commission:subscription:'+String(row.id??''),row.commissionSnapshot?.receivedAt||row.commissionReceivedAt);
  }
  for(const row of arr(state?.expenses))put('expense:'+String(row.id??''),row.date);
  return dates;
}
function annualReport(state,core,selectedYear,now=new Date()){
  const today=riyadhDay(now),currentYear=today.slice(0,4);
  const years=new Set([currentYear]), transactions=[], undated=[];
  const dates=originalDates(state,core);
  for(const row of core.buildMovements(state)){
    const group=kindGroups[row.kind];
    if(!group)continue;
    const date=dates.get(row.id)||'';
    const entry={...row,date,group};
    if(!date){undated.push(entry);continue}
    if(date>today)continue;
    years.add(date.slice(0,4));
    transactions.push(entry);
  }
  const year=years.has(selectedYear)?selectedYear:currentYear;
  const entries=transactions.filter(row=>row.date.startsWith(year+'-')).sort((a,b)=>b.date.localeCompare(a.date));
  const cents={income:0,expense:0,refund:0,commission:0};
  for(const row of entries)cents[row.group]+=Math.round(Math.abs(row.amount)*100);
  return {year,currentYear,today,years:[...years].sort().reverse(),entries,undated,
    income:cents.income/100,expense:cents.expense/100,refund:cents.refund/100,commission:cents.commission/100,
    net:(cents.income-cents.expense-cents.refund-cents.commission)/100};
}
const api={recordedDay,annualReport};
if(typeof module==='object'&&module.exports){module.exports=api;return}
root.AdwaaAnnualFinance=api;
const panel=document.getElementById('annualFinanceSection');
if(!panel)return;
const select=panel.querySelector('#annualFinanceYear');
const formatterSAR=new Intl.NumberFormat('ar-SA',{style:'currency',currency:'SAR'});
let selected='', lastToday='';
function showEntries(id,rows){
  const list=panel.querySelector(id);
  const nodes=rows.map(row=>{
    const item=document.createElement('li');
    item.className='item';
    const desc=document.createElement('div'), amount=document.createElement('b');
    desc.textContent=[row.date,row.label].filter(Boolean).join(' · ');
    amount.className='money';amount.textContent=formatterSAR.format(row.amount);
    item.append(desc,amount);return item;
  });
  if(!nodes.length){const empty=document.createElement('li');empty.className='empty';empty.textContent='لا توجد حركات مسجلة في هذه السنة';nodes.push(empty)}
  list.replaceChildren(...nodes);
}
api.render=function(){
  const finance=document.getElementById('expenses');
  if(!root.ResortAccountCore||!finance?.classList.contains('active')||panel.hidden)return;
  const state=root.db||(typeof db!=='undefined'?db:null);
  if(!state)return;
  const report=annualReport(state,root.ResortAccountCore,selected);
  lastToday=report.today;
  if([...select.options].map(o=>o.value).join()!==report.years.join()){
    select.replaceChildren(...report.years.map(year=>new Option('مالية '+year,year)));
  }
  select.value=report.year;
  for(const key of ['income','expense','refund','commission','net'])panel.querySelector('[data-annual-total="'+key+'"]').textContent=formatterSAR.format(report[key]);
  showEntries('#annualFinanceExpenses',report.entries.filter(row=>row.group==='expense'));
  showEntries('#annualFinanceReceipts',report.entries.filter(row=>row.group!=='expense'));
  const review=panel.querySelector('#annualFinancePending');
  review.hidden=!report.undated.length;
  panel.querySelector('#annualFinancePendingCount').textContent=String(report.undated.length);
  showEntries('#annualFinanceUndated',report.undated);
};
api.open=function(){selected='';api.render()};
select.addEventListener('change',()=>{selected=select.value;api.render()});
function checkDay(){if(riyadhDay(new Date())!==lastToday)api.render()}
window.addEventListener('focus',checkDay);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkDay()});
setInterval(checkDay,60_000);
checkDay();
})(typeof window==='object'?window:globalThis);
