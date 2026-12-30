import { createRequire } from 'node:module'
import { spawn, execFileSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
const run = promisify(execFile)
const root=resolve(process.env.PROBE_ROOT)
const out=join(root,'artifacts');mkdirSync(out,{recursive:true})
const require=createRequire(join(root,'playwright','package.json'))
const { chromium }=require('playwright-core')
const safeEnvironment=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|LANG|LC_[A-Z_]+|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP|USER|LOGNAME|SHELL|TERM|TMPDIR|CI|GDK_BACKEND)$/.test(key)))
const env={...safeEnvironment, HOME:join(root,'home'),XDG_CONFIG_HOME:join(root,'home','.config'),XDG_CACHE_HOME:join(root,'home','.cache'),XDG_DATA_HOME:join(root,'home','.local','share'),ORCA_USER_DATA_PATH:join(root,'profile'),ORCA_BACKGROUND_LAUNCH:'1'}
for(const key of Object.keys(env))if(/^(?:GH_TOKEN|GITHUB_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|CODEX_API_KEY)$/.test(key))delete env[key]
for(const p of [env.HOME,env.XDG_CONFIG_HOME,env.XDG_CACHE_HOME,env.XDG_DATA_HOME,env.ORCA_USER_DATA_PATH])mkdirSync(p,{recursive:true})
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const records=[]
function record(name,value){const row={name,value};records.push(row);console.log(JSON.stringify(row));writeFileSync(join(out,'observations.json'),JSON.stringify(records,null,2))}
const testRepo=join(root,'project');mkdirSync(testRepo,{recursive:true})
const git=(...args)=>execFileSync('git',args,{cwd:testRepo,env,encoding:'utf8'}).trim()
git('init','-qb','main');git('config','user.name','Desktop Test');git('config','user.email','desktop-test@example.invalid')
writeFileSync(join(testRepo,'README.md'),'# Disposable Orca project\n\nA native desktop verification fixture.\n')
writeFileSync(join(testRepo,'probe.txt'),'baseline line\n')
mkdirSync(join(testRepo,'src'),{recursive:true});writeFileSync(join(testRepo,'src','index.js'),'export const answer = 42\n')
git('add','-A');git('commit','-qm','seed test repository')
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 await page.screenshot({path:join(out,name+'.png'),timeout:10000}).catch(e=>record('screenshot-error',String(e)))
 record(name,{url:page.url(),text:text.slice(0,2500),controls:controls.slice(0,25)})
}
async function cli(args,cwd=testRepo,quiet=false){
 try{const {stdout,stderr}=await run('orca-ide',args,{cwd,env,timeout:20000,maxBuffer:1000000});const value=JSON.parse(stdout);if(!quiet)record('cli '+args.join(' '),value);return value}
 catch(e){if(!quiet)record('cli failure '+args.join(' '),{message:String(e.message).slice(0,500),stdout:String(e.stdout??'').slice(0,1200),stderr:String(e.stderr??'').slice(0,1200)});return null}
}
function findMatching(o,predicate){if(!o||typeof o!=='object')return null;if(predicate(o))return o;for(const v of Object.values(o)){const x=findMatching(v,predicate);if(x)return x}return null}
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
 const status=await waitFor(async()=>cli(['status','--json'],testRepo,true),25000)
 if(!status){record('runtime-not-ready','The actual packaged desktop CLI could not connect to the isolated desktop runtime.');return}
 record('runtime-status',status)
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry){record('project-not-created','No exact seeded repo returned by actual CLI.');return}
 await snapshot('03-project-added')
 const created=await cli(['worktree','create','--repo','id:'+entry.id,'--name','native-desktop-probe','--branch','native-desktop-probe','--base-branch','main','--setup','skip','--no-parent','--json'])
 const gitList=git('worktree','list','--porcelain');record('git-worktree-list',gitList)
 const paths=gitList.split('\n').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9))
 const child=paths.find(p=>resolve(p)!==testRepo)
 if(!created||!child||!existsSync(join(child,'probe.txt'))){record('workspace-not-created','Expected real second Git worktree missing.');return}
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])
 // The UI is activated via a normal public CLI command, in a fully isolated CI display.
 await cli(['worktree','activate','--worktree','path:'+child,'--json'])

 const dismiss=page.getByRole('button',{name:'Dismiss update',exact:true})
 if(await dismiss.isVisible().catch(()=>false))await dismiss.click()
 const visible=async(sel,ms=12000)=>waitFor(async()=>{const x=page.locator(sel).filter({visible:true}).first();return await x.isVisible().catch(()=>false)?x:null},ms)
 const byRole=async(role,name,ms=12000)=>waitFor(async()=>{const x=page.getByRole(role,{name}).filter({visible:true}).first();return await x.isVisible().catch(()=>false)?x:null},ms)
 const byText=async(name,ms=12000)=>waitFor(async()=>{const x=page.getByText(name,{exact:true}).filter({visible:true}).first();return await x.isVisible().catch(()=>false)?x:null},ms)
 const handleOf=v=>findMatching(v,x=>typeof x.handle==='string'&&x.handle.startsWith('term_'))?.handle??null
 const send=async(handle,cmd,cwd=child)=>cli(['terminal','send','--terminal',handle,'--text',cmd,'--enter','--json'],cwd)
 const getRead=async(handle,cwd=child)=>cli(['terminal','read','--terminal',handle,'--json'],cwd,true)
 const waitReady=async(handle,cwd=child)=>waitFor(async()=>{const p=await getRead(handle,cwd);return findMatching(p,x=>Array.isArray(x.tail))?.tail?.some(l=>l.trim().length>0)},20000)
 const readMarkers=async()=>page.evaluate(()=>{
   const vis=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0
   const summarize=e=>({text:e.innerText?.slice(0,400),title:e.getAttribute('data-tab-title')??e.getAttribute('title'),aria:e.getAttribute('aria-label'),tab:e.getAttribute('data-tab-id'),unread:e.querySelectorAll('[data-worktree-unread-alert], [data-worktree-card-slot=unread], .text-unread-bell, .bg-unread, .text-amber-500, .text-amber-500').length,icons:[...e.querySelectorAll('svg,[data-worktree-unread-alert],[data-worktree-card-slot]')].filter(vis).map(s=>({class:s.getAttribute('class'),title:s.getAttribute('aria-label'),slot:s.getAttribute('data-worktree-card-slot')})).slice(0,20)})
   const tabs=[...document.querySelectorAll('[data-testid=sortable-tab],[data-tab-title]')].filter(vis).map(summarize)
   const cards=[...document.querySelectorAll('[data-worktree-card-hover-trigger], [data-worktree-card-active], [data-worktree-card-status-slot]')].filter(vis).map(summarize)
   const flags=[...document.querySelectorAll('[data-worktree-unread-alert], [data-worktree-card-slot=unread], .text-unread-bell, .bg-unread')].filter(vis).map(e=>({class:e.getAttribute('class'),subject:e.closest('[data-testid=sortable-tab], [data-worktree-card-hover-trigger], [data-worktree-card-active]')?.innerText?.slice(0,150),tab:e.closest('[data-tab-id]')?.getAttribute('data-tab-title'),outer:e.outerHTML.slice(0,600)}))
   return {tabs,cards,flags,body:document.body.innerText.slice(0,4000)}
 })
 // Actual settings UI: skip if terminal bell cannot be confirmed enabled, not a product failure.
 const settings=await byRole('button','Settings')
 if(settings)await settings.click()
 const settingsMenuItem=await byRole('menuitem','Settings',5000)??await byText('Settings',5000)
 if(settingsMenuItem&&await settingsMenuItem.isVisible().catch(()=>false))await settingsMenuItem.click()
 const notifications=await byText('Notifications',8000)
 if(notifications)await notifications.click()
 const row=await byText('Terminal bell',8000)
 if(row){
    const switchState=await row.evaluate(e=>{let p=e;for(let i=0;i<5&&p;i++,p=p.parentElement){const s=p.querySelector('[role=switch],button[aria-checked],input[type=checkbox]');if(s)return {checked:s.getAttribute('aria-checked')??String(s.checked),text:p.innerText}}return null})
    record('terminal-bell-setting',switchState)
    if(switchState?.checked==='false'){
       const button=row.locator('xpath=ancestor::*[.//*[@role="switch"]][1]').getByRole('switch')
       if(await button.count()===1)await button.click()
       record('terminal-bell-setting-after',await row.evaluate(e=>{let p=e;for(let i=0;i<5&&p;i++,p=p.parentElement){const s=p.querySelector('[role=switch],button[aria-checked],input[type=checkbox]');if(s)return {checked:s.getAttribute('aria-checked')??String(s.checked),text:p.innerText}}return null}))
    }
 } else record('terminal-bell-setting-not-located',await page.locator('body').innerText())
 await page.keyboard.press('Escape')
 await cli(['worktree','activate','--worktree','path:'+child,'--json'])
 const ensureSidebar=async()=>{const threads=page.getByText('Threads',{exact:true});const add=page.getByRole('button',{name:'Add project',exact:true});if(!await threads.isVisible().catch(()=>false)&&!await add.isVisible().catch(()=>false)){const toggle=await byRole('button','Toggle sidebar',6000);if(toggle)await toggle.click()}await delay(1000)}
 await ensureSidebar()
 const a=handleOf(await cli(['terminal','create','--worktree','path:'+child,'--title','Local bell test','--focus','--json'],child))
 const b=handleOf(await cli(['terminal','create','--worktree','path:'+child,'--title','Local wait','--focus','--json'],child))
 if(!a||!b){record('probe-skipped','Could not create two local terminals');return}
 await waitReady(a);await waitReady(b)
 await cli(['terminal','switch','--terminal',a,'--json'],child)
 record('local-before',await readMarkers())
 await send(a,"sleep 5; printf '\\a'; printf 'LOCAL_BELL_COMPLETED\\n'")
 await cli(['terminal','switch','--terminal',b,'--json'],child)
 const done=await waitFor(async()=>{const p=await getRead(a);const tail=findMatching(p,x=>Array.isArray(x.tail))?.tail??[];return tail.some(l=>l.trim()==='LOCAL_BELL_COMPLETED')?tail:null},16000)
 record('local-real-bell-output',done)
 await delay(2000)
 record('local-after',await readMarkers())
 await cli(['terminal','switch','--terminal',a,'--json'],child)
 await delay(2000)
 record('local-cleared',await readMarkers())
 // Native app imported the isolated ~/.ssh/config alias as documented.
 await ensureSidebar()
 // Inventory exact SSH alias import; this is the production preload's normal read-only API.
 const targets=await page.evaluate(async()=>{const list=await window.api?.ssh?.listTargets?.();return Array.isArray(list)?list.map(t=>({id:t.id,label:t.label,host:t.host,port:t.port})):null}).catch(e=>String(e))
 record('ssh-target-inventory',targets)
 let add=await byRole('button','Add project',8000)
 if(!add){const newButton=await byRole('button','New',5000);if(newButton){await newButton.click();const addItem=await byRole('menuitem',/Add project/,6000);if(addItem){await addItem.hover();add=await byRole('button','Add project',5000)}}}

 if(!add){record('remote-admission-blocked','Add project action not visible');await snapshot('04-remote-admission');return}
 await add.click()
 const chooser=await byRole('menuitem',/Project host:/,8000)
 const chooserAny=chooser??await visible('[aria-label^="Project host:"]',8000)
 if(!chooserAny){record('remote-admission-blocked','Project host menu not visible');await snapshot('04-remote-admission');return}
 await chooserAny.hover()
 const host=await byRole('menuitem',/disposable-loopback/,12000)
 if(!host){record('remote-admission-blocked','Pre-imported test SSH alias not present');await snapshot('04-remote-host-menu');return}
 const connect=host.getByRole('button',{name:'Connect',exact:true})
 if(await connect.isVisible().catch(()=>false))await connect.click()
 else await host.click()
 // Managed SSH setup may take time; wait for host selector showing the real alias.
 const selected=await visible('[aria-label*="disposable-loopback"]',90000)
 record('selected-remote-host',selected?await selected.getAttribute('aria-label'):null)
 if(!selected){await snapshot('04-remote-host-connect');record('remote-admission-blocked','SSH host not selected through UI');return}
 const browse=await byRole('menuitem',/Browse folder/,12000)
 if(!browse){record('remote-admission-blocked','No Browse folder on selected remote host');return}
 await browse.click()
 const hostPath=await visible('#server-project-path',12000)
 if(!hostPath){const enter=await byText('Enter host path',8000);if(enter)await enter.click()}
 const input=hostPath??await visible('#server-project-path',12000)
 if(!input){await snapshot('05-remote-project-dialog');record('remote-admission-blocked','No supported host path entry; remote browse may use different dialog');return}
 await input.fill('/home/orca-remote-probe/remote-project')
 const addGit=await byRole('button','Add Git Project',12000)
 if(!addGit){record('remote-admission-blocked','Add Git Project control not available');return}
 await addGit.click()
 const remote=await byRole('button',/remote-project/,60000)??await byText('remote-project',10000)
 record('remote-project-visible',!!remote)
 if(!remote){await snapshot('06-remote-project');record('remote-admission-blocked','Actual remote project not visible after normal add');return}
 await remote.click()
 await snapshot('06-remote-project')
 const terminal=await visible('.xterm-screen',40000)
 if(!terminal){record('remote-probe-skipped','No visible real terminal in remote project');return}
 await terminal.click()
 await page.keyboard.type("id -un; pwd")
 await page.keyboard.press('Enter')
 const sshProof=await waitFor(async()=>{const a=await terminal.evaluate(e=>e.closest('.xterm')?.querySelector('.xterm-rows')?.innerText??'');return /\borca-remote-probe\b/.test(a)&&a.includes('remote-project')?a:null},18000)
 record('remote-shell-proof',sshProof)
 if(!sshProof||!sshProof.includes('remote-project')){record('remote-probe-skipped','Could not verify actual remote SSH shell user and cwd');return}
 const remoteTabs=await readMarkers();record('remote-before',remoteTabs)
 // Use actual terminal UI and another workspace, exactly the reporter's alternative.
 await page.keyboard.type("sleep 5; printf '\\a'; printf 'SSH_BELL_COMPLETED\\n'")
 await page.keyboard.press('Enter')
 await cli(['worktree','activate','--worktree','path:'+child,'--json'])
 await delay(9000)
 record('remote-after-away',await readMarkers())
 // Observe tab marker without clicking terminal through host's workspace navigation; read may clear as expected.
 const remoteAgain=await byRole('button',/remote-project/,8000)??await byText('remote-project',8000)
 if(remoteAgain){await remoteAgain.click();await delay(1500);record('remote-cleared',await readMarkers());record('remote-completion-visible',await page.locator('body').innerText())}

}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
