import { createRequire } from 'node:module'
import { spawn, execFileSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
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
writeFileSync(join(testRepo,'delete-top.txt'),'top fixture\n')
mkdirSync(join(testRepo,'nested'),{recursive:true})
writeFileSync(join(testRepo,'nested','delete-one.txt'),'first nested\n')
writeFileSync(join(testRepo,'nested','delete-two.txt'),'second nested\n')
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


 const targets=['delete-top.txt','nested/delete-one.txt','nested/delete-two.txt']
 const names=['delete-top.txt','delete-one.txt','delete-two.txt']
 const fixture=(p)=>join(child,p)
 const read=(p)=>existsSync(fixture(p))?readFileSync(fixture(p),'utf8'):null
 const state=()=>({targets:targets.map(read),folder:existsSync(fixture('nested')),unrelated:read('README.md'),base:targets.map(p=>readFileSync(join(testRepo,p),'utf8'))})
 const initial=state()
 const expected=['top fixture\n','first nested\n','second nested\n']
 if(JSON.stringify(initial.targets)!==JSON.stringify(expected))throw new Error('Wrong disposable input files')
 const explorer=page.getByRole('button',{name:/Explorer/i}).first()
 const row=(name)=>page.locator('[data-file-explorer-row]').filter({has:page.getByText(name,{exact:true})}).first()
 if(!await row('delete-top.txt').isVisible().catch(()=>false)){
   if(!await explorer.isVisible().catch(()=>false))throw new Error('No visible Explorer activity')
   await explorer.click()
 }
 if(!await waitFor(async()=>await row('delete-top.txt').isVisible(),25000))throw new Error('No visible target rows')
 if(!await row('delete-one.txt').isVisible().catch(()=>false))await row('nested').click()
 if(!await waitFor(async()=>await row('delete-one.txt').isVisible()&&await row('delete-two.txt').isVisible(),12000))throw new Error('Nested folder not expanded')
 // Real mouse modifier selection of three ordinary files, not their parent folder.
 await row(names[0]).click()
 await row(names[1]).click({modifiers:['Control']})
 await row(names[2]).click({modifiers:['Control']})
 const verifySelection=async()=>await Promise.all(names.map(name=>row(name).getAttribute('data-selected',{timeout:3000})))
 const selectedRows=await page.locator('[data-file-explorer-row][data-selected="true"]').allTextContents()
 const allSelected=(await verifySelection()).every(x=>x==='true')&&selectedRows.length===3
 record('actual-multi-selection',{ok:allSelected,selectedRows,state:state()})
 await snapshot('04-selected-three-files')
 if(!allSelected)return
 // Delete from actual explorer focus. Local Trash is normally prompt-free.
 await page.keyboard.press('Delete')
 let confirmCount=0
 const deletionObserved=await waitFor(async()=>{
   if(targets.every(p=>!existsSync(fixture(p))))return true
   const d=page.getByRole('dialog').filter({hasText:/delete|trash/i})
   if(await d.isVisible().catch(()=>false)&&confirmCount<4){
     const content=await d.innerText()
     const confirm=d.getByRole('button',{name:/^(Delete|Permanently delete)( items?)?$/i})
     if(await confirm.isVisible().catch(()=>false)&&(/delete.*(file|items|selected)|Trash/i.test(content))){
       record('disposable-delete-confirmation',{content});await confirm.click();confirmCount++
     }
   }
   return false
 },25000)
 const deleted=state()
 const controls=(s)=>s.folder&&s.unrelated===initial.unrelated&&JSON.stringify(s.base)===JSON.stringify(expected)
 record('actual-delete-result',{ok:!!deletionObserved&&controls(deleted),state:deleted,confirmCount})
 await snapshot('05-deleted-three-files')
 if(!deletionObserved||!controls(deleted))return
 // Product Undo stores each ordinary deleted file separately; one Ctrl+Z per successful file.
 // Refocus using the unchanged folder row between presses if the prior row disappeared.
 const count=()=>targets.filter(p=>existsSync(fixture(p))).length
 for(let i=0;i<3;i++){
   const before=count()
   if(before===3)break
   const focused=await page.evaluate(()=>!!document.activeElement?.closest('[data-file-explorer-row],[data-explorer-toolbar]'))
   if(!focused)await row('nested').click()
   await page.keyboard.press('Control+z')
   const restored=!!await waitFor(async()=>count()>before,12000)
   record('undo-'+(i+1),{ok:restored,state:state(),before,after:count()})
   await snapshot('06-undo-'+(i+1))
   if(!restored)break
 }
 const final=state()
 const restoredAll=JSON.stringify(final.targets)===JSON.stringify(expected)&&controls(final)
 record('all-files-restored',{ok:restoredAll,state:final})
 await snapshot('07-restore-result')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

