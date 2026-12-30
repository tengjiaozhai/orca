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
 const childSelector='path:'+child, baseSelector='path:'+testRepo
 const handleOf=v=>findMatching(v,x=>typeof x.handle==='string'&&x.handle.startsWith('term_'))?.handle??null
 const listHandles=v=>{const out=[];for(const row of v?.result?.terminals??[]){if(typeof row.handle==='string')out.push(row.handle)}return out}
 const readTail=v=>findMatching(v,x=>Array.isArray(x.tail))?.tail??[]
 const getTerminal=async(handle,quiet=false)=>cli(['terminal','show','--terminal',handle,'--json'],child,quiet)
 const getRead=async(handle,quiet=false)=>cli(['terminal','read','--terminal',handle,'--json'],child,quiet)
 const send=async(handle,cmd,cwd=child)=>cli(['terminal','send','--terminal',handle,'--text',cmd,'--enter','--json'],cwd)
 const marker=async(handle,where,file,text)=>{const sent=await send(handle,"printf '%s\\n' '"+text+"' > '"+file+"'",where);return !!sent&&!!(await waitFor(async()=>existsSync(join(where,file))&&readFileSync(join(where,file),'utf8')===text+'\n',12000))}
 const a=handleOf(await cli(['terminal','create','--worktree',childSelector,'--title','Runner A','--focus','--json'],child))
 if(!a){record('terminal-probe-skipped','No actual handle from terminal create');return}
 const aReady=await waitFor(async()=>{const p=await getRead(a,true);return p&&readTail(p).some(l=>l.trim().length>0)?p:null},20000)
 record('first-shell-ready',aReady??false)
 const first=await marker(a,child,'terminal-a.txt','terminal-a-live')
 record('first-terminal-command',{first,content:existsSync(join(child,'terminal-a.txt'))?readFileSync(join(child,'terminal-a.txt'),'utf8'):null})
 if(!first)return
 const split=await cli(['terminal','split','--terminal',a,'--direction','horizontal','--json'],child)
 const b=handleOf(split)
 if(!b||a===b){record('terminal-probe-skipped','No distinct split handle returned');return}
 await waitFor(async()=>{const p=await getRead(b,true);return p&&readTail(p).some(l=>l.trim().length>0)?p:null},20000)
 const second=await marker(b,child,'terminal-b.txt','terminal-b-live')
 const listSplit=await cli(['terminal','list','--worktree',childSelector,'--include-visual-layouts','--json'],child)
 record('split-shells',{a,b,second,list:listSplit})
 await snapshot('04-terminal-split')
 if(!second)return
 await cli(['terminal','rename','--terminal',a,'--title','Renamed runner','--json'],child)
 await cli(['terminal','set-pane-title','--terminal',b,'--title','Split shell','--json'],child)
 await cli(['terminal','switch','--terminal',b,'--json'],child)
 const renamedA=await getTerminal(a),renamedB=await getTerminal(b)
 record('rename-pane-and-tab',{renamedA,renamedB})
 await snapshot('05-terminal-names-and-focus')
 const c=handleOf(await cli(['terminal','create','--worktree',childSelector,'--title','Separate tab','--focus','--json'],child))
 if(!c||c===a||c===b){record('terminal-probe-skipped','No distinct third terminal handle');return}
 await waitFor(async()=>{const p=await getRead(c,true);return p&&readTail(p).some(l=>l.trim().length>0)?p:null},20000)
 const third=await marker(c,child,'terminal-c.txt','terminal-c-live')
 if(!third)return
 const closed=await cli(['terminal','close','--terminal',b,'--json'],child)
 const afterClose=await cli(['terminal','list','--worktree',childSelector,'--include-visual-layouts','--json'],child)
 const aAfterClose=await marker(a,child,'a-after-close.txt','a-survived-split-close')
 const cAfterClose=await marker(c,child,'c-after-close.txt','c-survived-split-close')
 record('close-one-split',{closed,afterClose,handles:listHandles(afterClose),aAfterClose,cAfterClose})
 await snapshot('06-one-split-closed')
 if(!closed||!aAfterClose||!cAfterClose){record('possible-terminal-close-isolation-defect','Inspect native terminal results and current source before concluding.');return}
 // A separate, normal shell in the base workspace is a control for closing all child terminals.
 const d=handleOf(await cli(['terminal','create','--worktree',baseSelector,'--title','Base control','--json'],testRepo))
 if(!d){record('terminal-control-skipped','No base terminal handle');return}
 await waitFor(async()=>{const p=await getRead(d,true);return p&&readTail(p).some(l=>l.trim().length>0)?p:null},20000)
 const baseLive=await marker(d,testRepo,'base-before-close.txt','base-control-live')
 if(!baseLive)return
 const all=await cli(['terminal','close','--worktree',childSelector,'--all','--json'],child)
 const childFinal=await cli(['terminal','list','--worktree',childSelector,'--json'],child)
 const baseFinal=await cli(['terminal','list','--worktree',baseSelector,'--json'],testRepo)
 const baseAfter=await marker(d,testRepo,'base-after-close.txt','base-survived-other-worktree-close')
 record('close-child-worktree-only',{all,childFinal,baseFinal,baseAfter})
 await snapshot('07-child-worktree-closed')
 if(!baseAfter)record('possible-worktree-close-isolation-defect','Inspect actual native results and current source before concluding.')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
