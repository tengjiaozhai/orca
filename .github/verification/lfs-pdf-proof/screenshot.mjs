import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
const browser=await chromium.launch({...(process.env.ORCA_FIXTURES_BROWSER?{executablePath:process.env.ORCA_FIXTURES_BROWSER}:{}),headless:false,args:['--no-sandbox','--disable-dev-shm-usage','--window-size=1440,900']})
const out=process.argv[2];mkdirSync(out,{recursive:true});const reports=[]
try{
 for (const tag of ['lfsBefore','lfsAfter','plainBefore','plainAfter']){
  const context=await browser.newContext({viewport:{width:1280,height:820},deviceScaleFactor:1,locale:'en-US'})
  const page=await context.newPage()
  const failures=[],errors=[],consoleErrors=[]
  page.on('response',r=>{if(r.status()>=400)failures.push({url:r.url(),status:r.status()})})
  page.on('requestfailed',r=>{const reason=r.failure()?.errorText;if(reason!=='net::ERR_ABORTED')failures.push({url:r.url(),status:reason})})
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')consoleErrors.push({text:m.text(),location:m.location()})})
  await page.goto('http://127.0.0.1:48729/fixtures.html?id=editor/diff/large-files/LfsPdfProof:'+tag+'&theme=light',{timeout:100000,waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>['ready','error'].includes(document.documentElement.dataset.fixtureState??''),null,{timeout:90000})
  const frame=page.locator('#component-fixture-frame')
  await frame.waitFor({state:'visible',timeout:30000})
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})
  const result=await page.evaluate(()=>{
    const frame=document.getElementById('component-fixture-frame');const text=frame?.textContent??''
    const canvases=[...(frame?.querySelectorAll('canvas')??[])].map(c=>({width:c.width,height:c.height}))
    return {state:document.documentElement.dataset.fixtureState,error:document.documentElement.dataset.fixtureError,old:text.includes('revision old, page 1'),modified:text.includes('revision new, page 1'),noPreview:text.includes('No preview'),canvases}
  })
  assert.equal(result.state,'ready',result.error)
  assert.equal(result.old,tag!=='lfsBefore');assert.equal(result.modified,true);assert.equal(result.noPreview,tag==='lfsBefore')
  assert.ok(result.canvases.filter(c=>c.width>0&&c.height>0).length>=(tag==='lfsBefore'?1:2))
  await frame.screenshot({path:out+'/'+tag+'.png',timeout:20000})
  const report={tag,result,failures,errors,consoleErrors}
  reports.push(report);console.log(JSON.stringify(report))
  writeFileSync(out+'/../render-proof.json',JSON.stringify(reports,null,2))
  assert.equal(errors.length,0,errors.join('\n'))
  // Only browser chrome housekeeping paths are unrelated to actual content; other resource failures fail.
  const unexpected=failures.filter(f=>{const u=new URL(f.url);return !['/favicon.ico','/.well-known/appspecific/com.chrome.devtools.json'].includes(u.pathname)})
  assert.deepEqual(unexpected,[])
  if(consoleErrors.length){for(const msg of consoleErrors){const u=msg.location.url;const allowed=failures.some(f=>f.url===u&&['/favicon.ico','/.well-known/appspecific/com.chrome.devtools.json'].includes(new URL(f.url).pathname));assert.ok(allowed,'Unexplained browser error: '+JSON.stringify(msg))}}
  await context.close()
 }
 assert.equal(reports.length,4)
 console.log('Real fixture: 4 verified rendered views; all PDF resource errors accounted for')
}finally{await browser.close()}
