import { createRequire } from 'node:module'
import { spawn, execFileSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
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
let app,browser,page,server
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
 // Two ordinary local development pages, no outbound traffic or private browser data.
 const actions=[]
 server=createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');const bucket=u.pathname.startsWith('/b')?'B':'A';
  if(req.method==='POST'){let body='';req.on('data',v=>body+=v);req.on('end',()=>{actions.push({path:u.pathname,body});res.writeHead(303,{Location:u.pathname+'?saved=1'});res.end()});return}
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<!doctype html><title>Local project '+bucket+'</title><main><h1>Task '+bucket+'</h1><p>'+u.pathname+'</p><form method="post"><label>Note <input name="note" id="note"></label><button type="submit">Save note</button></form><a href="/'+bucket.toLowerCase()+'/details">Details</a><a href="/'+bucket.toLowerCase()+'#section">Section</a><button id="change" onclick="document.getElementById(\'message\').textContent=\'Message changed\'">Update message</button><p id="message">Original message</p></main>')
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
 const origin='http://127.0.0.1:'+server.address().port;const A=origin+'/a',B=origin+'/b';
 await cli(['worktree','activate','--worktree','path:'+child,'--json'])
 const createdA=await cli(['browser','tab','create','--url',A,'--worktree','path:'+child,'--focus','--json'],child);
 const pageA=createdA?.result?.browserPageId??createdA?.result?.tab?.browserPageId;
 if(!pageA){record('browser-not-ready','Actual CLI tab create did not return a page ID');return}
 const snap=(id,more=[])=>cli(['browser','snapshot','--page',id,...more,'--json'],child);
 const sa=await snap(pageA); record('browser-a-load',{pageA,result:sa?.result});
 const createdB=await cli(['browser','tab','create','--url',B,'--worktree','path:'+testRepo,'--json'],testRepo);
 const pageB=createdB?.result?.browserPageId??createdB?.result?.tab?.browserPageId;
 if(!pageB||pageA===pageB){record('browser-b-not-ready','Separate native browser page not established');return}
 const sb=await snap(pageB);record('browser-b-load',{pageB,result:sb?.result});
 const command=(args,id)=>cli(['browser',...args,'--page',id,'--json'],child);
 const action=(args,id,expected)=>cli(['browser',...args,'--page',id,'--expect-url',expected,'--json'],child);
 await command(['wait','--text','Task A'],pageA);await command(['wait','--text','Task B'],pageB);
 const guardedWrong=await action(['fill','--selector','#note','--value','WRONG_PAGE'],pageB,A)
 const bValue1=await command(['eval','--expression','document.querySelector("#note").value'],pageB)
 const filled=await action(['fill','--selector','#note','--value','alpha note'],pageA,A)
 const aValue=await command(['eval','--expression','document.querySelector("#note").value'],pageA)
 const bValue2=await command(['eval','--expression','document.querySelector("#note").value'],pageB)
 record('cross-workspace-guard',{guardedWrong,filled,aValue,bValue1,bValue2,actions})
 if(!filled?.ok){record('browser-actions-not-ready','No actual successful fill control.');return}
 await action(['click','--selector','button[type=submit]'],pageA,A)
 await waitFor(async()=>actions.length===1,12000)
 record('native-form-posts',{actions})
 const after=await snap(pageA);record('after-submit',{result:after?.result});
 await command(['goto','--url',A],pageA)
 await command(['wait','--text','Task A'],pageA)
 await snap(pageA,['--interactive','--delta'])
 await command(['click','--selector','#change'],pageA)
 const delta=await snap(pageA,['--delta']);const changed=await command(['eval','--expression','document.querySelector("#message").textContent'],pageA)
 record('native-delta-after-dom-change',{delta,changed});
 await command(['click','--selector','a[href="/a/details"]'],pageA)
 await command(['wait','--url','/a/details'],pageA)
 const detail=await snap(pageA)
 await command(['back'],pageA);await command(['wait','--url','/a'],pageA);const back=await snap(pageA)
 await command(['forward'],pageA);await command(['wait','--url','/a/details'],pageA);const forward=await snap(pageA)
 record('native-navigation',{detail:detail?.result,back:back?.result,forward:forward?.result})
 await snapshot('04-browser-two-workspaces')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}if(server)await new Promise(r=>server.close(r))}
