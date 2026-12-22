(function(root){
'use strict';
const entity='مطابقة البنك';
const cents=n=>Math.round(n*100);
function parseBalance(raw){
  const s=String(raw).trim().replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632))
    .replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[٫,،]/g,'.').replace(/٬(?=\d{3}(?:\.|$))/,'');
  if(!/^-?\d{1,12}(?:\.\d{1,2})?$/.test(s))return null;
  const [whole,part='']=s.replace('-','').split('.');
  return (s.startsWith('-')?-1:1)*(Number(whole)*100+Number(part.padEnd(2,'0')));
}
function snapshot(state,core){
  const d=core.balanceDetails(state),a=core.advanceTotals(state);
  return {book:cents(d.balance),count:d.movements.length,inflow:cents(d.inflow),outflow:cents(d.outflow),
    baseAt:d.calibration?.at||'',principal:cents(a.principal),repaid:cents(a.repaid),due:cents(a.outstanding)};
}
function sameBasis(a,b){
  return ['book','count','inflow','outflow','baseAt'].every(k=>a[k]===b[k]);
}
function matches(log){
  return (log||[]).filter(r=>r.entity===entity&&r.after?.version===1&&
    Number.isSafeInteger(r.after.actual)&&Number.isSafeInteger(r.after.book)&&
    r.after.delta===r.after.actual-r.after.book);
}
const api={parseBalance,snapshot,sameBasis,matches};
if(typeof module==='object'&&module.exports){module.exports=api;return}
const panel=document.getElementById('bankMatch');
if(!panel)return;
root.AdwaaBankMatch=api;
const el=id=>panel.querySelector('#bm'+id),form=el('Form'),input=form.elements.actual,button=form.querySelector('button');
const ctx=()=>root.__adwaaReconciliationContext?.();
const fmt=new Intl.NumberFormat('ar-SA-u-nu-latn',{minimumFractionDigits:2,maximumFractionDigits:2});
const amount=n=>Number.isSafeInteger(n)?fmt.format(n/100)+' ر.س':'—';
const when=at=>new Date(at).toLocaleString('ar-SA-u-ca-gregory-nu-latn',{timeZone:'Asia/Riyadh',dateStyle:'short',timeStyle:'short'});
const difference=n=>n===0?'متطابق':(n>0?'البنك أعلى بـ ':'البنك أقل بـ ')+amount(Math.abs(n));
let busy=false,owner='',preview=null;
function feedback(message,warn=false){
  el('Feedback').textContent=message;
  el('Feedback').dataset.warn=String(warn);
}
function showHistory(log){
  const items=[];
  for(const r of log){
    const match=matches([r])[0]?.after;
    if(!match&&!['رصيد حساب المنتجع','حركة رصيد المنتجع'].includes(r.entity))continue;
    const li=document.createElement('li'),head=document.createElement('b'),info=document.createElement('span');
    head.textContent=[match?entity:r.action+' · '+r.entity,when(r.at),r.user].filter(Boolean).join(' · ');
    info.textContent=match?['البنك '+amount(match.actual),'النظام '+amount(match.book),difference(match.delta),match.memo].filter(Boolean).join(' · '):r.details;
    li.append(head,info);items.push(li);
  }
  el('Log').replaceChildren(...(items.length?items:['لا توجد مطابقات أو تسويات مسجّلة.']));
}
function updatePreview(){
  const context=ctx(),actual=parseBalance(input.value);
  if(!context?.currentUser||actual===null){
    preview=null;feedback(input.value?'أدخل مبلغًا صحيحًا حتى منزلتين عشريتين.':'',!!input.value);return;
  }
  preview=snapshot(context.db,root.ResortAccountCore);
  feedback(difference(actual-preview.book),actual!==preview.book);
}
api.render=function(){
  const context=ctx();
  if(panel.hidden||!context?.currentUser||!root.ResortAccountCore)return;
  if(owner!==context.currentUser.id){owner=context.currentUser.id;form.reset();preview=null;feedback('')}
  const state=context.db,now=snapshot(state,root.ResortAccountCore);
  const last=matches(state.auditLog)[0],saved=last?.after;
  for(const k of ['book','principal','repaid','due'])el(k[0].toUpperCase()+k.slice(1)).textContent=amount(now[k]);
  el('Actual').textContent=amount(saved?.actual);
  el('Difference').textContent=saved?difference(saved.delta):'—';
  const stale=saved&&!sameBasis(now,saved);
  const pending=busy||!remoteReady||!!readPendingCoreSnapshot();
  el('State').textContent=pending?'بانتظار المزامنة':!saved?'بانتظار أول مطابقة':stale?'حدّث رصيد البنك':saved.delta?'فرق يحتاج مراجعة':'متطابق';
  el('State').dataset.warn=String(!!(pending||stale||saved?.delta));
  el('When').textContent=last?'آخر تسجيل بتوقيت الرياض · '+when(last.at)+' · رصيد النظام وقتها '+amount(saved.book):'أدخل الرصيد الظاهر الآن في تطبيق البنك.';
  showHistory(state.auditLog||[]);
  if(input.value&&!busy&&preview&&!sameBasis(now,preview)){
    preview=null;feedback('تغيّرت الحركات. راجع الرصيد وأعد إدخاله.',true);
  }
};
input.addEventListener('input',updatePreview);
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy)return;
  const context=ctx(),actual=parseBalance(input.value);
  if(!context?.currentUser||context.currentUser.id!==owner||!remoteReady||coreWriteInFlight||readPendingCoreSnapshot()){
    feedback('أكمل المزامنة قبل تسجيل المطابقة.',true);return;
  }
  if(actual===null){updatePreview();return}
  const now=snapshot(context.db,root.ResortAccountCore);
  if(!preview||!sameBasis(now,preview)){
    updatePreview();feedback('تغيّر الرصيد. '+difference(actual-now.book)+'، اضغط مجددًا للتأكيد.',true);return;
  }
  const memo=form.elements.memo.value.trim().slice(0,160);
  const last=matches(context.db.auditLog)[0];
  if(last&&sameBasis(last.after,now)&&last.after.actual===actual&&last.after.memo===memo&&Date.now()-Date.parse(last.at)<60000){
    feedback('هذه المطابقة مسجلة بالفعل.');return;
  }
  const entry={version:1,...now,actual,delta:actual-now.book,memo};
  busy=true;button.disabled=true;input.disabled=true;form.elements.memo.disabled=true;
  feedback('جارٍ تأكيد الحفظ…');
  let id,confirmed=false;
  try{
    root.addAudit('تسجيل',entity,entry.delta?'فرق قيد المراجعة':'تطابق الرصيد',null,entry);
    id=context.db.auditLog[0].id;
    const ok=await context.persist();
    if(!ok){feedback('لم يتأكد الحفظ. راجع الحساب والاتصال قبل إعادة المحاولة.',true);return}
    confirmed=true;
    form.reset();preview=null;feedback('تم حفظ المطابقة دون تغيير الرصيد.');
  }catch(_){feedback('تعذر تأكيد الحفظ. راجع حالة المزامنة.',true)}
  finally{
    if(!confirmed&&id&&!readPendingCoreSnapshot()){
      const current=ctx();
      if(current?.currentUser?.id===owner)current.db.auditLog=current.db.auditLog.filter(row=>row.id!==id);
    }
    busy=false;button.disabled=false;input.disabled=false;form.elements.memo.disabled=false;api.render()}
});
})(globalThis);
