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

 const file=(name)=>join(child,name)
 const disk=(name)=>existsSync(file(name))?readFileSync(file(name),'utf8'):null
 const original=disk('probe.txt')
 const explorer=page.getByRole('button',{name:/Explorer/i}).first()
 const row=(name)=>page.locator('[data-file-explorer-row]').filter({has:page.getByText(name,{exact:true})}).first()
 if(!await row('probe.txt').isVisible().catch(()=>false)){
   if(!await explorer.isVisible().catch(()=>false)){await snapshot('04-explorer-missing');throw new Error('No visible Explorer activity')}
   await explorer.click()
 }
 if(!await waitFor(async()=>await row('probe.txt').isVisible(),25000)){await snapshot('04-explorer-missing');throw new Error('No visible probe row')}
 await snapshot('04-explorer')
 const lines=()=>page.locator('.monaco-editor:visible .view-lines .view-line')
 const normalized=async()=>((await lines().allTextContents()).join('\n')).replace(/\u00a0/g,' ')
 async function open(name,expected){
   await row(name).dblclick()
   if(!await waitFor(async()=>(await normalized()).includes(expected),20000))throw new Error('Actual editor did not open '+name)
 }
 async function rename(oldName,newName){
   await row(oldName).click({button:'right'})
   await snapshot('rename-menu-'+oldName)
   const item=page.getByRole('menuitem',{name:/^Rename\b/})
   await item.click({timeout:5000})
   const field=page.locator('input:focus').first()
   const val=await field.inputValue({timeout:5000})
   if(val!==oldName&&val!==oldName.replace(/\.txt$/,''))throw new Error('Unexpected inline rename input: '+val)
   await field.fill(newName);await field.press('Enter')
   // A normal safety dialog is not a failure. Never press discard to force rename.
   const outcome=await waitFor(async()=>{
      if(existsSync(file(newName)))return 'renamed'
      const dialogs=page.getByRole('dialog')
      for(const d of await dialogs.all())if(await d.isVisible()){const content=await d.innerText();if(/save|unsaved|rename|discard/i.test(content))return 'prompt'}
      return null
   },18000)
   await snapshot('after-rename-'+oldName)
   return outcome
 }
 // Saved rename control through actual Explorer. Open existing file before moving it.
 await open('probe.txt','second line')
 const plainOutcome=await rename('probe.txt','saved-probe.txt')
 const plainOK=plainOutcome==='renamed'&&disk('saved-probe.txt')===original&&disk('probe.txt')===null
 record('saved-rename-control',{outcome:plainOutcome,ok:plainOK,disk:disk('saved-probe.txt')})
 if(!plainOK)return
 await open('saved-probe.txt','second line')
 const line=lines().filter({hasText:'second line'}).first()
 await line.click()
 const focus=await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor'))
 if(!focus)throw new Error('Real editor did not receive focus')
 // Use visible actual line click plus native End; no CLI positioning or direct buffer mutation.
 await page.keyboard.press('End')
 const marker=' DRAFT_RENAME_MARKER'
 await page.keyboard.type(marker,{delay:90})
 const expected='second line'+marker
 if(!await waitFor(async()=>(await normalized()).includes(expected),12000)){
   record('marker-harness-failure',{buffer:await normalized(),expected})
   await snapshot('05-marker-not-typed');return
 }
 const diskBefore=disk('saved-probe.txt')
 record('draft-before',{buffer:await normalized(),disk:diskBefore,markerUnsaved:diskBefore===original})
 await snapshot('05-unsaved-marker')
 if(diskBefore!==original){record('draft-not-unsaved','Autogenerated save or changed disk; no dirty rename attempt');return}
 const dirtyOutcome=await rename('saved-probe.txt','dirty-probe.txt')
 if(dirtyOutcome==='prompt'){
   record('dirty-rename-safe-prompt',{diskOld:disk('saved-probe.txt'),diskNew:disk('dirty-probe.txt'),buffer:await normalized(),dialog:await page.getByRole('dialog').allTextContents()})
   const cancel=page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true})
   if(await cancel.isVisible().catch(()=>false))await cancel.click()
   return
 }
 if(dirtyOutcome!=='renamed'){
   record('dirty-rename-inconclusive',{outcome:dirtyOutcome,buffer:await normalized(),old:disk('saved-probe.txt'),new:disk('dirty-probe.txt')});return
 }
 // Inspect immediately, then reopen through Explorer to confirm visible/tab identity.
 record('dirty-rename-immediate',{buffer:await normalized(),old:disk('saved-probe.txt'),new:disk('dirty-probe.txt')})
 if(!await waitFor(async()=>await row('dirty-probe.txt').isVisible(),12000))throw new Error('Renamed row did not appear')
 await open('dirty-probe.txt','second line')
 const reopened=await normalized()
 const retained=reopened.includes(expected)
 record('dirty-rename-reopened',{retained,buffer:reopened,old:disk('saved-probe.txt'),new:disk('dirty-probe.txt')})
 await snapshot('06-dirty-rename-reopened')
 if(!retained){
   record('candidate-dirty-rename-loss',{old:disk('saved-probe.txt'),new:disk('dirty-probe.txt'),reopened})
   return
 }
 await lines().filter({hasText:'second line'}).first().click()
 await page.keyboard.press('Control+s')
 await waitFor(async()=>disk('dirty-probe.txt')?.includes(expected),12000)
 const final=disk('dirty-probe.txt')
 record('dirty-rename-save',{ok:final===original.replace('second line',expected)&&disk('saved-probe.txt')===null,final,old:disk('saved-probe.txt'),baseOriginal:readFileSync(join(testRepo,'probe.txt'),'utf8')})
 await snapshot('07-dirty-rename-saved')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
