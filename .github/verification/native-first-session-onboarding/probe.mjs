import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { openSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
const root=resolve(process.env.PROBE_ROOT)
const out=join(root,'artifacts');mkdirSync(out,{recursive:true})
const require=createRequire(join(root,'playwright','package.json'))
const { chromium }=require('playwright-core')
const safeEnvironment=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|LANG|LC_[A-Z_]+|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP|USER|LOGNAME|SHELL|TERM|TMPDIR|CI|GDK_BACKEND)$/.test(key)))
const env={...safeEnvironment, HOME:join(root,'home'),XDG_CONFIG_HOME:join(root,'home','.config'),XDG_CACHE_HOME:join(root,'home','.cache'),XDG_DATA_HOME:join(root,'home','.local','share'),ORCA_USER_DATA_PATH:join(root,'profile'),ORCA_DEV_USER_DATA_PATH:join(root,'profile'),ORCA_BACKGROUND_LAUNCH:'1'}
for(const key of Object.keys(env))if(/^(?:GH_TOKEN|GITHUB_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|CODEX_API_KEY)$/.test(key))delete env[key]
for(const p of [env.HOME,env.XDG_CONFIG_HOME,env.XDG_CACHE_HOME,env.XDG_DATA_HOME,env.ORCA_USER_DATA_PATH])mkdirSync(p,{recursive:true})
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const records=[]
function record(name,value){const row={name,value};records.push(row);console.log(JSON.stringify(row));writeFileSync(join(out,'observations.json'),JSON.stringify(records,null,2))}
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 // Actual native screenshots follow the interaction.
 record(name,{url:page.url(),text:text.slice(0,2500),controls:controls.slice(0,25)})
}
async function waitFor(fn,ms=30000){const end=Date.now()+ms;while(Date.now()<end){const x=await fn().catch(()=>null);if(x)return x;await delay(750)}return null}
async function main(){
 const fd=openSync(join(out,'app.log'),'w')
 app=spawn(process.env.PROBE_APP,['--remote-debugging-port=9222','--remote-debugging-address=127.0.0.1',`--user-data-dir=${env.ORCA_USER_DATA_PATH}`,'--ozone-platform=x11'],{env,cwd:root,stdio:['ignore',fd,fd]})
 record('launch',{pid:app.pid,version:process.env.PROBE_VERSION,platform:process.platform,arch:process.arch})
 const ready=await waitFor(async()=>{const response=await fetch('http://127.0.0.1:9222/json/list',{signal:AbortSignal.timeout(1500)});return response.ok&&(await response.json()).some(t=>t.type==='page')},65000)
 if(!ready)throw new Error('Packaged app did not expose a renderer CDP endpoint before timeout')
 browser=await chromium.connectOverCDP('http://127.0.0.1:9222',{timeout:10000})
 page=await waitFor(async()=>{for(const ctx of browser.contexts())for(const candidate of ctx.pages()){const u=candidate.url();if(u.startsWith('file:')||u.startsWith('app:')||u.startsWith('orca:')){const body=await candidate.locator('body').innerText({timeout:1500}).catch(()=>null);if(body&&body.trim())return candidate}}return null},60000)
 if(!page)throw new Error('No packaged Orca application renderer became ready')
 await page.setViewportSize({width:1280,height:900})
 await snapshot('01-native-startup')
 // Normal first-run dismissal; do not sign into agents or opt into data sharing.
 const modal=page.locator('[data-onboarding-modal]')
 if(await modal.isVisible().catch(()=>false)){
   await page.keyboard.press('Escape')
   const confirmation=page.getByRole('dialog',{name:'Skip onboarding?'})
   const skip=confirmation.getByRole('button',{name:'Skip',exact:true})
   if(await skip.isVisible().catch(()=>false)){await skip.click();await waitFor(async()=>!(await modal.isVisible()),10000)}
 }
 await snapshot('02-onboarding-state')

 const shot=async(name)=>{
   const session=await browser.contexts()[0].newCDPSession(page);
   try{
     const r=await Promise.race([session.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(10000).then(()=>{throw Error('native screenshot timeout')})]);
     const bytes=Buffer.from(r.data,'base64');writeFileSync(join(out,name+'.png'),bytes);
     record('native-screenshot',{name,bytes:bytes.length,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)});
     if(bytes.length<5000)throw Error('native screenshot suspiciously small')
   }finally{await session.detach().catch(()=>{})}
 }
 async function menuItems(name){
   const items=await page.locator('[role=menuitem]:visible, [role=menuitemradio]:visible, [role=menuitemcheckbox]:visible, [role=menu]:visible').evaluateAll(els=>els.map(e=>({role:e.getAttribute('role'),text:(e.innerText??'').trim(),checked:e.getAttribute('aria-checked')})));
   record(name,items);return items
 }

 // No project creation, agent invocation or external host action. Only inspect the normal local UI.
 const threadOptions=page.getByRole('button',{name:/^Thread options(?:\s|\(|$)/}).first()
 await threadOptions.waitFor({state:'visible',timeout:20000})
 const sidebarActions=page.locator('[data-sidebar-header-actions]')
 const addProject=sidebarActions.getByRole('button',{name:'Add project',exact:true})
 const startAdd=page.getByRole('button',{name:/^Add project · Project or folder$/})
 const beforeCount=await addProject.count()
 record('fresh-threads-entry',{sidebarAddProject:beforeCount,centerStartAddProjectVisible:await startAdd.isVisible().catch(()=>false)})
 if(beforeCount!==0)throw Error('Sidebar Add project available in fresh Threads; mismatch not reproduced')
 await threadOptions.hover()
 await shot('03-fresh-threads-no-sidebar-add-project')
 await threadOptions.click()
 const show=page.getByRole('menuitem',{name:/^Show(?:\s+Threads)?$/}).first()
 await show.waitFor({state:'visible',timeout:10000})
 await show.hover()
 const workspaces=page.getByRole('menuitemradio',{name:'Workspaces',exact:true})
 await workspaces.waitFor({state:'visible',timeout:10000})
 await menuItems('workspaces-view-option')
 await shot('04-thread-options-show-workspaces')
 await workspaces.click()
 await page.keyboard.press('Escape')
 if(await page.getByRole('menu').first().isVisible().catch(()=>false))await page.keyboard.press('Escape')
 const workspaceOptions=page.getByRole('button',{name:/^Workspace options(?:\s|\(|$)/}).first()
 await workspaceOptions.waitFor({state:'visible',timeout:15000})
 await workspaceOptions.hover()
 await addProject.waitFor({state:'visible',timeout:15000})
 await addProject.hover()
 await delay(700)
 await shot('05-workspaces-add-project-button')
 await addProject.click()
 const browse=page.getByRole('menuitem',{name:/^Browse folder/}).first()
 await browse.waitFor({state:'visible',timeout:10000})
 await menuItems('local-add-project-menu')
 await shot('06-add-project-browse-folder')
 record('confirmed',{freshThreadsSidebarAddProject:false,workspacesSidebarAddProject:true,browseFolderVisible:true,platform:process.platform})
 await page.keyboard.press('Escape')
}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
