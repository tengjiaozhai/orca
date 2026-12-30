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



 // Choose actual visible sidebar mode control, not the Workspaces rail button.
 const view=page.getByRole('radio',{name:/Workspaces.*Agents grouped by git worktree/i})
 if(await view.isVisible().catch(()=>false)){await view.click();const done=page.getByRole('button',{name:'Done',exact:true});if(await done.isVisible().catch(()=>false)) await done.click()}
 else {
   const opts=page.getByRole('button',{name:'Thread options',exact:true})
   if(await opts.isVisible().catch(()=>false)){
     await opts.click();const show=page.getByRole('menuitem',{name:'Show',exact:true})
     if(await show.isVisible().catch(()=>false)){await show.hover();const workspaces=page.getByRole('menuitemradio',{name:'Workspaces',exact:true});if(await workspaces.isVisible().catch(()=>false))await workspaces.click()}
   }
 }
 await snapshot('04-workspaces-mode')
 const target= (await cli(['worktree','create','--repo','id:'+entry.id,'--name','Destination workspace','--branch','feature/destination','--base-branch','main','--setup','skip','--no-parent','--activate','--json']))?.result?.worktree
 const source= (await cli(['worktree','create','--repo','id:'+entry.id,'--name','Source workspace','--branch','feature/source','--base-branch','main','--setup','skip','--no-parent','--activate','--json']))?.result?.worktree
 assert.ok(source?.id&&target?.id&&source.path&&target.path)
 assert.notEqual(source.id,target.id)
 // No user files or providers. The process is outside the checkout that may be removed.
 const marker=join(root,'terminal-process.txt'), script=join(root,'seed-process.sh')
 writeFileSync(script,'#!/bin/sh\nprintf "PROBE_START pid=%s\\n" "$$"\ni=0\nwhile :; do i=$((i+1)); printf "%s %s\\n" "$$" "$i" >> "$1"; sleep 1; done\n')
 const term=await cli(['terminal','create','--worktree','id:'+source.id,'--title','Move process probe','--focus','--command',`sh "${script}" "${marker}"`,'--keep-open','--json'])
 let handle=term?.result?.terminal?.handle
 assert.ok(handle)
 const readMarker=()=>existsSync(marker)?readFileSync(marker,'utf8').trim().split('\n').filter(Boolean).map(line=>line.split(' ').map(Number)):[]
 const first=await waitFor(async()=>readMarker().length>=3?readMarker():null,15000)
 assert.ok(first?.length>=3,'Actual running seeded process must be proven before dragging')
 const pid=first[0][0];assert.ok(first.every(r=>r[0]===pid))
 const readBefore=await cli(['terminal','read','--terminal',handle,'--json'])
 const listBefore=await cli(['terminal','list','--worktree','id:'+source.id,'--json'])
 const beforeTab=term?.result?.terminal?.tabId??findMatching(listBefore,x=>x.handle===handle)?.tabId
 await snapshot('05-source-running')
 // Match real DOM node by exact worktree id, not text alone.
 const selectorFor=(attribute,id)=>`[${attribute}="${id.replaceAll('\\','\\\\').replaceAll('"','\\"')}"]`
 const targetRow=page.locator('[data-worktree-sidebar] [role=option]'+selectorFor('data-worktree-id',target.id)).first()
 const sourceStrip=page.locator('[data-tab-group-strip-id]'+selectorFor('data-worktree-id',source.id)).first()
 let tab=sourceStrip.locator('[data-tab-id]').filter({hasText:'Move process probe'}).first()
 if(!(await tab.isVisible().catch(()=>false))&&beforeTab)tab=sourceStrip.locator(selectorFor('data-tab-id',beforeTab)).first()
 const hasGeometry=await waitFor(async()=>await targetRow.isVisible()&&await tab.isVisible()?true:null,20000)
 if(!hasGeometry){record('unavailable-ui',{reason:'Actual target workspace row or named source tab not visible, no drag performed',sourceTab:beforeTab,target:target.id,sidebar:await page.locator('[data-worktree-sidebar]').count()});return}
 const tabId=await tab.getAttribute('data-tab-id')
 const beforePtys=await page.locator('[data-terminal-tab-id]'+selectorFor('data-terminal-tab-id',tabId)+' [data-pty-id]').evaluateAll(es=>es.map(e=>e.getAttribute('data-pty-id'))).catch(()=>[])
 record('before-move',{tabId,handle,pid,markers:first.slice(-3),beforePtys,hasScrollback:JSON.stringify(readBefore).includes('PROBE_START'),sourcePath:source.path,destinationPath:target.path})
 const from=await tab.boundingBox(),to=await targetRow.boundingBox()
 assert.ok(from&&to)
 await page.mouse.move(from.x+Math.min(35,from.width/2),from.y+from.height/2)
 await page.mouse.down()
 await page.mouse.move(from.x+Math.min(35,from.width/2),from.y+from.height/2+12,{steps:4})
 await page.mouse.move(to.x+Math.min(70,to.width/2),to.y+to.height/2,{steps:25})
 const targetStrip=page.locator('[data-tab-group-strip-id]'+selectorFor('data-worktree-id',target.id)).first()
 const opened=await waitFor(async()=>await targetStrip.isVisible().catch(()=>false)?true:null,10000)
 if(!opened){await page.keyboard.press('Escape');await page.mouse.up();record('unavailable-ui',{reason:'Pointer hold did not reveal destination strip; no move verified'});await snapshot('06-hold-failed');return}
 const targetTab=targetStrip.locator('[data-tab-id]:visible').last()
 const dest=await targetTab.boundingBox()
 if(!dest){await page.keyboard.press('Escape');await page.mouse.up();record('unavailable-ui',{reason:'Destination has no existing visible tab drop geometry'});return}
 await page.mouse.move(dest.x+dest.width*.75,dest.y+dest.height/2,{steps:25})
 await delay(500)
 await snapshot('06-before-drop')
 await page.mouse.up()
 // Only a visible target tab with the exact original tab ID and backend target list is proof of move.
 const moved=targetStrip.locator(selectorFor('data-tab-id',tabId)).first()
 const movedVisible=await waitFor(async()=>await moved.isVisible().catch(()=>false)?true:null,12000)
 const targetList=await cli(['terminal','list','--worktree','id:'+target.id,'--json'])
 const sourceList=await cli(['terminal','list','--worktree','id:'+source.id,'--json'])
 const movedRow=findMatching(targetList,x=>typeof x.handle==='string'&&(x.tabId===tabId||x.handle===handle||JSON.stringify(x).includes('Move process probe')))
 const sameSource=findMatching(sourceList,x=>typeof x.handle==='string'&&(x.tabId===tabId||x.handle===handle||JSON.stringify(x).includes('Move process probe')))
 const after=readMarker()
 record('after-move',{movedVisible,movedRow,sameSource,pid,markers:after.slice(-3),samePid:after.every(r=>r[0]===pid)})
 await snapshot('07-after-drop')
 if(!movedVisible||!movedRow||sameSource||!after.every(r=>r[0]===pid)){record('unverified-move',{reason:'Do not delete original because move ownership is not confirmed'});return}
 handle=movedRow.handle
 const readAfter=await cli(['terminal','read','--terminal',handle,'--json'])
 const active=await waitFor(async()=>readMarker().length>=after.length+3?readMarker():null,10000)
 assert.ok(active?.length>after.length&&active.every(r=>r[0]===pid),'Process must continue after confirmed move')
 assert.equal(execFileSync('git',['-C',source.path,'status','--porcelain'],{env,encoding:'utf8'}).trim(),'','Only remove clean disposable source after ownership proven')
 const result=await cli(['worktree','rm','--worktree','id:'+source.id,'--delete-branch','--json'])
 const removed=result?.result?.removed===true&& !existsSync(source.path)&&existsSync(target.path)
 const afterDeletion=await waitFor(async()=>readMarker().length>=active.length+3?readMarker():null,12000)
 const shownAfter=await cli(['terminal','list','--worktree','id:'+target.id,'--json'])
 const readFinal=await cli(['terminal','read','--terminal',handle,'--json'])
 const stillVisible=await moved.isVisible().catch(()=>false)
 const afterPtys=await page.locator('[data-terminal-tab-id]'+selectorFor('data-terminal-tab-id',tabId)+' [data-pty-id]').evaluateAll(es=>es.map(e=>e.getAttribute('data-pty-id'))).catch(()=>[])
 record('summary',{removed,continuedAfterDeletion:Boolean(afterDeletion),samePid:afterDeletion?.every(r=>r[0]===pid)??false,pid,lastBefore:active.slice(-1),lastAfter:(afterDeletion??readMarker()).slice(-1),stillVisible,beforePtys,afterPtys,scrollbackBefore:JSON.stringify(readBefore).includes('PROBE_START'),scrollbackAfterMove:JSON.stringify(readAfter).includes('PROBE_START'),scrollbackAfterDeletion:JSON.stringify(readFinal).includes('PROBE_START'),terminalStillListed:Boolean(findMatching(shownAfter,x=>typeof x.handle==='string'&&(x.tabId===tabId||x.handle===handle)))})
 await snapshot('08-after-source-removal')
 try{await run('kill',['-TERM',String(pid)],{env,timeout:2000})}catch{}
 }
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
