(()=>{
'use strict';

const Core=window.BankReconciliationCore;
const panel=document.getElementById('bankReconciliation');
if(!Core||!panel)return;
const form=panel.querySelector('form');
const fields=form.elements;
const accountNames={bank:'البنك',cash:'النقدية'};
const types={opening:'رصيد افتتاحي',reconciliation:'مطابقة',classification:'توثيق حركة',settlement:'توثيق تسوية',close:'إقفال شهري',verified_movement:'إثبات حركة',issue:'خلل مالي'};
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Riyadh'}).format(new Date());
const money=value=>value===null?'بانتظار اعتماد الافتتاحي':new Intl.NumberFormat('ar-SA',{style:'currency',currency:'SAR'}).format(value/100);
const time=value=>new Intl.DateTimeFormat('ar-SA',{calendar:'gregory',dateStyle:'short',timeStyle:'short',timeZone:'Asia/Riyadh'}).format(new Date(value));
const dayOffset=(date,delta)=>{
  const day=new Date(date+'T12:00:00Z');
  day.setUTCDate(day.getUTCDate()+delta);
  return day.toISOString().slice(0,10);
};
const get=id=>panel.querySelector('#'+id);
const privacy=element=>{element.classList.add('resort-account-money');return element};
fields.date.value=today();
let busy=false;
let sources=[];
let reportSnapshot=null;

function option(value,label){return new Option(label,value)}
function setOptions(select,options){
  const previous=select.value;
  select.replaceChildren(...options);
  if([...select.options].some(row=>row.value===previous))select.value=previous;
}
function list(target,items){
  target.replaceChildren(...items.map(label=>{
    const row=document.createElement('li');
    privacy(row).textContent=label;
    return row;
  }));
}
function updateFields(){
  const type=fields.type.value;
  for(const [name,visible] of Object.entries({
    amount:['opening','reconciliation','verified_movement'].includes(type),kind:type==='verified_movement',source:type==='classification',match:type==='settlement',area:type==='issue'
  })){
    fields[name].closest('label').hidden=!visible;
    fields[name].disabled=!visible;
    fields[name].required=visible;
  }
  get('bankEvidenceLabel').textContent=type==='issue'?'وصف الخلل وسببه إن عُرف وما تم بشأنه':'مرجع الإثبات أو سبب التسوية';
  get('bankAmountLabel').textContent=type==='verified_movement'?'مبلغ الحركة بالريال':'الرصيد الفعلي بالريال';
  if(type==='verified_movement')get('bankDateHelp').textContent='أثبت فقط حركة منفذة بمستند مستقل. إذا كانت موجودة في النظام، وثّق حسابها وتاريخها من شاشة المطابقة.';
  else if(type==='opening')get('bankDateHelp').textContent='استخدم الرصيد المثبت في نهاية تاريخ الافتتاح.';
  else if(type==='classification')get('bankDateHelp').textContent='استخدم تاريخ تنفيذ الحركة في البنك أو الصندوق.';
  else if(type==='reconciliation')get('bankDateHelp').textContent='قارن مع الرصيد الفعلي حتى نهاية اليوم المحدد. عند المطابقة خلال اليوم استخدم الأرصدة بعد إدخال حركات اليوم حتى وقت المراجعة.';
  else get('bankDateHelp').textContent='';
}
function render({recovered=false}={}){
  updateFields();
  const context=window.adwaaBankContext?.();
  if(!context?.state)return;
  const {state,ready}=context;
  const ledger=Core.normalize(state.bankReconciliation);
  sources=window.ResortAccountCore.buildMovements(state);
  const account=fields.account.value;
  const date=Core.validDate(fields.date.value)?fields.date.value:today();
  const review=Core.review(ledger,sources,account,date);
  const selectedPeriod=get('bankReportPeriod').value;
  const from=selectedPeriod==='day'?date:selectedPeriod==='week'?dayOffset(date,-6):date.slice(0,7)+'-01';
  const report=Core.report(ledger,sources,account,from,date);
  reportSnapshot={account,...report,
    latestMatch:review.last?{date:review.last.date,actual:review.last.actual,calculated:review.last.amount}:null,
    currency:'SAR',amountUnit:'halala'};
  get('bankExportReport').disabled=!ready;
  const openMatches=ledger.events.filter(row=>row.account===account&&row.type==='reconciliation'&&row.status==='open'&&
    !ledger.events.some(later=>later.account===account&&later.type==='reconciliation'&&later.status==='matched'&&later.date>=row.date&&later.at>row.at));
  const observation=ledger.events.findLast(event=>event.type==='reconciliation'&&event.account===account&&event.date===date);
  const candidates=observation?.status==='open'?Core.differenceCandidates(review,observation.actual-review.amount):[];
  const labels={
    bankOpening:review.opening?money(review.opening.amount)+' · '+review.opening.date:'بانتظار الاعتماد',
    bankCalculated:money(review.amount),
    bankUnresolved:String(review.unresolved.length),
    bankReportTotals:`${from} إلى ${date} · داخل ${money(report.incoming)} · خارج ${money(report.outgoing)} · ${report.movements} حركة`,
    bankLastMatched:review.last?`آخر مطابقة ناجحة ${review.last.date} · ${time(review.last.at)}`:'بانتظار أول مطابقة ناجحة',
    bankChanged:review.changed.length?`تغيّرت ${review.changed.length} حركة سبق أن أثرت على فترة مطابقة. راجع التغييرات وكشف الحساب.`:''
  };
  for(const [id,label] of Object.entries(labels))get(id).textContent=label;
  get('bankSubmit').disabled=busy||!ready;
  if(recovered)get('bankSaveStatus').textContent='تم التحقق من حفظ العملية التي كانت معلقة. تجدها في السجل.';
  setOptions(fields.source,[option('','اختر حركة'),...sources.map(row=>option(row.id,`${row.effectiveDate||'تاريخ غير متحقق'} · ${row.label} · ${money(Math.round(row.amount*100))}`))]);
  setOptions(fields.match,[option('','اختر مطابقة'),...openMatches.map(event=>option(event.id,`${event.date} · فرق ${money(event.difference)}`))]);
  list(get('bankReviewRows'),[
    ...candidates.map(row=>`سبب محتمل · ${row.label} · ${row.reason}`),
    ...review.unresolved.map(row=>`${row.label} · ${row.date||'تاريخ غير متحقق'} · ${row.reason} · ${money(Math.round(row.amount*100))}`),
    ...review.recent.map(row=>`${row.date} · ${row.label} · ${money(row.amount)}`),
    ...review.changed.filter(id=>!review.rows.some(row=>row.id===id)).map(id=>`حركة من مطابقة سابقة لم تعد ضمن الرصيد · ${id}`)
  ]);
  list(get('bankHistory'),ledger.events.filter(event=>event.account===account).slice().reverse().map(event=>{
    const base=`${types[event.type]||event.type} · ${event.date} · سُجلت ${time(event.at)} · ${event.evidence}`;
    if(event.type==='issue')return `${base} · القسم المتأثر: ${event.area}`;
    if(event.type==='reconciliation')return `${base} · ${event.status==='matched'?'مطابقة':'تحتاج مراجعة'} · الفعلي ${money(event.actual)} · المحاسبي ${money(event.amount)} · الفرق ${money(event.difference)}`;
    if(event.type==='close')return `${base} · رصيد الإقفال ${money(event.report.amount)}`;
    if(['opening','verified_movement'].includes(event.type))return `${base} · ${money(event.amount)}`;
    return base;
  }));
}
form.addEventListener('change',render);
get('bankReportPeriod').addEventListener('change',render);
get('bankExportReport').addEventListener('click',()=>{
  if(!reportSnapshot||!window.adwaaBankContext()?.ready)return;
  window.download(`adwaa-${reportSnapshot.account}-${reportSnapshot.to}.json`,JSON.stringify(reportSnapshot,null,2),'application/json');
});
function clearComparison(){
  get('bankStatementStatus').textContent='';
  list(get('bankStatementRows'),[]);
}
fields.account.addEventListener('change',clearComparison);
get('bankStatement').addEventListener('input',clearComparison);
get('bankCompareStatement').addEventListener('click',()=>{
  clearComparison();
  const state=window.adwaaBankContext().state;
  const rows=Core.project(state.bankReconciliation,sources).rows.filter(row=>row.account===fields.account.value);
  try{
    const result=Core.compareStatement(get('bankStatement').value,rows);
    get('bankStatementStatus').textContent='المقارنة بالتاريخ والمبلغ. تراجع البنود المتشابهة باستخدام رقم المرجع.';
    list(get('bankStatementRows'),[
      ...result.unmatched.map(row=>`في الكشف فقط · ${row.date} · ${money(row.amount)}`),
      ...result.missing.map(row=>`في النظام فقط · ${row.date} · ${row.label} · ${money(row.amount)}`),
      ...result.ambiguous.map(row=>`أكثر من مرشح · ${row.date} · ${money(row.amount)}`)
    ]);
    if(!result.unmatched.length&&!result.missing.length&&!result.ambiguous.length)get('bankStatementStatus').textContent='تطابقت البنود المدخلة بالتاريخ والمبلغ.';
  }catch(error){get('bankStatementStatus').textContent=error.message}
});

form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy)return;
  busy=true;
  const status=get('bankSaveStatus');
  status.textContent='جارٍ التحقق والحفظ…';
  const values=Object.fromEntries(new FormData(form));
  const row=sources.find(item=>item.id===values.source);
  try{
    render();
    const saved=await window.saveAdwaaBankEvent({...values,sourceId:row?.id,sourceKey:row&&Core.sourceKey(row),matchId:values.match});
    fields.evidence.value='';
    if(fields.amount.value)fields.amount.value='';
    status.textContent=saved.type==='reconciliation'
      ? `تم الحفظ · الفعلي ${money(saved.actual)} · المحاسبي ${money(saved.amount)} · الفرق ${money(saved.difference)}`
      : 'تم تأكيد الحفظ والمزامنة.';
  }catch(error){status.textContent=error.message}
  finally{busy=false;render()}
});
window.renderBankReconciliation=render;
render();
})();
