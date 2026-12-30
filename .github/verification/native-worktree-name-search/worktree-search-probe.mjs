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
 const make=async(name,branch)=>(await cli(['worktree','create','--repo','id:'+entry.id,'--name',name,'--branch',branch,'--base-branch','main','--setup','skip','--no-parent','--json']))?.result?.worktree
 const routing=await make('Routing fixture','jump-routing');const launch=await make('Launch fixture','jump-launch');assert.ok(routing?.id&&launch?.id&&routing.path!==launch.path)
 const gitAt=(p,...args)=>execFileSync('git',args,{cwd:p,env,encoding:'utf8'}).trim()
 for(const [w,name,msg] of [[routing,'Routing Review','ROUTING_CONTROL'],[launch,'🚀 Launch Review','LAUNCH_CONTROL']]){writeFileSync(join(w.path,'probe.txt'),msg+'\n');gitAt(w.path,'add','probe.txt');gitAt(w.path,'commit','-qm','Independent search fixture');const set=await cli(['worktree','set','--worktree','id:'+w.id,'--display-name',name,'--json']);if(!set?.ok){record('harness-blocked','Actual workspace display name setup failed');return}}
 const strip=w=>page.locator('[data-tab-group-strip-id][data-worktree-id='+JSON.stringify(w.id)+']:visible').first()
 const editor=async()=>((await page.locator('.monaco-editor:visible .view-lines,.cm-content:visible').allTextContents()).join('\n')).replaceAll('\u00a0',' ')
 const check=async(w,marker)=>!!await waitFor(async()=>await strip(w).isVisible().catch(()=>false)&&(await editor()).includes(marker),15000)
 const open=async(w)=>cli(['file','open','probe.txt','--worktree','id:'+w.id,'--line','1','--column','1','--focus','--json'])
 await open(routing);const r0=await check(routing,'ROUTING_CONTROL');await open(launch);const l0=await check(launch,'LAUNCH_CONTROL')
 record('fixtures',{r0,l0,routing:{id:routing.id,branch:gitAt(routing.path,'branch','--show-current')},launch:{id:launch.id,branch:gitAt(launch.path,'branch','--show-current')}})
 if(!r0||!l0)return
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'])
 const searchButton=page.locator('button[aria-label="Search worktrees and browser tabs"]:visible,button[aria-label="Search bots, workspaces, and browser tabs"]:visible').first()
 const dialog=page.getByRole('dialog',{name:'Jump to...',exact:true});const search=dialog.getByPlaceholder('Jump to...',{exact:true});const workspaceRow=(label)=>dialog.getByRole('option').filter({has:page.locator('span[class*="text-[14px]"][class*="font-semibold"][class*="text-foreground"]').filter({hasText:new RegExp('^'+label+'
 const rows=()=>page.getByRole('option').evaluateAll(es=>es.filter(e=>!!(e.offsetWidth||e.offsetHeight||e.getClientRects().length)).map(e=>({text:(e.innerText||'').trim(),label:e.getAttribute('aria-label'),id:e.getAttribute('id')})))
 async function showPalette(){if(!await searchButton.isVisible().catch(()=>false)){record('harness-blocked','Actual Search button not visible');return false}await searchButton.click();const visible=!!await waitFor(async()=>await search.isVisible().catch(()=>false),10000);if(!visible){record('harness-blocked','Documented actual palette input not visible');await snapshot('search-unavailable')}return visible}
 async function findAndChoose(query,name,w,marker){if(!await showPalette())return false;await search.fill(query);const option=workspaceRow(name);const unique=!!await waitFor(async()=>await option.count()===1&&await option.first().isVisible().catch(()=>false),15000);record('actual-search-results-'+query,{unique,rows:await rows()});await snapshot('search-'+query.replaceAll(' ','-'));if(!unique)return false;await option.click();const result=await check(w,marker);record('actual-selected-'+query,{result,editor:await editor(),selectedWorktree:w.id});await snapshot('selected-'+query.replaceAll(' ','-'));return result}
 const human=await findAndChoose('Routing Review','Routing Review',routing,'ROUTING_CONTROL');if(!human)return
 const emoji=await findAndChoose('rocket','🚀 Launch Review',launch,'LAUNCH_CONTROL');if(!emoji)return
 if(await showPalette()){await search.fill('');await search.pressSequentially(':rocket',{delay:80});const suggestions=page.locator('[data-workspace-emoji-suggestions="true"]:visible').first();const found=!!await waitFor(async()=>await suggestions.isVisible().catch(()=>false),8000);record('actual-shortcode-picker',{found,text:await suggestions.innerText({timeout:1000}).catch(()=>null),rows:await rows()});await snapshot('search-shortcode');if(found){const pick=suggestions.getByText(':rocket:',{exact:true}).first();if(await pick.isVisible().catch(()=>false)){await pick.click();const option=workspaceRow('🚀 Launch Review');const unique=!!await waitFor(async()=>await option.count()===1&&await option.first().isVisible().catch(()=>false),10000);record('shortcode-results',{unique,rows:await rows()});if(unique){await option.click();record('shortcode-selected',{correct:await check(launch,'LAUNCH_CONTROL'),editor:await editor()})}}}}
 record('summary',{human,emoji,routingDisk:readFileSync(join(routing.path,'probe.txt'),'utf8'),launchDisk:readFileSync(join(launch.path,'probe.txt'),'utf8'),mainDisk:readFileSync(join(testRepo,'probe.txt'),'utf8'),routingStatus:gitAt(routing.path,'status','--porcelain'),launchStatus:gitAt(launch.path,'status','--porcelain'),mainStatus:gitAt(testRepo,'status','--porcelain')})
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
)})})
 const rows=()=>page.getByRole('option').evaluateAll(es=>es.filter(e=>!!(e.offsetWidth||e.offsetHeight||e.getClientRects().length)).map(e=>({text:(e.innerText||'').trim(),label:e.getAttribute('aria-label'),id:e.getAttribute('id')})))
 async function showPalette(){if(!await searchButton.isVisible().catch(()=>false)){record('harness-blocked','Actual Search button not visible');return false}await searchButton.click();const visible=!!await waitFor(async()=>await search.isVisible().catch(()=>false),10000);if(!visible){record('harness-blocked','Documented actual palette input not visible');await snapshot('search-unavailable')}return visible}
 async function findAndChoose(query,name,w,marker){if(!await showPalette())return false;await search.fill(query);const option=page.getByRole('option').filter({hasText:name}).filter({hasNotText:/probe\.txt|Create/i});const unique=!!await waitFor(async()=>await option.count()===1&&await option.first().isVisible().catch(()=>false),15000);record('actual-search-results-'+query,{unique,rows:await rows()});await snapshot('search-'+query.replaceAll(' ','-'));if(!unique)return false;await option.click();const result=await check(w,marker);record('actual-selected-'+query,{result,editor:await editor(),selectedWorktree:w.id});await snapshot('selected-'+query.replaceAll(' ','-'));return result}
 const human=await findAndChoose('Routing Review','Routing Review',routing,'ROUTING_CONTROL');if(!human)return
 const emoji=await findAndChoose('rocket','🚀 Launch Review',launch,'LAUNCH_CONTROL');if(!emoji)return
 if(await showPalette()){await search.fill('');await search.pressSequentially(':rocket',{delay:80});const suggestions=page.locator('[data-workspace-emoji-suggestions="true"]:visible').first();const found=!!await waitFor(async()=>await suggestions.isVisible().catch(()=>false),8000);record('actual-shortcode-picker',{found,text:await suggestions.innerText({timeout:1000}).catch(()=>null),rows:await rows()});await snapshot('search-shortcode');if(found){const pick=suggestions.getByText(':rocket:',{exact:true}).first();if(await pick.isVisible().catch(()=>false)){await pick.click();const option=page.getByRole('option').filter({hasText:'🚀 Launch Review'}).filter({hasNotText:/probe\.txt|Create/i});const unique=!!await waitFor(async()=>await option.count()===1&&await option.first().isVisible().catch(()=>false),10000);record('shortcode-results',{unique,rows:await rows()});if(unique){await option.click();record('shortcode-selected',{correct:await check(launch,'LAUNCH_CONTROL'),editor:await editor()})}}}}
 record('summary',{human,emoji,routingDisk:readFileSync(join(routing.path,'probe.txt'),'utf8'),launchDisk:readFileSync(join(launch.path,'probe.txt'),'utf8'),mainDisk:readFileSync(join(testRepo,'probe.txt'),'utf8'),routingStatus:gitAt(routing.path,'status','--porcelain'),launchStatus:gitAt(launch.path,'status','--porcelain'),mainStatus:gitAt(testRepo,'status','--porcelain')})
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
