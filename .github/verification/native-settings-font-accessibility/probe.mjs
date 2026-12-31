import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { openSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
const root=resolve(process.env.PROBE_ROOT)
const out=join(root,'artifacts');mkdirSync(out,{recursive:true})
const require=createRequire(join(root,'playwright','package.json'))
const { chromium }=require('playwright-core')
const safeEnvironment=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|LANG|LC_[A-Z_]+|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP|USER|LOGNAME|SHELL|TERM|TMPDIR|CI|GDK_BACKEND)$/.test(key)))
const env={...safeEnvironment,HOME:join(root,'home'),XDG_CONFIG_HOME:join(root,'home','.config'),XDG_CACHE_HOME:join(root,'home','.cache'),XDG_DATA_HOME:join(root,'home','.local','share'),ORCA_USER_DATA_PATH:join(root,'profile'),ORCA_DEV_USER_DATA_PATH:join(root,'profile'),ORCA_BACKGROUND_LAUNCH:'1'}
for(const p of [env.HOME,env.XDG_CONFIG_HOME,env.XDG_CACHE_HOME,env.XDG_DATA_HOME,env.ORCA_USER_DATA_PATH])mkdirSync(p,{recursive:true})
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const records=[]
function record(name,value){const row={name,value};records.push(row);console.log(JSON.stringify(row));writeFileSync(join(out,'observations.json'),JSON.stringify(records,null,2))}
async function waitFor(fn,ms=30000){const end=Date.now()+ms;while(Date.now()<end){const x=await fn().catch(()=>null);if(x)return x;await delay(400)}return null}
let app,browser,page,session
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 record(name,{url:page.url(),text:text.slice(0,3500),controls:controls.slice(0,75)})
 try{const shot=await Promise.race([session.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(8000).then(()=>{throw Error('capture unavailable')})]);const data=Buffer.from(shot.data,'base64');if(data.length>1000){writeFileSync(join(out,name+'.png'),data);record('screenshot',{name,bytes:data.length,width:data.readUInt32BE(16),height:data.readUInt32BE(20)})}}catch(e){record('screenshot-unavailable',String(e))}
}
const row=(title)=>page.locator('[data-settings-search-title="'+title+'"]')
const search=()=>page.getByPlaceholder('Search settings',{exact:true})
async function selectSetting(title){
 await search().fill(title)
 const option=page.getByRole('option').filter({hasText:title})
 const found=await waitFor(async()=>await option.count()&&await option.first().isEnabled(),15000)
 if(!found)throw Error('No search result for '+title)
 await option.first().click()
 await row(title).locator('input[role="combobox"]').waitFor({state:'visible',timeout:18000})
}
async function inspectFont(title,label){
 const field=row(title).locator('input[role="combobox"]');await field.scrollIntoViewIfNeeded();await field.click();await delay(250)
 const initial=await field.inputValue()
 const focused=await field.evaluate(el=>el===document.activeElement)
 const {root:doc}=await session.send('DOM.getDocument')
 const {nodeId}=await session.send('DOM.querySelector',{nodeId:doc.nodeId,selector:'[data-settings-search-title="'+title+'"] input[role="combobox"]'})
 if(!nodeId)throw Error('Actual DOM control node unavailable')
 const {nodes}=await session.send('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:false})
 const ax=nodes.find(n=>n.role?.value==='combobox')??nodes[0]
 const info={title,expectedLabel:label,focused,name:ax?.name?.value??'',role:ax?.role?.value,value:ax?.value?.value??'',properties:ax?.properties?.filter(p=>['focusable','focused','editable','expanded'].includes(p.name)),sources:ax?.name?.sources??[],placeholder:await field.getAttribute('placeholder')}
 record('native-ax-font-control',info)
 await page.keyboard.press('ArrowDown')
 const expanded=await field.getAttribute('aria-expanded')==='true'
 const options=page.locator('[role="listbox"] [role="option"]:visible')
 const menu=await waitFor(async()=>await options.count()>0,10000)
 await page.keyboard.press('Escape')
 const collapsed=await field.getAttribute('aria-expanded')==='false'
 record('font-keyboard-control',{title,expanded,menu:!!menu,collapsed,valueUnchanged:(await field.inputValue())===initial})
 // A normal pointer focus and keyboard menu operation must work both before/after.
 if(!focused||ax?.role?.value!=='combobox'||!expanded||!collapsed||(await field.inputValue())!==initial)throw Error('Font keyboard control failed '+title)
 return info
}
async function main(){
 const fd=openSync(join(out,'app.log'),'w')
 const args=[...(process.env.PROBE_APP_ROOT?[process.env.PROBE_APP_ROOT]:[]),'--remote-debugging-port=9222','--remote-debugging-address=127.0.0.1','--user-data-dir='+env.ORCA_USER_DATA_PATH,'--ozone-platform=x11']
 app=spawn(process.env.PROBE_APP,args,{env,cwd:process.env.PROBE_APP_ROOT||root,stdio:['ignore',fd,fd]})
 record('launch',{pid:app.pid,version:process.env.PROBE_VERSION,platform:process.platform,arch:process.arch})
 const ready=await waitFor(async()=>{const response=await fetch('http://127.0.0.1:9222/json/list',{signal:AbortSignal.timeout(1500)});return response.ok&&(await response.json()).some(t=>t.type==='page')},65000)
 if(!ready)throw Error('No native renderer CDP')
 browser=await chromium.connectOverCDP('http://127.0.0.1:9222',{timeout:10000})
 page=await waitFor(async()=>{for(const ctx of browser.contexts())for(const candidate of ctx.pages()){if(/^(file:|app:|orca:)/.test(candidate.url())){const body=await candidate.locator('body').innerText({timeout:1500}).catch(()=>null);if(body&&body.trim())return candidate}}return null},60000)
 if(!page)throw Error('No application renderer')
 await page.setViewportSize({width:1280,height:900})
 session=await page.context().newCDPSession(page)
 await session.send('Accessibility.enable');await session.send('DOM.enable')
 // The initial renderer can load before onboarding arrives. Wait for the real dialog and use its normal dismiss control.
 await delay(5000)
 const modal=page.locator('[data-onboarding-overlay]')
 if(await modal.isVisible().catch(()=>false)){
   const later=page.getByRole('button',{name:'Set up later',exact:true})
   if(await later.isVisible().catch(()=>false))await later.click()
   else await page.keyboard.press('Escape')
   const skip=page.getByRole('button',{name:'Skip',exact:true})
   if(await waitFor(async()=>await skip.isVisible(),3500))await skip.click()
   if(!(await waitFor(async()=>!(await modal.isVisible()),12000)))throw Error('Onboarding did not dismiss')
 }
 const settings=page.getByRole('button',{name:'Settings',exact:true})
 if(await settings.count()===1){await settings.click()}else{const account=page.locator('button:visible').filter({hasText:'Settings'});if(await account.count()===1){await account.click()}else{await snapshot('settings-entry-unavailable');throw Error('Settings control missing')}}
 const menu=page.getByRole('menuitem',{name:'Settings',exact:true});if(await menu.isVisible().catch(()=>false)||await waitFor(async()=>await menu.isVisible(),3500))await menu.click()
 await search().waitFor({state:'visible',timeout:20000})
 await selectSetting('Interface font')
 const a=await inspectFont('Interface font','Interface font')
 await snapshot('interface-font')
 // The Appearance pane has a separate Terminal typography control, with a different setting label.
 const terminal=row('Font family').locator('input[role="combobox"]')
 await terminal.waitFor({state:'visible',timeout:16000})
 const b=await inspectFont('Font family','Font family')
 await snapshot('terminal-font')
 await selectSetting('Editor font family')
 const c=await inspectFont('Editor font family','Editor font family')
 await snapshot('editor-font')
 const field=row('Editor font family').locator('input[role="combobox"]')
 const original=await field.inputValue()
 await field.fill('DejaVu Sans Mono');await page.keyboard.press('Tab')
 // Return through real Settings navigation to verify edit propagation.
 await selectSetting('Interface font');await selectSetting('Editor font family')
 const saved=await row('Editor font family').locator('input[role="combobox"]').inputValue()
 await row('Editor font family').locator('input[role="combobox"]').fill(original);await page.keyboard.press('Tab')
 const expected=process.env.PROBE_EXPECT_FIXED==='1'
 const named=[a,b,c].map(x=>x.name===x.expectedLabel)
 record('summary',{names:[a,b,c].map(x=>({title:x.title,name:x.name})),named,editPersistedAcrossNavigation:saved==='DejaVu Sans Mono',expectedFixed:expected})
 if(named.some(x=>x!==expected)||saved!=='DejaVu Sans Mono')process.exitCode=1
}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page&&session)await snapshot('final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(800);if(app.exitCode===null)app.kill('SIGKILL')}}
