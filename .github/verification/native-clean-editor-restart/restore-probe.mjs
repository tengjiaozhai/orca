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

 const view=page.getByRole('radio',{name:/Workspaces.*Agents grouped by git worktree/i});if(await view.isVisible().catch(()=>false)){await view.click();const done=page.getByRole('button',{name:'Done',exact:true});if(await done.isVisible().catch(()=>false))await done.click()}
 const make=async(name,branch)=>(await page.evaluate(args=>window.api.worktrees.create(args),{repoId:entry.id,name,displayName:name,displayNameKind:'user',baseBranch:'main',branchNameOverride:branch,branchIntent:'create-new',setupDecision:'skip'}))?.worktree
 const a=await make('Restore Alpha','feature/restore-alpha');const b=await make('Restore Beta','feature/restore-beta');assert.ok(a?.id&&b?.id&&a.path&&b.path&&a.id!==b.id)
 const gitAt=(p,...args)=>execFileSync('git',args,{cwd:p,env,encoding:'utf8'}).trim();for(const [label,w] of [['ALPHA',a],['BETA',b]]){writeFileSync(join(w.path,'same.txt'),label+'_SAME_MARKER\n');writeFileSync(join(w.path,'second.txt'),label+'_SECOND_MARKER\n');gitAt(w.path,'add','same.txt','second.txt');gitAt(w.path,'commit','-qm','Seed '+label+' clean editor files');assert.equal(gitAt(w.path,'status','--porcelain'),'')}
 const strip=(w)=>page.locator('[data-tab-group-strip-id][data-worktree-id='+JSON.stringify(w.id)+']:visible').first();const tab=(w,name)=>strip(w).locator('[data-tab-id]:visible').filter({hasText:name}).first();const row=(w)=>page.locator('[data-worktree-sidebar] [role=option][data-worktree-id='+JSON.stringify(w.id)+']:visible').first();const editorText=async()=> (await page.locator('.cm-content:visible,.monaco-editor:visible .view-lines').allTextContents()).join('\n')
 const readView=async(w,expected)=>{const visible=await waitFor(async()=>{const value=await editorText();return value.includes(expected)?value:null},15000);const labels=await strip(w).locator('[data-tab-id]:visible').evaluateAll(es=>es.map(e=>({id:e.getAttribute('data-tab-id'),text:(e.textContent||'').trim(),active:e.getAttribute('data-active')}))).catch(()=>[]);return{visible,labels,rowCurrent:await row(w).getAttribute('aria-current',{timeout:1500}).catch(()=>null)}}
 const open=async(w,name)=>cli(['file','open',name,'--worktree','path:'+w.path,'--line','1','--column','1','--focus','--json'])
 await open(a,'same.txt');await open(a,'second.txt');const a2=await readView(a,'ALPHA_SECOND_MARKER');if(!a2.visible){record('harness-blocked','Alpha editor not shown');return}await tab(a,'same.txt').click({timeout:5000});const a1=await readView(a,'ALPHA_SAME_MARKER');record('alpha-before',a1);if(!a1.visible||!a1.labels.some(x=>x.text.includes('same.txt'))||!a1.labels.some(x=>x.text.includes('second.txt'))){record('harness-blocked','Alpha two tabs not confirmed');return}
 await open(b,'same.txt');await open(b,'second.txt');const b2=await readView(b,'BETA_SECOND_MARKER');record('beta-before',b2);await snapshot('before-normal-quit');if(!b2.visible||!b2.labels.some(x=>x.text.includes('same.txt'))||!b2.labels.some(x=>x.text.includes('second.txt'))){record('harness-blocked','Beta two tabs not confirmed');return}
 assert.equal(gitAt(a.path,'status','--porcelain'),'');assert.equal(gitAt(b.path,'status','--porcelain'),'');const oldPid=app.pid
 await page.keyboard.press('Control+Q').catch(()=>{});const cleanExit=await waitFor(async()=>app.exitCode!==null?{code:app.exitCode}:null,30000);record('normal-quit',{oldPid,cleanExit,signalCode:app.signalCode});if(cleanExit?.code!==0){record('harness-blocked','Normal Linux quit accelerator did not establish a clean app exit; do not test restoration');return}
 await browser.close().catch(()=>{});browser=null
 const resumeFd=openSync(join(out,'app-restored.log'),'w');app=spawn(process.env.PROBE_APP,['--remote-debugging-port=9223','--remote-debugging-address=127.0.0.1','--user-data-dir='+env.ORCA_USER_DATA_PATH,'--ozone-platform=x11'],{env,cwd:root,stdio:['ignore',resumeFd,resumeFd]});record('relaunch',{oldPid,newPid:app.pid,sameProfile:env.ORCA_USER_DATA_PATH})
 const ready2=await waitFor(async()=>{const res=await fetch('http://127.0.0.1:9223/json/list',{signal:AbortSignal.timeout(1500)});return res.ok&&(await res.json()).some(t=>t.type==='page')},65000);if(!ready2){record('harness-blocked','No relaunched CDP renderer');return}browser=await chromium.connectOverCDP('http://127.0.0.1:9223',{timeout:10000});page=await waitFor(async()=>{for(const ctx of browser.contexts())for(const p of ctx.pages()){const u=p.url();if(u.startsWith('file:')||u.startsWith('app:')||u.startsWith('orca:')){const body=await p.locator('body').innerText({timeout:1500}).catch(()=>null);if(body&&body.trim())return p}}return null},60000);if(!page){record('harness-blocked','Relaunch renderer not ready');return}
 await page.setViewportSize({width:1280,height:900})
 const automatic=await waitFor(async()=>{const e=await editorText();return e.includes('BETA_SECOND_MARKER')?e:null},30000);const activeRows=await page.locator('[data-worktree-sidebar] [role=option][aria-current="page"]:visible').evaluateAll(es=>es.map(e=>({id:e.getAttribute('data-worktree-id'),text:(e.textContent||'').trim()})));const autoB=await readView(b,'BETA_SECOND_MARKER');record('automatic-restore',{automatic,activeRows,autoB,editorNow:await editorText()});await snapshot('after-relaunch-before-navigation')
 if(!await row(a).isVisible().catch(()=>false)||!await row(b).isVisible().catch(()=>false)){record('harness-blocked','Sidebar rows unavailable after relaunch; do not open files to fake restoration');return}
 await row(a).click();const restoreA=await readView(a,'ALPHA_SAME_MARKER');record('alpha-restored',restoreA);await snapshot('alpha-restored')
 const inspectOther=async(w,name,marker)=>{const actual=tab(w,name);if(!await actual.isVisible().catch(()=>false))return{available:false};await actual.click();return{available:true,...await readView(w,marker)}}
 const alphaSecond=await inspectOther(a,'second.txt','ALPHA_SECOND_MARKER');await row(b).click();const restoreB=await readView(b,'BETA_SECOND_MARKER');const betaSame=await inspectOther(b,'same.txt','BETA_SAME_MARKER');record('summary',{automatic,activeRows,autoB,restoreA,alphaSecond,restoreB,betaSame,alphaClean:gitAt(a.path,'status','--porcelain')==='',betaClean:gitAt(b.path,'status','--porcelain')===''}) 
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
