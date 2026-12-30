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
 const make=async(name,branch,active=false)=>(await cli(['worktree','create','--repo','id:'+entry.id,'--name',name,'--branch',branch,'--base-branch','main','--setup','skip','--no-parent',...(active?['--activate']:[]),'--json']))?.result?.worktree
 const target=await make('Naming target','naming-initial',true);const peer=await make('Naming control','naming-control');assert.ok(target?.id&&peer?.id&&target.path!==peer.path)
 const gitAt=(p,...args)=>execFileSync('git',args,{cwd:p,env,encoding:'utf8'}).trim();const sel='id:'+target.id;const read=async(s)=> (await cli(['worktree','show','--worktree',s,'--json'],testRepo,true))?.result?.worktree
 const mainBefore=await read('path:'+testRepo),peerBefore=await read('id:'+peer.id);const stableHead=gitAt(target.path,'rev-parse','HEAD');assert.ok(mainBefore?.id&&peerBefore?.id);assert.equal(gitAt(target.path,'status','--porcelain'),'')
 await cli(['file','open','probe.txt','--worktree',sel,'--line','1','--column','1','--focus','--json'])
 const row=w=>page.locator('[data-worktree-sidebar] [role=option][data-worktree-id='+JSON.stringify(w.id)+']:visible').first();const title=w=>row(w).locator('[data-worktree-title-inline-rename]:visible').first();const titleText=async(w)=>title(w).innerText({timeout:1000}).catch(()=>null);const titleReady=await waitFor(async()=>await title(target).isVisible().catch(()=>false)?true:null,12000);if(!titleReady){record('harness-blocked','Visible actual workspace title not established');await snapshot('naming-sidebar-unavailable');return}
 const before=await read(sel);record('initial-naming',{before,title:await titleText(target),mainBefore,peerBefore,gitBranch:gitAt(target.path,'branch','--show-current')})
 const pinned='Pinned Routing Review';await title(target).dblclick();const input=page.getByRole('textbox',{name:'Rename workspace'});const inlineReady=await waitFor(async()=>await input.isVisible().catch(()=>false)?true:null,5000);if(inlineReady){await input.fill(pinned);await input.press('Enter');record('rename-method','visible inline sidebar rename')}else{await page.keyboard.press('Escape');await cli(['worktree','set','--worktree',sel,'--display-name',pinned,'--json']);record('rename-method','public CLI display name')}
 async function observe(label,branch,displayName,mode){const started=Date.now();const settled=await waitFor(async()=>{const w=await read(sel),visible=await titleText(target);if(w?.branch==='refs/heads/'+branch&&w?.displayName===displayName&&w?.displayNameMode===mode&&visible?.includes(displayName))return{w,visible};await delay(1500);return null},45000);const shown=await read(sel);const v={label,settled,elapsedMs:Date.now()-started,actualBranch:gitAt(target.path,'branch','--show-current'),actualHead:gitAt(target.path,'rev-parse','HEAD'),shown,visibleTitle:await titleText(target),sameWorktree:shown?.id===target.id,sameInstance:shown?.instanceId===target.instanceId};record(label,v);await snapshot(label);return v}
 const pin=await observe('custom-before-external-rename','naming-initial',pinned,'fixed');if(!pin.settled){record('unverified-custom','Cannot establish initial custom name; no branch change test');return}
 assert.equal(gitAt(target.path,'status','--porcelain'),'');gitAt(target.path,'branch','-m','naming-first');assert.equal(gitAt(target.path,'branch','--show-current'),'naming-first');const kept=await observe('custom-survives-rename','naming-first',pinned,'fixed')
 const clear=await cli(['worktree','set','--worktree',sel,'--display-name','','--json']);record('clear-explicit-cli',clear);const automatic=await observe('clear-resumes-auto','naming-first','naming-first','automatic');if(!automatic.settled){record('candidate-observation','Clear mode not established; check if prior #52623 regression or stale listing before continuing');return}
 assert.equal(gitAt(target.path,'status','--porcelain'),'');gitAt(target.path,'branch','-m','naming-second');const follows=await observe('automatic-follows-rename','naming-second','naming-second','automatic');const mainAfter=await read('path:'+testRepo),peerAfter=await read('id:'+peer.id);record('summary',{pin,kept,automatic,follows,stableHead,headUnchanged:gitAt(target.path,'rev-parse','HEAD')===stableHead,mainBefore:{id:mainBefore.id,branch:mainBefore.branch,displayName:mainBefore.displayName,head:mainBefore.head},mainAfter:{id:mainAfter?.id,branch:mainAfter?.branch,displayName:mainAfter?.displayName,head:mainAfter?.head},peerBefore:{id:peerBefore.id,branch:peerBefore.branch,displayName:peerBefore.displayName,head:peerBefore.head},peerAfter:{id:peerAfter?.id,branch:peerAfter?.branch,displayName:peerAfter?.displayName,head:peerAfter?.head},actualMain:gitAt(testRepo,'branch','--show-current'),actualPeer:gitAt(peer.path,'branch','--show-current')})
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
