import {chromium} from 'playwright'; import assert from 'node:assert/strict'; import {writeFileSync} from 'node:fs';
const browser=await chromium.launch({...(process.env.ORCA_BROWSER_EXECUTABLE ? {executablePath:process.env.ORCA_BROWSER_EXECUTABLE}:{}),headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
try {
  const result=[];
  for (const [version,locale] of [['before','zh-Hant'],['after','zh-Hant'],['after','en'],['legacy','zh-Hant']]) {
    const context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,locale:locale==='en'?'en-US':'zh-TW'}); const page=await context.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`http://127.0.0.1:48729/?version=${version}&locale=${locale}`,{timeout:100000,waitUntil:'domcontentloaded'});
    const text=version==='before'||version==='legacy'||locale==='en'?"Stopped because the updater asked a question Orca can't answer.":'更新程式提出 Orca 無法回答的問題，因此已停止。';
    try { await page.locator('pre').filter({hasText:text}).waitFor({timeout:90000}); await page.locator('pre').evaluate(el=>{el.scrollTop=el.scrollHeight}); await page.waitForTimeout(350); } catch(err){console.log('fail',version,locale,errors,await page.locator('body').innerText()); throw err;}
    const body=await page.locator('body').innerText(); assert.ok(body.includes(text)); assert.ok(body.includes('Install anyways?')); assert.ok(body.includes('kilo upgrade')); assert.equal(errors.length,0,errors.join('\n'));
    await page.evaluate(async()=>{await document.fonts.ready; await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));}); const dialog=page.getByRole('dialog').filter({has:page.locator('pre').filter({hasText:text})}); await dialog.waitFor({state:'visible',timeout:10000}); const rect=await dialog.boundingBox(); assert.ok(rect&&rect.width>200&&rect.height>150,'dialog must have visible bounds'); await dialog.screenshot({path:`${version}-${locale}.png`,animations:'disabled',timeout:20000}); result.push({version,locale,checked:true,body}); await context.close();
  }
  writeFileSync('render-proof.json',JSON.stringify(result,null,2));console.log('4 actual component render checks PASS');
} finally {await browser.close()}
