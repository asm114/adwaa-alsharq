import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source=await readFile(new URL('../index.html',import.meta.url),'utf8');
const section=(start,end)=>{
  const a=source.indexOf(start),b=source.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a);
  return source.slice(a,b);
};
const context=vm.createContext({
  window:{},APP_VERSION:'test',documentStyle:()=>'',
  escapeHtml:value=>String(value),money:value=>`${value} ر.س`,
  bookingEndDate:()=> '2027-01-14',welcomeMessageText:()=>''
});
vm.runInContext(section('function normalizeRecordType(', 'function canSendRemainingReminder(')+
  section('function bookingDocumentHTML(', 'function printBookingDocument(')+
  section('function manualMessageText(', 'async function markManualMessageSent('),context);

const fixture={code:'AD-TEST',name:'عميل تجريبي',phone:'0500000000',date:'2027-01-11',type:'مبيت',stayDays:3,status:'مؤكد',total:1950};
for(const [paid,expected] of [[500,'1450 ر.س'],[1950,'0 ر.س']]){
  test(`العقد للسداد ${paid===1950?'الكامل':'الجزئي'} يذكر المبلغ المدفوع وشروط الإلغاء دون وصفه عربونًا`,()=>{
    const booking={...fixture,paid};
    const html=context.bookingDocumentHTML(booking,'contract');
    assert.doesNotMatch(html,/عربون/);
    assert.match(html,/المبالغ المدفوعة مقابل الحجز، سواء كانت جزئية أو كاملة/);
    assert.match(html,/دون مدة محددة، حسب توفر المواعيد/);
    assert.match(html,/وفق السياسة التي وافق عليها قبل الدفع، وبما لا يخل بحقوقه النظامية/);
    assert.match(html,/استرداد المبلغ المستحق أو إبقائه رصيدًا/);
    assert.match(html,/موافقته الصريحة عليها برسالة أو وسيلة إلكترونية/);
    assert.doesNotMatch(html,/يُعد هذا العقد موقعًا إلكترونيًا من قبله/);
    assert.ok(html.includes(`<span>المدفوع</span><b>${paid} ر.س</b>`));
    assert.ok(html.includes(`<span>المتبقي</span><b>${expected}</b>`));
    const message=context.manualMessageText('contract',booking);
    assert.doesNotMatch(message,/عربون/);
    assert.match(message,/جزئية أو كاملة/);
    assert.match(message,/قبل الدفع وبما لا يخل بالحقوق النظامية/);
  });
}

test('فاتورة الحجز تظل مستقلة عن شروط العقد',()=>{
  const html=context.bookingDocumentHTML({...fixture,paid:1950},'invoice');
  assert.match(html,/بيان الفاتورة/);
  assert.doesNotMatch(html,/شروط الحجز|سياسة الإلغاء/);
});
