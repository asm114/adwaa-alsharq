import copy,hashlib,json,mimetypes,os,re
from pathlib import Path
from datetime import date as CalendarDate,timedelta
from urllib.parse import urlparse,unquote
from playwright.sync_api import sync_playwright
# Requires Python Playwright, a Chromium executable, and the portal repository
# beside this repository. All application traffic is fulfilled locally or blocked.
ROOT=Path(__file__).resolve().parents[2]
PORTAL=Path(os.environ.get('ADWAA_PORTAL_TEST_REPO',str(ROOT.parent/'adwaa-alsharq-customer-portal')))
OUT=Path(os.environ.get('ADWAA_BROWSER_ARTIFACTS','/tmp/adwaa-family-sync-browser'))
OUT.mkdir(parents=True,exist_ok=True)
ADAPTER=Path(__file__).with_name('supabase-adapter.js')
class Database:
 def __init__(self):
  self.core={'bookings':[{'id':'existing-customer','code':'TEST-EXISTING','name':'Synthetic existing customer','phone':'','date':'2026-10-20','type':'يومي','stayDays':1,'recordType':'customer','status':'غير مؤكد','total':1000,'paid':0,'payments':[],'commissionSnapshot':{'status':'no_commission','amount':0},'createdAt':'2026-10-01T12:00:00Z','updatedAt':'2026-10-01T12:00:00Z'}], 'expenses':[],'maintenanceJobs':[],'subscriptions':[],'accountingNotes':[],'notifications':[],'customerNotes':{},'customerCredits':[],'resortAccount':{'calibration':None,'manualMovements':[]},'settings':{'commissionEnabled':False,'resortStatus':'ready','calendarMode':'both'},'seq':2}
  self.periods=[{'id':'customer-20','start_date':'2026-10-20','end_date':'2026-10-20','source_type':'booking','booking_id':'existing-customer'}, {'id':'manual-22','start_date':'2026-10-22','end_date':'2026-10-22','source_type':'manual','booking_id':None}, {'id':'legacy-23','start_date':'2026-10-23','end_date':'2026-10-23','source_type':'legacy','booking_id':None}, {'id':'unknown-24','start_date':'2026-10-24','end_date':'2026-10-24','source_type':'booking','booking_id':'not-in-local-state'}]
  self.initial=copy.deepcopy(self.periods);self.operations=[];self.fail_insert=False;self.fail_core=False;self.fail_portal_read=False;self.counter=0;self.revision='2026-10-15T12:00:00.000Z'
 def run(self,source,q):
  self.operations.append(copy.deepcopy(q));table=q['table'];op=q['op'];payload=q.get('payload');single=q.get('single')
  def result(data=None,error=None):return {'data':copy.deepcopy(data),'error':error,'count':0}
  def error(message):return result(error={'message':message})
  if table=='app_state':
   if self.fail_core:return error('Isolated core disconnected')
   if op in ['update','upsert','insert']:
    conditions=dict(q['filters'])
    if op=='insert':return error('Synthetic main row already exists')
    assert 'updated_at' in conditions,'unguarded app_state write'
    if 'updated_at' in conditions and conditions['updated_at']!=self.revision:return result()
    if payload and 'data' in payload:self.core=copy.deepcopy(payload['data'])
    self.revision=payload['updated_at']
   row={'id':'main','data':self.core,'updated_at':self.revision}
   return result(row if single else [row])
  if table=='customer_portal_unavailable_periods':
   if op=='select':return error('Isolated portal disconnected') if self.fail_portal_read else result(self.periods)
   matches=lambda row:all(str(row.get(k))==str(v) for k,v in q['filters'])
   if op=='insert':
    if self.fail_insert:return error('Isolated portal insert disconnected')
    assert set(payload)=={'start_date','end_date','source_type','booking_id'},'private field transmitted'
    if any(payload['start_date']<=row['end_date'] and payload['end_date']>=row['start_date'] for row in self.periods):return error('overlap conflict')
    self.counter+=1;row={'id':'synthetic-period-'+str(self.counter),**payload};self.periods.append(row);return result(row if single else [row])
   if op in ['delete','update']:
    assert {'id','source_type','booking_id'}<=set(k for k,v in q['filters']),'unscoped destructive closure operation'
    rows=[row for row in self.periods if matches(row)]
    assert all(row['source_type']=='booking' for row in rows),'protected closure mutation'
    if op=='delete':self.periods[:]=[row for row in self.periods if not matches(row)]
    else:
     for row in rows:row.update(payload)
    return result((rows[0] if rows else None) if single else rows)
  tables={'customer_portal_resort_info':{'id':'main','resort_name':'Isolated test resort','features':[],'requests_open':True},'customer_portal_pricing':{'id':'main','weekday_price':900,'weekend_price':1000},'customer_portal_contact':{'id':'main','whatsapp_number':'966500000000'}}
  return result(tables.get(table) if single else [])

def main():
 db=Database();checks=[];external=[];errors=[]
 def check(value,label):
  if not value:raise AssertionError(label)
  checks.append(label);print('PASS',label,flush=True)
 with sync_playwright() as p:
  webkit=os.environ.get('ADWAA_BROWSER')=='webkit'
  def launch():
   if webkit:return p.webkit.launch(headless=True,executable_path=os.environ.get('WEBKIT_EXECUTABLE'))
   return p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE','/usr/lib/chromium/chromium'),headless=True,args=['--no-sandbox','--disable-crashpad-for-testing','--single-process','--no-zygote','--disable-dev-shm-usage','--disable-background-networking'])
  browser=launch()
  device=os.environ.get('ADWAA_DEVICE') or ('iPad Pro 11 landscape' if webkit else '')
  options=p.devices[device].copy() if device else {'viewport':{'width':1280,'height':900}}
  options.pop('default_browser_type',None)
  context=browser.new_context(service_workers='block',**options)
  def route_handler(route):
   u=urlparse(route.request.url)
   roots={'admin.test':ROOT,'portal.test':ROOT/'resort','standalone.test':PORTAL,'embedded.test':ROOT/'customer-portal'}
   if u.hostname not in roots:
    external.append(route.request.url);print('BLOCKED EXTERNAL',route.request.url,flush=True);route.abort();return
   path=unquote(u.path)
   if path=='/__qa/adapter.js':route.fulfill(status=200,content_type='text/javascript',body=ADAPTER.read_text());return
   file=roots[u.hostname]/(path.lstrip('/') or 'index.html')
   if not file.is_file():route.fulfill(status=404,body='Isolated fixture asset absent');return
   content=file.read_bytes()
   if file.suffix=='.html':
    html=content.decode();html=html.replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; worker-src \'none\'; form-action \'none\'">')
    html=re.sub(r'<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>','<script src="/__qa/adapter.js"></script>',html)
    html=re.sub(r'<script[^>]*src="https://accounts.google.com/[^>]*></script>','',html)
    html=re.sub(r'<link\b[^>]*https://fonts\.(?:googleapis|gstatic)\.com[^>]*>','',html)
    content=html.encode()
   route.fulfill(status=200,content_type=mimetypes.guess_type(file.name)[0] or 'application/octet-stream',body=content)
  def isolate(target):
   target.expose_binding('__qaQuery',db.run)
   # Keep the fixture calendar in its booking month regardless of the runner date.
   target.add_init_script("""{
    const RealDate=Date, offset=RealDate.parse('2026-10-15T12:00:00Z')-RealDate.now();
    window.Date=class extends RealDate {
      constructor(...args){super(...(args.length?args:[RealDate.now()+offset]));}
      static now(){return RealDate.now()+offset;}
    };
  }""")

   # Start the synthetic administration cache with the same synthetic core state.
   # No cached or remote production data is read by this test.
   target.add_init_script("if(location.hostname==='admin.test'&&!localStorage.getItem('adwaaDB'))localStorage.setItem('adwaaDB',"+json.dumps(json.dumps(db.core))+");")
   target.route('**/*',route_handler)
  isolate(context)
  admin=context.new_page();admin.on('pageerror',lambda e:errors.append(e.stack or str(e)));admin.on('dialog',lambda d:d.accept())
  admin.goto('https://admin.test/',wait_until='load')
  try:
   admin.wait_for_function("typeof syncPortalAvailabilityFromBookings==='function' && window.portalAdminAuthState?.ready===true && window.__adwaaAuthoritativeBookingSubmitInstalled && remoteReady===true",timeout=20000)
  except Exception:
   print('ADMIN STARTUP',errors,admin.evaluate("({status:document.getElementById('syncStatus').textContent,errors:window.__qaErrors,portal:window.portalAdminAuthState?.ready})"),flush=True)
   raise
  print('ADMIN READY',flush=True)
  if os.environ.get('ADWAA_CHECK_BANK')=='1':
   panel=admin.locator('#bankReconciliation')
   admin.evaluate("switchView('expenses',document.querySelector('[data-view=expenses]'))")
   panel.wait_for()
   panel.locator('[name=type]').select_option('opening')
   panel.locator('[name=date]').fill('2026-10-01')
   panel.locator('[name=amount]').fill('300')
   panel.locator('[name=evidence]').fill('Synthetic opening statement')
   panel.locator('#bankSubmit').click()
   try:
    admin.wait_for_function("document.querySelector('#bankSaveStatus').textContent.includes('تم تأكيد')",timeout=10000)
   except Exception:
    print('BANK FORM',panel.locator('#bankSaveStatus').text_content(),errors,
     panel.locator('form').evaluate("(form) => [...form.elements].filter(e => !e.validity.valid).map(e => [e.name,e.validationMessage])"),flush=True)
    raise
   check(db.core['bankReconciliation']['events'][0]['amount']==30000,'opening saved through the finance form and reread from isolated Core')

   panel.locator('[name=type]').select_option('reconciliation')
   panel.locator('[name=date]').fill('2026-10-15')
   panel.locator('[name=amount]').fill('200')
   panel.locator('[name=evidence]').fill('Synthetic bank statement')
   db.fail_core=True
   panel.locator('#bankSubmit').click()
   admin.wait_for_function("document.querySelector('#bankSaveStatus').textContent.includes('تعذر تأكيد')")
   check(len(db.core['bankReconciliation']['events'])==1,'failed financial save did not write the reconciliation')
   check(admin.evaluate('db.bankReconciliation.events.length')==1,'failed financial save did not present unconfirmed history')
   db.fail_core=False
   check(admin.evaluate('loadRemoteData()'),'pending reconciliation recovered and verified')
   check(db.core['bankReconciliation']['events'][-1]['difference']==-10000,'difference persisted after retry without posting an expense')
   check(db.core['expenses']==[],'reconciliation did not change expenses')
   check(panel.locator('#bankSubmit').evaluate('(button) => button.getBoundingClientRect().height >= 44'),'finance submit target is at least 44 CSS pixels')
   check(panel.evaluate('(node) => node.scrollWidth <= node.clientWidth + 1'),'finance panel fits this browser viewport')
   panel.locator('#bankHistory').locator('..').evaluate('(node) => node.open=true')
   check(panel.locator('#bankHistory').inner_text().count('Synthetic bank statement')==1,'history shows one reconciliation after save recovery')
   panel.locator('#bankStatement').locator('..').locator('..').evaluate('(node) => node.open=true')
   panel.locator('#bankStatement').fill('2026-10-15, -17.50')
   panel.locator('#bankCompareStatement').click()
   check('في الكشف فقط' in panel.locator('#bankStatementRows').inner_text(),'statement comparison identifies a bank-only movement without saving')
   check(len(db.core['bankReconciliation']['events'])==2,'statement review leaves the archive unchanged')
   check(panel.locator('#bankExportReport').is_enabled(),'daily account report is available independently in administration')
   check(not errors,'financial scenario completed without uncaught browser errors: '+repr(errors))
   if os.environ.get('ADWAA_BANK_ONLY')=='1':
    browser.close()
    return
  (OUT/'debug-state.json').write_text(json.dumps({'core':db.core,'local':admin.evaluate('db'),'operations':db.operations,'errors':errors},ensure_ascii=False,indent=2))
  check(admin.evaluate("db.bookings.some(row=>row.id==='existing-customer')"),'pre-existing synthetic booking loaded from core before any action')
  public=[]
  for origin in ['portal.test','standalone.test','embedded.test']:
   page=context.new_page();page.on('pageerror',lambda e:errors.append(e.stack or str(e)));page.goto('https://'+origin+'/',wait_until='load');page.wait_for_function('availabilityReady===true');page.evaluate("calendarCursor=new Date(2026,9,1);renderCalendar()")
   public.append(page)
  def day(page,date,blocked):return page.locator('[data-date="'+date+'"]').is_disabled()==blocked
  def refresh_public():
   for page in public:
    page.reload(wait_until='load');page.wait_for_function('availabilityReady===true');page.evaluate("calendarCursor=new Date(2026,9,1);renderCalendar()")
    cells=page.locator('.calendar-day[data-date]').evaluate_all("buttons=>buttons.map(button=>({date:button.dataset.date,disabled:button.disabled}))")
    for cell in cells:
     if cell['date']<'2026-10-15':continue
     expected=any(row['start_date']<=cell['date']<=row['end_date'] for row in db.initial)
     for booking in db.core['bookings']:
      if booking['status'] in ['ملغي','مؤجل'] or not booking.get('date'):continue
      nights=int(booking.get('stayDays',1)) if booking['type']=='مبيت' else 1
      dates={(CalendarDate.fromisoformat(booking['date'])+timedelta(days=n)).isoformat() for n in range(nights)}
      expected=expected or cell['date'] in dates
     if cell['disabled']!=expected:raise AssertionError('incorrect public availability: '+page.url+' '+cell['date'])
   check(True,'all remaining days match active source records and protected closures on all three public entry points')
  def save(date=None,record_id=None,status='مؤكد',days=1,expect_sync=True):
   admin.evaluate('([id,date])=>openBooking(id,date)',[record_id,date])
   admin.locator('#bRecordType').select_option('family')
   if date:admin.locator('#bDate').fill(date)
   admin.locator('#bType').select_option('مبيت' if days>1 else 'يومي')
   if days>1:admin.locator('#bStayDays').fill(str(days))
   admin.locator('#bStatus').select_option(status)
   admin.evaluate('window.__adwaaLastBookingSaveConfirmed=null')
   admin.locator('button[type="submit"][form="bookingForm"]').click()
   admin.wait_for_function("window.__adwaaLastBookingSaveConfirmed && !window.__adwaaAuthoritativeBookingSaveBusy",timeout=15000)
   result=admin.evaluate('window.__adwaaLastBookingSaveConfirmed')
   (OUT/'debug-state.json').write_text(json.dumps({'core':db.core,'local':admin.evaluate('db'),'operations':db.operations,'errors':errors,'save_result':result},ensure_ascii=False,indent=2))
   check(any(row['id']=='existing-customer' for row in db.core['bookings']),'existing synthetic booking retained after save')
   check(result['ok'] is True and result['portalSynced']==expect_sync,'actual form save confirmed: '+status+' '+str(date)+' sync='+str(expect_sync))
   return result['id']
  check(all(day(page,'2026-10-18',False) and day(page,'2026-10-20',True) and day(page,'2026-10-22',True) for page in public),'initial occupied, manual and free days correct on all three portal entry points')
  # Leave one public tab selected before administration saves a family presence.
  public[0].locator('[data-date="2026-10-18"]').click()
  family=save('2026-10-18')
  check(any(row['booking_id']==family and row['start_date']=='2026-10-18' for row in db.periods),'family presence automatically creates its owned closure without manual sync')
  public[0].locator('#bookingConfirmationWhatsapp').click()
  public[0].wait_for_function("isUnavailable('2026-10-18') && selectedDateIso===null")
  check(public[0].url=='https://portal.test/','stale selected day cannot navigate to WhatsApp after becoming occupied')
  refresh_public()
  check(all(day(page,'2026-10-18',True) and day(page,'2026-10-19',False) for page in public),'family day closed and adjacent free day stays selectable')
  public[0].screenshot(path=str(OUT/'family-added.png'),full_page=True)
  save('2026-10-19',record_id=family)
  refresh_public()
  check(all(day(page,'2026-10-18',False) and day(page,'2026-10-19',True) and day(page,'2026-10-20',True) for page in public),'date edit moves only its closure while existing reservation stays blocked')
  save(record_id=family,status='ملغي')
  refresh_public()
  check(all(day(page,'2026-10-19',False) and day(page,'2026-10-20',True) for page in public),'cancellation automatically frees only family day, preserving existing reservation')
  public[0].screenshot(path=str(OUT/'family-cancelled.png'),full_page=True)
  multi=save('2026-10-26',days=3)
  refresh_public()
  check(all(all(day(page,'2026-10-'+str(n),True) for n in [26,27,28]) and day(page,'2026-10-29',False) for page in public),'multi-day family stay blocks occupied nights only and keeps checkout available')
  save(record_id=multi,status='ملغي',days=3)
  refresh_public()
  check(all(all(day(page,'2026-10-'+str(n),False) for n in [26,27,28]) for page in public),'multi-day cancellation releases all and only its occupied days')
  check(db.periods==db.initial,'all pre-existing booking, manual, legacy and unknown closures remain byte-for-byte unchanged')
  db.fail_insert=True
  failed=save('2026-10-29',expect_sync=False)
  check('فشلت' in admin.locator('#bookingSaveStatusToast').inner_text(),'portal connection failure displays explicit warning rather than success')
  check(all(row in db.periods for row in db.initial),'portal connection failure cannot release other occupied or protected days')
  db.fail_insert=False
  admin.locator('#bookingSaveToast button').click()
  admin.wait_for_function('window.portalBookingSyncLastResult?.ok===true')
  check(len([row for row in db.periods if row['booking_id']==failed])==1,'retry button closes saved family day without duplicate reservation or closure')
  before=copy.deepcopy(db.periods)
  admin.evaluate('syncPortalAvailabilityFromBookings()')
  check(db.periods==before,'repeated synchronization is idempotent')
  # Conflicting synthetic records test the fail-safe handoff, without production writes.
  duplicate=copy.deepcopy(next(row for row in db.core['bookings'] if row['id']=='existing-customer'));duplicate.update(id='synthetic-overlap',date='2026-10-29',code='TEST-OVERLAP',status='غير مؤكد')
  db.core['bookings'].append(duplicate)
  admin.evaluate("closeModal('bookingModal');loadRemoteData()")
  check(admin.evaluate("db.bookings.some(row=>row.id==='synthetic-overlap'&&row.status==='غير مؤكد')"),'overlap fixture is active and loaded by administration')
  admin.evaluate('syncPortalAvailabilityFromBookings()')
  save(record_id=failed,status='ملغي')
  check(any(row['booking_id']=='synthetic-overlap' and row['start_date']=='2026-10-29' for row in db.periods),'cancelling shared-day owner transfers closure without opening remaining reservation')
  refresh_public()
  check(all(day(page,'2026-10-29',True) and day(page,'2026-10-30',False) for page in public),'shared occupied day remains closed and unrelated free day remains available')
  db.fail_portal_read=True
  public[0].locator('[data-date="2026-10-30"]').click();public[0].locator('#bookingConfirmationWhatsapp').click()
  public[0].wait_for_function('availabilityReady===false')
  check(public[0].locator('[data-date="2026-10-29"]').is_disabled(),'public read failure cannot reopen a previously occupied day')
  db.fail_portal_read=False
  existing=next(row for row in db.core['bookings'] if row['id']=='existing-customer')
  check(existing['total']==1000 and existing['paid']==0 and existing.get('payments',[])==[] and not db.core.get('expenses'),'existing synthetic reservation financial values remain unchanged')
  admin.evaluate("switchView('bookings')")
  admin.locator('[data-booking-period="all"]').click()
  admin.locator('#statusFilter').select_option('ملغي')
  admin.locator('[data-booking-period="upcoming"]').click()
  check(admin.locator('#statusFilter').input_value()=='' and 'Synthetic existing customer' in admin.locator('#bookingList').inner_text(),'changing period clears stale status and restores upcoming bookings')
  if device:
   finance_nav=admin.locator('#appRoot>nav>button[data-view="expenses"]')
   check(finance_nav.is_visible() and 'المالية' in finance_nav.inner_text(),'finance navigation has a visible, accurate label')
   if options['viewport']['width']<=760:
    labels_fit=admin.locator('#appRoot>nav>button').evaluate_all("buttons=>buttons.filter(b=>b.getClientRects().length).every(b=>b.scrollWidth<=b.clientWidth&&b.clientHeight>=44)")
    check(labels_fit,'phone navigation labels fit inside their touch targets')
  # Customer booking, contract preview and ordinary expense through the actual forms.
  db.core['customerCredits']=[{'id':'synthetic-credit','type':'credit','customerKey':'0500000000','amount':200,'sourceBookingId':'synthetic-source'}]
  admin.evaluate('loadRemoteData()')
  admin.evaluate("openBooking(null,'2026-10-31')")
  admin.locator('#bName').fill('Synthetic contract customer')
  admin.locator('#bPhone').fill('0500000000')
  admin.locator('#nativeBookingSteps [data-native-step="1"]').click()
  admin.locator('#bTotal').fill('1000')
  admin.locator('#bookingDepositAmount').fill('300')
  admin.locator('#customerCreditUse').fill('150')
  admin.locator('#bookingPaymentAddToggle').click()
  admin.locator('#paymentFillRemainingButton').click()
  check(admin.locator('#paymentAmount').input_value()=='550','remaining payment subtracts cash deposit and applied credit')
  submit=admin.locator('button[type="submit"][form="bookingForm"]')
  admin.locator('#bookingDepositAmount').fill('900')
  admin.evaluate('window.__adwaaLastBookingSaveConfirmed=null')
  submit.click()
  admin.wait_for_function("window.__adwaaLastBookingSaveConfirmed?.ok===false && !window.__adwaaAuthoritativeBookingSaveBusy")
  check(admin.locator('#bookingDepositAmount').input_value()=='900' and not any(row['name']=='Synthetic contract customer' for row in db.core['bookings']),'excess deposit and credit are rejected without silently reducing the amount or writing a booking')
  admin.locator('#bookingDepositAmount').fill('300')
  admin.evaluate('window.__adwaaLastBookingSaveConfirmed=null')
  submit.click()
  admin.wait_for_function("!window.__adwaaAuthoritativeBookingSaveBusy && window.__adwaaLastBookingSaveConfirmed?.portalSynced===true")
  customer=next(row for row in db.core['bookings'] if row['name']=='Synthetic contract customer')
  check(customer['paid']==450 and customer['customerCreditApplied']==150 and customer['payments'][0]['amount']==300,'saved deposit and credit are represented exactly once')
  check(len([row for row in db.core['customerCredits'] if row['type']=='debit' and row['targetBookingId']==customer['id'] and row['amount']==150])==1,'applied credit debits the ledger once')
  admin.evaluate('id=>openContractSendCenter(id)',customer['id'])
  save_target=admin.locator('button[type="submit"][form="bookingForm"]').bounding_box()
  delete_target=admin.locator('#deleteBookingBtn').bounding_box()
  check(save_target and save_target['height']>=50,'save action is at least 50 CSS pixels tall')
  check(delete_target and min(delete_target['width'],delete_target['height'])>=44,'delete action has at least a 44 by 44 CSS pixel touch target')
  with admin.expect_popup() as popup:
   admin.locator('[data-v92-action="contract-create"]').click()
  popup.value.locator('body').wait_for()
  check('Synthetic contract customer' in popup.value.locator('body').inner_text(),'contract preview opens with the saved customer')
  document=popup.value
  if device:
   metrics=document.evaluate("""() => {
     const sheet=document.querySelector('.page');
     const terms=document.querySelector('.terms');
     const grid=document.querySelector('.grid');
     return {viewport:innerWidth, overflow:document.documentElement.scrollWidth,
       width:sheet.getBoundingClientRect().width, terms:parseFloat(getComputedStyle(terms).fontSize),
       columns:getComputedStyle(grid).gridTemplateColumns.trim().split(/\\s+/).length,
       scale:window.visualViewport?.scale};
   }""")
   expected_width=options['viewport']['width']
   check(abs(metrics['viewport']-expected_width)<=1 and metrics['overflow']<=metrics['viewport']+1 and metrics['width']<=metrics['viewport']+1 and metrics['terms']>=16 and abs((metrics['scale'] or 1)-1)<0.02,'contract fits the device viewport at readable size and default zoom')
   check(metrics['columns']==(1 if expected_width<=560 else 2),'contract fields flow into the appropriate screen columns')
   document.emulate_media(media='print')
   print_layout=document.evaluate("""() => ({
     width:document.querySelector('.page').getBoundingClientRect().width,
     columns:getComputedStyle(document.querySelector('.grid')).gridTemplateColumns.trim().split(/\\s+/).length,
     padding:parseFloat(getComputedStyle(document.querySelector('.page')).paddingTop),
     toolbar:getComputedStyle(document.querySelector('.actions')).display
   })""")
   check(abs(print_layout['width']-210/25.4*96)<1 and abs(print_layout['padding']-14/25.4*96)<1 and print_layout['columns']==2 and print_layout['toolbar']=='none','print retains A4 width, margins, two columns and a hidden toolbar')
   if not webkit:
    document.pdf(path=str(OUT/'contract-print.pdf'),prefer_css_page_size=True)
  document.close()
  admin.wait_for_function("window.__adwaaLastPersistResult?.ok===true")
  admin.evaluate("closeModal('bookingModal');openExpense()")
  admin.locator('#eTitle').fill('Synthetic ordinary expense')
  admin.locator('#eAmount').fill('75')
  db.fail_core=True
  admin.locator('#expenseModal button[type="submit"]').click()
  admin.locator('#expenseModal .workspace-form-status.error').wait_for()
  expense_id=admin.locator('#eId').input_value()
  db.fail_core=False
  admin.locator('#expenseModal button[type="submit"]').click()
  admin.locator('#expenseModal').wait_for(state='hidden')
  check(len(db.core['expenses'])==1 and db.core['expenses'][0]['id']==expense_id and db.core['expenses'][0]['amount']==75,'finance retry saves one expense with the same ID')
  check(any(row['id']==customer['id'] and row['paid']==450 for row in db.core['bookings']),'finance write preserves confirmed booking and payments')
  # Separate browser contexts share the synthetic server but never share storage or sessions.
  other_browser=launch()
  other_context=other_browser.new_context(service_workers='block',**options)
  isolate(other_context)
  other=other_context.new_page()
  other.on('pageerror',lambda error:errors.append(str(error)))
  other.on('dialog',lambda dialog:dialog.accept())
  other.goto('https://admin.test/',wait_until='load')
  ready="window.__adwaaAuthoritativeBookingSubmitInstalled && remoteReady===true && portalAdminAuthState?.ready"
  other.wait_for_function(ready)
  def stage(page,date):
   page.evaluate('date=>openBooking(null,date)',date)
   page.locator('#bRecordType').select_option('family')
   page.evaluate('window.__adwaaLastBookingSaveConfirmed=null')
  stage(admin,'2026-10-30')
  stage(other,'2026-11-01')
  for page in (admin,other):
   page.evaluate("document.getElementById('bookingForm').requestSubmit()")
  for page in (admin,other):
   page.wait_for_function("window.__adwaaLastBookingSaveConfirmed && !window.__adwaaAuthoritativeBookingSaveBusy")
  results=[page.evaluate('window.__adwaaLastBookingSaveConfirmed') for page in (admin,other)]
  check(sum(bool(row['ok']) for row in results)==1,'two stale clients cannot overwrite each other or replace the winning booking')
  winner=admin if results[0]['ok'] else other
  loser=other if winner==admin else admin
  losing_id=next(row['id'] for row in results if not row['ok'])
  loser.reload(wait_until='load')
  loser.wait_for_function("document.getElementById('exportPendingCore').hidden===false")
  check(loser.evaluate("id=>db.bookings.some(row=>row.id===id)",losing_id) and not any(row['id']==losing_id for row in db.core['bookings']),'reload restores the conflicting local booking without writing over the winner')
  stage(winner,'2026-11-02')
  db.fail_core=True
  winner.evaluate("document.getElementById('bookingForm').requestSubmit()")
  winner.wait_for_function("window.__adwaaLastBookingSaveConfirmed?.ok===false && !window.__adwaaAuthoritativeBookingSaveBusy")
  pending_id=winner.evaluate('window.__adwaaLastBookingSaveConfirmed.id')
  db.fail_core=False
  winner.reload(wait_until='load')
  winner.wait_for_function(ready)
  check(len([row for row in db.core['bookings'] if row['id']==pending_id])==1,'refresh replays an unconfirmed booking once when its base is still current')
  winner.wait_for_function("window.portalBookingSyncLastResult?.ok===true")
  check(len([row for row in db.periods if row['booking_id']==pending_id])==1,'recovered booking creates exactly one availability closure')
  other_context.close();other_browser.close()
  check(not external,'no application request escaped the four isolated test origins')
  check(not errors,'no unhandled browser page errors: '+str(errors))
  paths=['supabase-config.staging.js','portal-booking-sync-stable.js','portal-final-admin.js','resort/index.html','resort/portal.js','resort/portal-pricing-days.js','customer-portal/portal.js']
  hashes={path:hashlib.sha256((ROOT/path).read_bytes()).hexdigest() for path in paths}
  hashes['standalone/portal.js']=hashlib.sha256((PORTAL/'portal.js').read_bytes()).hexdigest()
  report={'source_sha256':hashes,'result':'PASS','browser':browser.version,'reviewed_admin_parent':'13ef3e89b61ee0b8eccacf92e2f9c9246f2ecbae','portal_pr_sha':'28e3691eee1f50983ff37ce7babde361022ac93f','checks':checks,'external_requests':external,'page_errors':errors,'operations':db.operations,'core':db.core,'periods':db.periods}
  (OUT/'results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print('BROWSER ALL CHECKS PASSED',len(checks),flush=True)
  context.close();browser.close()
if __name__=='__main__':main()
