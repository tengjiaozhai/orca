import { createRequire } from 'node:module'
import { spawn, execFileSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openSync, mkdirSync, writeFileSync, readFileSync, existsSync, renameSync } from 'node:fs'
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
writeFileSync(join(testRepo,'probe.txt'),'first line\nsecond line\nthird line\n')
mkdirSync(join(testRepo,'src'),{recursive:true});writeFileSync(join(testRepo,'src','index.js'),'export const answer = 42\n')
writeFileSync(join(testRepo,'brief-old-unique.txt'),'quick open unique file\n')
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
 await cli(['worktree','activate','--worktree','path:'+child,'--json'])
 const fileMarker='quick open unique file',oldName='brief-old-unique.txt',newName='brief-renamed-unique.txt'
 const dialog=page.getByRole('dialog',{name:'Go to file'})
 const field=page.getByRole('combobox',{name:'Go to file'})
 const old=dialog.getByRole('option').filter({hasText:oldName}),fresh=dialog.getByRole('option').filter({hasText:newName})
 const focusForSearch=async cwd=>{
   const opened=await cli(['file','open','probe.txt','--worktree','path:'+cwd,'--line','1','--column','1','--focus','--json'],cwd)
   const line=await waitFor(async()=>{const z=page.locator('.monaco-editor:visible .view-lines .view-line').filter({hasText:'first line'}).first();return await z.isVisible()?z:null},15000)
   if(!opened?.ok||!line)return false
   await line.click()
   return await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor'))
 }
 const openSearch=async (q,cwd=child)=>{
   if(!await focusForSearch(cwd)){record('quick-open-no-editor-focus','Actual editor focus not available, do not send shortcut.');return false}
   await page.keyboard.press('Control+p')
   if(!await waitFor(async()=>dialog.isVisible(),6000))return false
   const f=await field.isVisible().catch(()=>false)?field:page.getByLabel('Go to file',{exact:true}).first()
   if(!await f.isVisible().catch(()=>false))return false
   await f.fill(q);return true
 }
 const close=async()=>{await page.keyboard.press('Escape');await waitFor(async()=>!await dialog.isVisible(),5000)}
 const editorText=async()=>((await page.locator('.monaco-editor:visible .view-lines .view-line').allTextContents()).join('\n')).replace(/\u00a0/g,' ')
 if(!await openSearch(oldName)){record('quick-open-unsupported','Did not observe actual Go to file dialog');await snapshot('04-quick-open-missing');return}
 if(!await waitFor(async()=>old.isVisible(),18000)){record('quick-open-initial-not-ready',{text:await dialog.innerText()});await close();return}
 record('quick-open-initial',{oldResult:true,text:await dialog.innerText()})
 await old.click()
 if(!await waitFor(async()=>((await editorText()).includes(fileMarker)),15000)){record('quick-open-initial-file-failed',await editorText());return}
 const tab=page.locator('[data-tab-id]:visible').filter({hasText:oldName}).first()
 if(!await tab.isVisible()){record('quick-open-close-not-ready','Actual file tab not visible');return}
 await tab.hover()
 const closeButton=tab.getByRole('button',{name:'Close tab',exact:true})
 if(!await closeButton.isVisible().catch(()=>false)){record('quick-open-close-not-ready','Actual Close tab unavailable');return}
 await closeButton.click()
 if(!await waitFor(async()=>!await tab.isVisible(),10000)){record('quick-open-close-not-ready','File tab not closed');return}
 // Ordinary external rename after normal file opened and closed, no forced timing and no process race.
 renameSync(join(child,oldName),join(child,newName))
 const newRow=page.locator('[data-file-explorer-row]:visible').filter({hasText:newName}).first()
 if(!await waitFor(async()=>newRow.isVisible(),15000)){record('quick-open-explorer-watcher-not-ready','Explorer did not establish the new filename; cannot infer search cache defect');await snapshot('05-explorer-rename-not-ready');return}
 record('quick-open-real-rename',{oldExists:existsSync(join(child,oldName)),newText:readFileSync(join(child,newName),'utf8'),baseOldExists:existsSync(join(testRepo,oldName))})
 if(!await openSearch(newName)){record('quick-open-reopen-not-ready','Cannot reopen after real rename');return}
 const newFound=await waitFor(async()=>fresh.isVisible(),18000)
 record('quick-open-new-name',{found:!!newFound,text:await dialog.innerText()});await snapshot('06-new-search')
 if(!newFound){await close();return}
 await fresh.click();const newOpened=await waitFor(async()=>((await editorText()).includes(fileMarker)),12000)
 record('quick-open-new-opened',{opened:!!newOpened,buffer:await editorText()})
 if(!newOpened)return
 if(!await openSearch(oldName)){record('quick-open-old-query-not-ready','Cannot read old history query');return}
 const result=await waitFor(async()=>{const d=await dialog.innerText();if(await old.isVisible().catch(()=>false))return 'old-present';if(d.includes('No matching files.'))return 'no-match';return null},15000)
 record('quick-open-removed-name',{result,text:await dialog.innerText()});await snapshot('07-old-search')
 if(result==='old-present'){await old.click();record('quick-open-old-select-result',{dialogVisible:await dialog.isVisible().catch(()=>false),text:await dialog.innerText().catch(()=>null),oldExists:existsSync(join(child,oldName)),newExists:existsSync(join(child,newName))})}
 if(await dialog.isVisible().catch(()=>false))await close()
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'])
 if(!await openSearch(oldName,testRepo)){record('quick-open-base-query-not-ready','No base search dialog');return}
 const baseFound=await waitFor(async()=>old.isVisible(),15000)
 record('quick-open-base-scope-control',{oldFound:!!baseFound,baseOldExists:existsSync(join(testRepo,oldName)),text:await dialog.innerText()})
 await close()
 await snapshot('08-base-scope')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
