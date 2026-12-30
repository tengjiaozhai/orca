import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
const browser=await chromium.launch({...(process.env.ORCA_FIXTURES_BROWSER?{executablePath:process.env.ORCA_FIXTURES_BROWSER}:{}),headless:false,args:['--no-sandbox','--disable-dev-shm-usage','--window-size=1440,900']})
const out=process.argv[2];mkdirSync(out,{recursive:true});const reports=[]
try {
 for (const tag of ['before','after']) {
  const context=await browser.newContext({viewport:{width:1280,height:820},deviceScaleFactor:1,locale:'en-US'})
  const page=await context.newPage()
  const failures=[],errors=[],consoleErrors=[]
  page.on('response',r=>{if(r.status()>=400)failures.push({url:r.url(),status:r.status()})})
  page.on('requestfailed',r=>{const reason=r.failure()?.errorText;if(reason!=='net::ERR_ABORTED')failures.push({url:r.url(),status:reason})})
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')consoleErrors.push({text:m.text(),location:m.location()})})
  await page.goto('http://127.0.0.1:48729/fixtures.html?id=editor/git-graph/CommitCollisionProof:'+tag+'&theme=light',{timeout:100000,waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>['ready','error'].includes(document.documentElement.dataset.fixtureState??''),null,{timeout:90000})
  const result=await page.evaluate(()=>({state:document.documentElement.dataset.fixtureState,error:document.documentElement.dataset.fixtureError}))
  assert.equal(result.state,'ready',result.error)
  const toast=page.locator('[data-sonner-toast]').first()
  await toast.waitFor({state:'visible',timeout:30000})
  await page.waitForFunction(()=>document.querySelector('[data-sonner-toast]')?.getAttribute('data-mounted')==='true')
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})
  const text=await toast.innerText()
  if(tag==='before') {assert.match(text,/Now at [0-9a-f]{7} on main/);assert.ok(!text.includes('ignored local file'))}
  else {assert.match(text,/The action did not complete/);assert.match(text,/ignored local file ".env" would be overwritten/)}
  await toast.screenshot({path:out+'/'+tag+'.png',timeout:20000})
  reports.push({tag,text,failures,errors,consoleErrors})
  console.log(JSON.stringify(reports.at(-1)))
  writeFileSync(out+'/../render-proof.json',JSON.stringify(reports,null,2))
  assert.equal(errors.length,0,errors.join('\n'))
  const unexpected=failures.filter(f=>!['/favicon.ico','/.well-known/appspecific/com.chrome.devtools.json'].includes(new URL(f.url).pathname))
  assert.deepEqual(unexpected,[])
  for(const msg of consoleErrors){const allowed=failures.some(f=>f.url===msg.location.url&&['/favicon.ico','/.well-known/appspecific/com.chrome.devtools.json'].includes(new URL(f.url).pathname));assert.ok(allowed,'Unexplained browser error: '+JSON.stringify(msg))}
  await context.close()
 }
} finally {await browser.close()}
