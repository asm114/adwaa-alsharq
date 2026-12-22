from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
import copy,os
root=Path(__file__).resolve().parents[2]
class Store:
 def __init__(self):
  self.row={'data':{'bookings':[],'expenses':[{'id':'EX1','amount':50,'date':'2026-12-22','title':'test'}],'settings':{},'seq':1},'updated_at':'2026-12-19T12:00:00.000Z'}
  self.offline=False
  self.denied=False
 def query(self,s):
  if s['table']!='app_state':return {'data':[],'error':None}
  if self.offline:return {'data':None,'error':{'message':'offline'}}
  if self.denied:return {'data':None,'error':None}
  if s['op']=='update':
   if dict(s['filters']).get('updated_at')!=self.row['updated_at']:return {'data':None,'error':None}
   self.row.update(s['payload'])
  else:assert s['op']=='select'
  return {'data':copy.deepcopy(self.row),'error':None}
def route(r):
 u=urlparse(r.request.url)
 if u.hostname!='admin.test':
  if 'supabase-js' in u.path:r.fulfill(path=root/'tests/browser/supabase-adapter.js',content_type='application/javascript')
  else:r.abort()
  return
 file=root/(u.path.lstrip('/') or 'index.html')
 if file.is_file() and file.resolve().is_relative_to(root):r.fulfill(path=file)
 else:r.fulfill(status=404,body='')
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
 for width in [390,1024]:
  store=Store()
  def page():
   p=browser.new_page(viewport={'width':width,'height':900},service_workers='block')
   p.set_default_timeout(20000)
   p.on('pageerror',lambda e:print('page error',str(e)[:120]))
   p.on('dialog',lambda d:d.accept())
   p.route('**/*',route)
   p.expose_function('__qaQuery',store.query)
   p.add_init_script("localStorage.setItem('adwaaDB',JSON.stringify({expenses:[{title:'OLD_PRIVATE_RECORD'}]}))")
   p.goto('https://admin.test/')
   return p
  a=page()
  assert not a.evaluate('window.__qaErrors')
  a.wait_for_function('remoteReady && !!document.querySelector("#appRoot[data-core-ready]")')
  b=page()
  b.wait_for_function("remoteReady")
  assert a.evaluate("async()=>{db.seq=10;return await persist()}")
  assert not b.evaluate("async()=>{db.seq=20;return await persist()}")
  assert store.row['data']['seq']==10
  assert b.evaluate("readPendingCoreSnapshot().snapshot.seq")==20
  b.reload()
  b.wait_for_function("db.seq===20 && !remoteReady")
  b.evaluate("retryPendingCore(document.getElementById('retryPendingCore'))")
  assert b.evaluate('db.seq===10 && !readPendingCoreSnapshot()')
  b.reload()
  b.wait_for_function("remoteReady")
  assert b.evaluate("async()=>{await renderBackupHistory();return !!document.querySelector('#backupHistoryBody button')}")
  store.offline=True
  assert not a.evaluate("async()=>{db.seq=30;return await persist()}")
  store.offline=False
  a.reload()
  a.wait_for_function("remoteReady && db.seq===30 || !!lastSyncError")
  assert a.evaluate("remoteReady && db.seq===30"),a.evaluate("[lastSyncError,db.seq,!!currentUser,window.__qaErrors]")
  assert store.row['data']['seq']==30
  a.evaluate("async()=>{document.getElementById('eId').value='EX1';await deleteCurrentExpense()}")
  assert not store.row['data']['expenses']
  assert a.evaluate("async()=>!!(await backupVaultGet(db.backupHistory[0].id)).envelope.data.expenses.length")
  a.evaluate("""async()=>{db.bookings.push({id:'BOOK',code:'AD-TEST',date:'2026-12-23',name:'Test',recordType:'family',status:'مؤكد',type:'يومي',stayDays:1,total:0,paid:0});await persist();document.getElementById('bId').value='BOOK';await deleteBooking()}""")
  assert not store.row['data']['bookings']
  assert a.evaluate("async()=>!!(await backupVaultGet(db.backupHistory[0].id)).envelope.data.bookings.length")
  store.denied=True
  d=page()
  d.wait_for_function("!currentUser && !!document.querySelector('#authStatus').textContent")
  assert d.evaluate("document.querySelector('#appRoot').offsetWidth===0 && !JSON.stringify(db).includes('OLD_PRIVATE_RECORD')")
  print('PASS',width)
  for p in [a,b,d]:p.close()
 browser.close()
