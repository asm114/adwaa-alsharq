(function(root){
'use strict';

const accounts=['bank','cash'];
const kinds={other_receipt:'مقبوض آخر',owner_deposit:'إيداع شخصي',owner_withdrawal:'سحب شخصي',bank_fee:'رسم بنكي',transfer:'تحويل بين البنك والنقدية'};
const entries=value=>Array.isArray(value)?value:[];
const accountValid=value=>accounts.includes(value);
const hasText=value=>typeof value==='string'&&value.trim().length>0;
const requireValid=(valid,message)=>{if(!valid)throw new Error(message)};
function validDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
function minor(value){
  const digits=String(value??'').trim()
    .replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632))
    .replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace('٫','.');
  requireValid(/^-?\d+(\.\d{1,2})?$/.test(digits),'أدخل مبلغًا صحيحًا بالريال والهللة.');
  const amount=Math.round(Number(digits)*100);
  requireValid(Number.isSafeInteger(amount),'المبلغ خارج النطاق المدعوم.');
  return amount;
}
function normalize(value){
  return {events:entries(value?.events)};
}
function classify(row){
  if(accountValid(row.account))return row.account;
  if(!['booking_payment','subscription_payment'].includes(row.kind))return null;
  if(['transfer','تحويل بنكي','تحويل'].includes(row.method))return 'bank';
  if(['cash','نقد','نقدي'].includes(row.method))return 'cash';
  return null;
}
function sourceKey(row){
  // Bind classification to the financial evidence, not an incidental edit timestamp.
  return JSON.stringify([row.id,row.kind,row.amount,row.effectiveDate??'',row.account??'',row.method??'']);
}
function project(ledger,sourceRows){
  const classifications=new Map();
  for(const event of normalize(ledger).events){
    if(event.type==='classification')classifications.set(event.sourceId,event);
  }
  const counts=new Map();
  for(const row of sourceRows)counts.set(row.id,(counts.get(row.id)||0)+1);
  const rows=[], unresolved=[];
  for(const row of sourceRows){
    const key=sourceKey(row),assignment=classifications.get(row.id);
    const classified=assignment?.sourceKey===key?assignment:null;
    const date=classified?.date??row.effectiveDate;
    const account=classified?.account??classify(row);
    const amount=Math.round(row.amount*100);
    const duplicate=counts.get(row.id)>1;
    if(duplicate||!Number.isSafeInteger(amount)||!amount||!accountValid(account)||!validDate(date)){
      unresolved.push({...row,account,date,key,reason:duplicate?'معرّف حركة مكرر':!Number.isSafeInteger(amount)||!amount?'المبلغ يحتاج مراجعة':!accountValid(account)?'الحساب يحتاج تحقق':'تاريخ الحركة يحتاج تحقق'});
    }else rows.push({...row,account,date,amount,key});
  }
  for(const event of normalize(ledger).events.filter(row=>row.type==='verified_movement')){
    const base={id:event.id,kind:event.kind,account:event.account,date:event.date,amount:event.amount,
      label:kinds[event.kind],key:event.id,at:event.at,evidence:event.evidence};
    rows.push(base);
    if(event.kind==='transfer')rows.push({...base,id:event.id+':destination',account:event.account==='bank'?'cash':'bank',amount:-event.amount});
  }
  return {rows,unresolved};
}
function balance(ledger,sourceRows,account,asOf){
  const events=normalize(ledger).events;
  const opening=events.find(row=>row.type==='opening'&&row.account===account);
  const {rows,unresolved}=project(ledger,sourceRows);
  const effective=rows.filter(row=>row.account===account&&row.date<=asOf);
  const relevant=unresolved.filter(row=>(!row.account||row.account===account)&&(!validDate(row.date)||row.date<=asOf)&&(!opening||!validDate(row.date)||row.date>opening.date));
  if(!opening||asOf<opening.date)return {opening,amount:null,rows:[],unresolved:relevant};
  const movements=effective.filter(row=>row.date>opening.date);
  return {opening,amount:movements.reduce((sum,row)=>sum+row.amount,opening.amount),rows:movements,unresolved:relevant};
}
function review(ledger,sourceRows,account,asOf){
  const snapshot=balance(ledger,sourceRows,account,asOf);
  const last=normalize(ledger).events.filter(row=>row.type==='reconciliation'&&row.account===account&&row.status==='matched'&&row.date<=asOf)
    .sort((a,b)=>b.date.localeCompare(a.date)||b.at.localeCompare(a.at))[0];
  const signatures=new Map(snapshot.rows.map(row=>[row.id,JSON.stringify([row.date,row.amount,row.key])]));
  const previous=new Map(last?.signatures??[]);
  const changed=last?[...new Set([...signatures.keys(),...previous.keys()])].filter(id=>signatures.get(id)!==previous.get(id)&&
    (!signatures.has(id)||previous.has(id)||snapshot.rows.some(row=>row.id===id&&row.date<=last.date))):[];
  return {...snapshot,last,changed,signatures:[...signatures],recent:snapshot.rows.filter(row=>!last||row.date>last.date||changed.includes(row.id))};
}
function differenceCandidates(snapshot,difference){
  if(!difference)return [];
  return [
    ...snapshot.unresolved.filter(row=>Math.round(row.amount*100)===difference)
      .map(row=>({id:row.id,label:row.label,reason:'حركة تحتاج تحقق وقد تفسر الفرق'})),
    ...snapshot.recent.filter(row=>row.amount===-difference)
      .map(row=>({id:row.id,label:row.label,reason:'حركة في النظام بقيمة الفرق المعاكسة. تحقق من التنفيذ والتاريخ والتكرار.'}))
  ];
}

function report(ledger,sourceRows,account,from,to){
  const snapshot=review(ledger,sourceRows,account,to);
  const rows=snapshot.rows.filter(row=>row.date>=from);
  return {from,to,amount:snapshot.amount,unresolved:snapshot.unresolved.length,
    incoming:rows.reduce((sum,row)=>sum+Math.max(0,row.amount),0),
    outgoing:rows.reduce((sum,row)=>sum+Math.max(0,-row.amount),0),
    movements:rows.length};
}
function append(ledger,sourceRows,input,{id,at,actor,today}){
  const {events}=normalize(ledger);
  requireValid(hasText(id)&&hasText(actor)&&Number.isFinite(Date.parse(at)),'تعذر التحقق من جلسة التدقيق.');
  requireValid(!events.some(row=>row.id===id),'العملية مسجلة سابقًا.');
  const {type,account,date}=input;
  requireValid(accountValid(account)&&validDate(date)&&date<=today,'اختر الحساب وتاريخًا صحيحًا حتى اليوم.');
  const evidence=String(input.evidence??'').trim().slice(0,500);
  requireValid(evidence.length>0,'أدخل مرجع الكشف أو مستند الإثبات.');
  const row={id,at,actor,type,account,date,evidence};
  const snapshot=review(ledger,sourceRows,account,date);
  if(type==='opening'){
    requireValid(!snapshot.opening,'الرصيد الافتتاحي لهذا الحساب معتمد سابقًا.');
    row.amount=minor(input.amount);
  }else if(type==='classification'){
    const matches=sourceRows.filter(item=>item.id===input.sourceId);
    requireValid(matches.length===1&&sourceKey(matches[0])===input.sourceKey,'تغيرت الحركة أو تكرر معرّفها. حدّث القائمة وراجعها.');
    const prior=events.findLast(item=>item.type==='classification'&&item.sourceId===input.sourceId);
    requireValid(prior?.sourceKey!==input.sourceKey||prior.account!==account||prior.date!==date,'هذا التوثيق مسجل سابقًا.');
    Object.assign(row,{sourceId:input.sourceId,sourceKey:input.sourceKey});
  }else if(type==='reconciliation'){
    requireValid(snapshot.amount!==null,'اعتمد رصيدًا افتتاحيًا أسبق أو في يوم المطابقة.');
    const actual=minor(input.amount),difference=actual-snapshot.amount;
    const status=difference===0&&!snapshot.unresolved.length?'matched':'open';
    const prior=events.findLast(item=>item.type==='reconciliation'&&item.account===account);
    requireValid(prior?.date!==date||prior.actual!==actual||prior.status!==status||prior.amount!==snapshot.amount||
      JSON.stringify(prior.signatures)!==JSON.stringify(snapshot.signatures)||prior.unresolved!==snapshot.unresolved.length,'هذه المطابقة مسجلة سابقًا.');
    Object.assign(row,{amount:snapshot.amount,actual,difference,status,lastMatchId:snapshot.last?.id??null,
      signatures:snapshot.signatures,unresolved:snapshot.unresolved.length,changed:snapshot.changed,
      candidates:differenceCandidates(snapshot,difference).map(({id,reason})=>({id,reason}))});
  }else if(type==='verified_movement'){
    const kind=input.kind;
    requireValid(Object.hasOwn(kinds,kind)&&(kind!=='bank_fee'||account==='bank'),'اختر نوع حركة مناسبًا للحساب.');
    const amount=minor(input.amount);
    requireValid(amount>0,'أدخل قيمة موجبة للحركة.');
    requireValid(!events.some(item=>item.evidence===evidence&&['verified_movement','classification'].includes(item.type)),'مرجع هذه الحركة موثق سابقًا.');
    const signed=['bank_fee','owner_withdrawal','transfer'].includes(kind)?-amount:amount;
    const possibleDuplicate=project(ledger,sourceRows).rows.some(item=>item.account===account&&item.date===date&&item.amount===signed);
    requireValid(!possibleDuplicate,'توجد حركة بالقيمة والتاريخ نفسيهما. وثّق الحركة الموجودة أو راجعها قبل إضافة سجل.');
    Object.assign(row,{kind,amount:signed});
  }else if(type==='settlement'){
    const parent=events.find(item=>item.type==='reconciliation'&&item.id===input.matchId&&item.account===account&&item.status==='open');
    requireValid(parent&&date>=parent.date,'اختر مطابقة مفتوحة لهذا الحساب.');
    requireValid(!events.some(item=>item.type==='settlement'&&item.matchId===parent.id&&item.evidence===evidence),'هذا الإثبات مسجل للمطابقة.');
    row.matchId=parent.id;
  }else if(type==='issue'){
    requireValid(hasText(input.area),'اكتب اسم القسم المتأثر.');
    row.area=input.area.trim().slice(0,120);
  }else if(type==='close'){
    const month=date.slice(0,7);
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
    requireValid(date===monthEnd&&date<today,'اختر اليوم الأخير من شهر انتهى.');
    const latest=events.findLast(item=>item.type==='reconciliation'&&item.account===account&&item.date===date);
    requireValid(latest?.status==='matched'&&snapshot.last?.id===latest.id&&snapshot.changed.length===0&&
      !snapshot.unresolved.length,'يلزم تطابق مؤكد في نهاية الشهر دون حركات معلقة أو معدلة.');
    requireValid(!events.some(item=>item.type==='close'&&item.account===account&&item.date===date),'إقفال هذا الشهر مسجل.');
    row.report=report(ledger,sourceRows,account,month+'-01',date);
    row.matchId=snapshot.last.id;
  }else throw new Error('نوع العملية غير معروف.');
  return {events:[...events,row]};
}

function mergeHistory(current,restored){
  const prior=normalize(current).events;
  const byId=new Map(normalize(restored).events.map(event=>[event.id,event]));
  for(const event of prior)byId.set(event.id,event);
  return {events:[...byId.values()].sort((a,b)=>a.at.localeCompare(b.at))};
}

function compareStatement(text,rows){
  requireValid(hasText(text)&&text.length<=50000,'ألصق بنود كشف الحساب أولًا، حتى 50 ألف حرف.');
  const bankRows=text.trim().split(/\r?\n/).map((line,index)=>{
    const [date,amount,...extra]=line.split(',').map(value=>value.trim());
    requireValid(validDate(date)&&amount&&!extra.length,`راجع صيغة السطر ${index+1} من الكشف.`);
    return {date,amount:minor(amount)};
  });
  const remaining=new Map(rows.map(row=>[row.id,row]));
  const unmatched=[],ambiguous=[];
  for(const row of bankRows){
    const matches=[...remaining.values()].filter(item=>item.date===row.date&&item.amount===row.amount);
    if(matches.length===1)remaining.delete(matches[0].id);
    else if(matches.length===0)unmatched.push(row);
    else ambiguous.push(row);
  }
  const dates=bankRows.map(row=>row.date).sort();
  return {unmatched,ambiguous,missing:[...remaining.values()].filter(row=>row.date>=dates[0]&&row.date<=dates.at(-1))};
}

const api={kinds,mergeHistory,compareStatement,differenceCandidates,normalize,project,sourceKey,balance,review,report,append,validDate,minor};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.BankReconciliationCore=api;
})(typeof window==='undefined'?globalThis:window);
