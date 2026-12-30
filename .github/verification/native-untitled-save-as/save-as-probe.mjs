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
writeFileSync(join(testRepo,'probe.txt'),'first line\nsecond line\nthird line\n')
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

 const collision='note-existing.md',target='note-final.md',marker1='UNTITLED_ALPHA_564',marker2='UNTITLED_BETA_565',expected=marker1+'\n'+marker2
 writeFileSync(join(child,collision),'CHILD_EXISTING_CONTROL\n');writeFileSync(join(testRepo,collision),'BASE_EXISTING_CONTROL\n');writeFileSync(join(testRepo,target),'BASE_FINAL_CONTROL\n');assert(!existsSync(join(child,target)));assert(!existsSync(join(child,'untitled.md')))
 assert((await cli(['worktree','activate','--worktree','path:'+child,'--json']))?.ok);const vis=async x=>x.isVisible().catch(()=>false)
 const search=page.locator('button[aria-label="Search worktrees and browser tabs"]:visible,button[aria-label="Search bots, workspaces, and browser tabs"]:visible').first();assert(await waitFor(()=>vis(search),10000));await search.click()
 const input=page.locator('input[aria-label="Jump to..."]:visible').first()
 record('actual-visible-palette-inputs',await page.locator('input:visible,textarea:visible,[contenteditable=true]:visible').evaluateAll(es=>es.map(e=>({tag:e.tagName,p:e.getAttribute('placeholder'),label:e.getAttribute('aria-label')}))))
 if(!await waitFor(()=>vis(input),12000)){record('harness-blocked','Actual New Markdown palette input not established');await snapshot('palette-unavailable');return}
 await input.fill('new markdown file')
 const action=page.getByRole('option').filter({hasText:'New Markdown File'}).filter({hasText:'Create an untitled markdown file in the active workspace.'});const options=await page.getByRole('option').evaluateAll(es=>es.map(e=>e.innerText));record('actual-new-markdown-options',options)
 if(!await waitFor(()=>vis(action),15000)){record('harness-blocked','Actual New Markdown File action missing');await snapshot('new-action-unavailable');return}
 await snapshot('04-native-new-markdown-action');await action.click()
 const untitledTab=page.locator('[data-tab-id]:visible').filter({hasText:'untitled.md'}).first();assert(await waitFor(async()=>existsSync(join(child,'untitled.md'))&&vis(untitledTab),20000),'No actual backing file/tab');assert.equal(readFileSync(join(child,'untitled.md'),'utf8'),'');const oldTabId=await untitledTab.getAttribute('data-tab-id')
 const source=page.locator('[aria-label="Source"]:visible').first();if(await vis(source))await source.click()
 const monaco=page.locator('.monaco-editor:visible .view-lines .view-line').first(),cm=page.locator('.cm-content:visible').first();const editor=await waitFor(async()=>await vis(monaco)?monaco:await vis(cm)?cm:null,15000);assert(editor);await editor.click();assert(await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor,.cm-content')),'Actual source editor focus missing');await page.keyboard.type(marker1);await page.keyboard.press('Enter');await page.keyboard.type(marker2)
 const text=async()=>((await page.locator('.monaco-editor:visible .view-lines .view-line,.cm-content:visible .cm-line').allTextContents()).join('\n')).replace(/\u00a0/g,' ');assert(await waitFor(async()=>(await text()).includes(expected),8000));assert.equal(readFileSync(join(child,'untitled.md'),'utf8'),'','Draft not unsaved; stop');await snapshot('05-actual-untitled-dirty-source')
 const save=page.getByRole('dialog',{name:'Save as',exact:true}),name=save.getByLabel('Name',{exact:true}),folder=save.getByLabel('Folder',{exact:true}),submit=save.getByRole('button',{name:'Save',exact:true}),cancel=save.getByRole('button',{name:'Cancel',exact:true})
 await page.keyboard.press('Control+s');assert(await waitFor(()=>vis(save),8000),'No actual Save as dialog');assert.equal(await folder.inputValue(),child);await name.fill('note-existing');await submit.click();const refusal=save.getByText('A file with that name already exists',{exact:true});assert(await waitFor(()=>vis(refusal),10000),'Collision refusal not established');assert.equal(readFileSync(join(child,collision),'utf8'),'CHILD_EXISTING_CONTROL\n');assert.equal(readFileSync(join(child,'untitled.md'),'utf8'),'');await snapshot('06-collision-refused');await cancel.click();assert(await waitFor(async()=>!await vis(save),6000));assert(await waitFor(async()=>(await text()).includes(expected),8000),'Cancel lost actual draft');assert.equal(await untitledTab.getAttribute('data-tab-id'),oldTabId);assert.equal(readFileSync(join(child,'untitled.md'),'utf8'),'')
 const active=await vis(monaco)?monaco:cm;await active.click();assert(await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor,.cm-content')));await page.keyboard.press('Control+s');assert(await waitFor(()=>vis(save),8000));assert.equal(await folder.inputValue(),child);await name.fill('note-final');await submit.click();assert(await waitFor(async()=>!await vis(save)&&existsSync(join(child,target)),20000),'Actual new path save not established')
 const finalTab=page.locator('[data-tab-id]:visible').filter({hasText:target}).first();assert(await waitFor(()=>vis(finalTab),12000));const actual=readFileSync(join(child,target),'utf8');record('actual-named-note-bytes',{actual,expected});assert.equal(actual,expected);assert(!existsSync(join(child,'untitled.md')));assert.equal(readFileSync(join(child,collision),'utf8'),'CHILD_EXISTING_CONTROL\n');assert.equal(readFileSync(join(testRepo,collision),'utf8'),'BASE_EXISTING_CONTROL\n');assert.equal(readFileSync(join(testRepo,target),'utf8'),'BASE_FINAL_CONTROL\n');assert(!existsSync(join(testRepo,'untitled.md')));record('real-untitled-save-as-result',{oldTabId,newTabId:await finalTab.getAttribute('data-tab-id'),actual,target,sourceBackingRemoved:true,otherWorkspaceUnchanged:true,collisionProtected:true});await snapshot('07-named-note')
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
