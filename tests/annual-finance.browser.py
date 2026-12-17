"""Read-only annual rollover test against the real finance screen and synthetic data."""
import importlib.util
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

spec = importlib.util.spec_from_file_location("finance_browser_fixture", Path(__file__).with_name("maintenance-expense-linker.browser.py"))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

def run(browser, width, engine):
    context = browser.new_context(viewport={'width': width,'height':850}, has_touch=width<500)
    context.route('**/*',fixture.route)
    context.add_init_script("""{
      const NativeDate=Date;
      window.qaNow=NativeDate.parse('2026-12-31T20:59:59Z');
      window.Date=class extends NativeDate{
        constructor(...args){super(...(args.length?args:[window.qaNow]))}
        static now(){return window.qaNow}
      };
    }""")
    page=context.new_page()
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.goto('https://qa.invalid/index.html')
    page.wait_for_function("typeof window.openAnnualFinanceView==='function' && remoteReady===true")
    page.evaluate("""()=>{
      db.expenses=[{id:'e-old',date:'2026-12-18',amount:100,title:'مصروف قديم'}];
      db.bookings=[{id:'booking-jan',date:'2027-01-08',paid:200,total:900,name:'اختبار',payments:[{id:'p-dec',amount:200,date:'2026-12-31'}]}];
      window.reportBefore={data:JSON.stringify(db),writes:QA.writes};
    }""")
    page.locator('nav button[data-view="expenses"]').click()
    report=page.locator('#annualFinanceSection')
    year=report.locator('select')
    expect(report).to_be_visible()
    expect(year).to_have_value('2026')
    expect(report.locator('[data-annual-total="income"]')).to_contain_text('٢٠٠')
    expect(report.locator('[data-annual-total="expense"]')).to_contain_text('١٠٠')
    page.evaluate("window.qaNow=Date.parse('2026-12-31T21:00:00Z');window.dispatchEvent(new Event('focus'));")
    expect(year).to_have_value('2027')
    expect(report.locator('[data-annual-total="income"]')).to_contain_text('٠٫٠٠')
    expect(report.locator('[data-annual-total="expense"]')).to_contain_text('٠٫٠٠')
    expect(report.locator('[data-annual-total="net"]')).to_contain_text('٠٫٠٠')
    year.select_option('2026')
    report.get_by_text('تفاصيل المصروفات',exact=True).click()
    expect(report.get_by_text('مصروف قديم')).to_be_visible()
    expect(report.locator('[data-annual-total="net"]')).to_contain_text('١٠٠')
    page.locator('#workspaceFinanceNav [data-finance-view="expenses"]').click()
    expect(report).to_be_hidden()
    expect(page.locator('#expenseTableBody')).to_be_visible()
    page.locator('nav button[data-view="dashboard"]').click()
    page.locator('nav button[data-view="expenses"]').click()
    expect(year).to_have_value('2027')
    assert page.evaluate("JSON.stringify(db)===reportBefore.data && QA.writes===reportBefore.writes")
    assert not errors, errors
    assert page.evaluate('QA.errors.length')==0, page.evaluate('QA.errors')
    print(f'{engine} {width}: annual rollover, expenses drill-down, older year and zero writes passed')
    context.close()

if __name__=='__main__':
    with sync_playwright() as p:
        chromium=p.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH','/usr/bin/chromium'),args=['--no-sandbox'])
        for width in [1280,390]: run(chromium,width,'Chromium')
        chromium.close()
        if Path(p.webkit.executable_path).exists():
            webkit=p.webkit.launch()
            run(webkit,390,'WebKit')
            webkit.close()
