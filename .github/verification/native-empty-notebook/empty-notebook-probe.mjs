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
const env={...safeEnvironment, PATH:join(root,'py','bin')+':'+safeEnvironment.PATH, HOME:join(root,'home'),XDG_CONFIG_HOME:join(root,'home','.config'),XDG_CACHE_HOME:join(root,'home','.cache'),XDG_DATA_HOME:join(root,'home','.local','share'),ORCA_USER_DATA_PATH:join(root,'profile'),ORCA_DEV_USER_DATA_PATH:join(root,'profile'),ORCA_BACKGROUND_LAUNCH:'1'}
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
const python=join(root,'py','bin','python')
const made=execFileSync(python,['-c',`import sys, nbformat
from pathlib import Path
root=Path(sys.argv[1])
empty=nbformat.v4.new_notebook()
control=nbformat.v4.new_notebook(cells=[nbformat.v4.new_code_cell('print("ORCA_NATIVE_NOTEBOOK_CONTROL_318")')])
for name,nb in [('empty.ipynb',empty),('control.ipynb',control)]:
    nbformat.validate(nb)
    nbformat.write(nb,root/name)
print("valid nbformat default cells:",len(empty.cells))
`,testRepo],{env,encoding:'utf8'})
record('actual-nbformat-generator',made)
git('add','-A');git('commit','-qm','seed test repository')
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 // Startup screenshots are diagnostic only; the actual notebook control and zero-state screenshots are required.
 let png=await page.screenshot({path:join(out,name+'.png'),timeout:18000}).catch(e=>{record('screenshot-error',{name,error:String(e)});return null})
 if(!png){
   // Electron sometimes cannot return a Chromium screenshot under Xvfb even
   // while the live renderer and normal controls work. Capture the actual
   // native display instead; never create a synthetic image.
   try{
     await page.bringToFront()
     execFileSync('scrot',['--overwrite',join(out,name+'.png')],{env,timeout:10000})
     png=readFileSync(join(out,name+'.png'))
     record('native-display-screenshot',{name,bytes:png.length})
   }catch(e){record('native-display-screenshot-error',{name,error:String(e)})}
 }
 if(!/^0[123]-/.test(name)&&(!png||png.length<5000||png.readUInt32BE(16)<800||png.readUInt32BE(20)<600))throw new Error('Notebook evidence screenshot missing/undersized: '+name)
 record(name,{url:page.url(),text:text.slice(0,2500),controls:controls.slice(0,25)})
}
async function cli(args,cwd=testRepo,quiet=false){
 try{const {stdout,stderr}=await run(process.execPath,[process.env.PROBE_CLI,...args],{cwd,env,timeout:20000,maxBuffer:1000000});const value=JSON.parse(stdout);if(!quiet)record('cli '+args.join(' '),value);return value}
 catch(e){if(!quiet)record('cli failure '+args.join(' '),{message:String(e.message).slice(0,500),stdout:String(e.stdout??'').slice(0,1200),stderr:String(e.stderr??'').slice(0,1200)});return null}
}
function findMatching(o,predicate){if(!o||typeof o!=='object')return null;if(predicate(o))return o;for(const v of Object.values(o)){const x=findMatching(v,predicate);if(x)return x}return null}
async function waitFor(fn,ms=30000){const end=Date.now()+ms;while(Date.now()<end){const x=await fn().catch(()=>null);if(x)return x;await delay(750)}return null}
async function main(){
 const fd=openSync(join(out,'app.log'),'w')
 app=spawn(process.env.PROBE_APP,[process.env.PROBE_APP_ROOT,'--remote-debugging-port=9222','--remote-debugging-address=127.0.0.1',`--user-data-dir=${env.ORCA_USER_DATA_PATH}`,'--ozone-platform=x11'],{env,cwd:process.env.PROBE_APP_ROOT,stdio:['ignore',fd,fd]})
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
 if(!status)throw new Error('Actual packaged desktop CLI did not connect')
 record('runtime-status',status)
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry)throw new Error('No exact seeded repo returned by actual CLI')
 await snapshot('03-project-added')
 const created=await cli(['worktree','create','--repo','id:'+entry.id,'--name','native-desktop-probe','--branch','native-desktop-probe','--base-branch','main','--setup','skip','--no-parent','--json'])
 const gitList=git('worktree','list','--porcelain');record('git-worktree-list',gitList)
 const paths=gitList.split('\n').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9))
 const child=paths.find(p=>resolve(p)!==testRepo)
 if(!created?.ok||!child||!existsSync(join(child,'control.ipynb'))||!existsSync(join(child,'empty.ipynb')))throw new Error('Expected real second Git worktree missing')
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])

 const activated=await cli(['worktree','activate','--worktree','path:'+child,'--json'])
 if(!activated?.ok)throw new Error('Normal workspace activation failed')

 const activeNotebook=page.locator('[data-ipynb-viewport]:visible')
 async function openNotebook(name,count){
   const opened=await cli(['file','open',name,'--worktree','path:'+child,'--focus','--json'],child)
   if(!opened?.ok)throw new Error('Actual notebook file open failed: '+name)
   const ready=await waitFor(async()=>await activeNotebook.count()===1 &&
     (await activeNotebook.locator('[data-ipynb-header]').innerText()).includes(name) &&
     await activeNotebook.locator('[data-ipynb-cells]>section').count()===count,30000)
   if(!ready)throw new Error('Actual notebook did not render expected cell count: '+name)
 }
 const cells=()=>activeNotebook.locator('[data-ipynb-cells]>section')
 function read(name){return JSON.parse(readFileSync(join(child,name),'utf8'))}
 function validate(name){
   return execFileSync(python,['-c','import sys,nbformat; n=nbformat.read(sys.argv[1],as_version=4); nbformat.validate(n); print(len(n.cells))',join(child,name)],{env,encoding:'utf8'}).trim()
 }
 async function save(name,predicate){
   await activeNotebook.getByRole('button',{name:'Save notebook',exact:true}).click()
   if(!await waitFor(async()=>predicate(read(name)),12000))throw new Error('Actual Save notebook did not persist expected data: '+name)
   record('validated-saved-notebook-'+name,{count:validate(name),cells:read(name).cells.map(c=>({id:c.id,type:c.cell_type,source:c.source,execution_count:c.execution_count,outputs:c.outputs}))})
 }
 async function runFirst(name,marker){
   const first=cells().first()
   // The dependency installed in our disposable venv is first on PATH, not a user interpreter.
   const picker=activeNotebook.getByRole('button',{name:'Select Kernel',exact:true})
   if(await picker.isVisible().catch(()=>false)){
     await picker.click()
     const envItem=page.getByRole('menuitemradio').filter({has:page.getByText(join(root,'py','bin','python'),{exact:true})})
     if(!await waitFor(async()=>await envItem.count()===1&&await envItem.isVisible(),20000))throw new Error('Synthetic local Python environment unavailable in actual picker')
     await envItem.click()
   }
   await first.hover()
   await first.getByRole('button',{name:'Run cell',exact:true}).click()
   const trust=page.getByRole('dialog',{name:'Run Notebook Code?'})
   if(await waitFor(async()=>await trust.isVisible().catch(()=>false),5000)){
     await trust.getByRole('button',{name:'Run cell',exact:true}).click()
   }
   if(!await waitFor(async()=>await first.getByText(marker,{exact:true}).isVisible().catch(()=>false),45000))throw new Error('Real local Jupyter kernel marker output missing')
   await save(name,n=>typeof n.cells[0]?.execution_count==='number'&&n.cells[0].outputs.some(o=>o.output_type==='stream'&&Array.isArray(o.text)&&o.text.join('').includes(marker)||o.output_type==='stream'&&typeof o.text==='string'&&o.text.includes(marker)))
 }
 await openNotebook('control.ipynb',1)
 await runFirst('control.ipynb','ORCA_NATIVE_NOTEBOOK_CONTROL_318')
 await snapshot('04-control-real-kernel-output')
 // Prove normal insertion works through the actual cell menu, not via internal store calls.
 await cells().first().hover()
 await cells().first().getByRole('button',{name:'More cell actions',exact:true}).click()
 const insert=page.getByRole('menuitem',{name:'Insert code cell below',exact:true})
 if(!await insert.isVisible())throw new Error('Normal cell insertion menu missing')
 await insert.click()
 if(!await waitFor(async()=>await cells().count()===2,10000))throw new Error('Normal cell menu failed to insert')
 await save('control.ipynb',n=>n.cells.length===2&&n.cells[1].cell_type==='code')
 await snapshot('05-control-inserted-cell')
 // Deleting the second and then the sole remaining cell leaves the normal stand-in (existing safeguard).
 await cells().last().hover()
 await cells().last().getByRole('button',{name:'Delete cell',exact:true}).click()
 if(!await waitFor(async()=>await cells().count()===1,10000))throw new Error('Normal delete second cell failed')
 await cells().first().hover()
 await cells().first().getByRole('button',{name:'Delete cell',exact:true}).click()
 await save('control.ipynb',n=>n.cells.length===1&&n.cells[0].cell_type==='code'&&Array.isArray(n.cells[0].source)&&n.cells[0].source.length===0)
 record('normal-delete-final-cell-stand-in',{ok:true})
 await openNotebook('empty.ipynb',0)
 if(validate('empty.ipynb')!=='0')throw new Error('Generated empty notebook unexpectedly changed')
 if(!await activeNotebook.getByText('Empty notebook',{exact:true}).isVisible())throw new Error('Empty notebook screen not actually rendered')
 const add=activeNotebook.getByRole('button',{name:'Add code cell',exact:true})
 const buttons=await activeNotebook.locator('button:visible').evaluateAll(els=>els.map(e=>({aria:e.getAttribute('aria-label'),text:e.innerText})))
 record('actual-empty-notebook-controls',{buttons,cellMenus:await activeNotebook.getByRole('button',{name:'More cell actions',exact:true}).count(),validCellCount:validate('empty.ipynb'),addVisible:await add.isVisible().catch(()=>false)})
 await snapshot('06-valid-empty-notebook')
 if(process.env.PROBE_EXPECT_EMPTY_ADD==='1'){
   if(!await add.isVisible())throw new Error('Fixed Add code cell button is missing')
   await add.click()
   if(!await waitFor(async()=>await cells().count()===1&&await page.evaluate(()=>!!document.activeElement?.closest('[data-ipynb-cells] .monaco-editor')),10000))throw new Error('Inserted cell did not focus actual editor')
   await page.keyboard.insertText('print("ORCA_NATIVE_FIRST_CELL_318")')
   await save('empty.ipynb',n=>n.cells.length===1&&n.cells[0].source.join('').includes('ORCA_NATIVE_FIRST_CELL_318'))
   await runFirst('empty.ipynb','ORCA_NATIVE_FIRST_CELL_318')
   await snapshot('07-fixed-first-cell-kernel')
   const persisted=readFileSync(join(child,'empty.ipynb'),'utf8')
   await page.keyboard.press('Control+w')
   if(!await waitFor(async()=>!(await activeNotebook.locator('[data-ipynb-header]').innerText({timeout:1000}).catch(()=>'' )).includes('empty.ipynb'),12000))throw new Error('Normal Close Tab did not close exact saved notebook')
   await openNotebook('empty.ipynb',1)
   if(!await waitFor(async()=>await cells().first().getByText('ORCA_NATIVE_FIRST_CELL_318',{exact:true}).isVisible().catch(()=>false),10000))throw new Error('Saved real output missing after actual reopen')
   if(readFileSync(join(child,'empty.ipynb'),'utf8')!==persisted||validate('empty.ipynb')!=='1')throw new Error('Reopen changed persisted valid notebook')
   await snapshot('08-fixed-reopened-notebook')
   record('fixed-empty-notebook-first-cell',{ok:true,reopened:true,validCellCount:validate('empty.ipynb'),normalControlsPassed:true})
 }else{
   if(await add.isVisible().catch(()=>false)||await activeNotebook.getByRole('button',{name:'More cell actions',exact:true}).count()!==0)throw new Error('Baseline unexpected insertion affordance; defect not reproduced')
   record('native-empty-notebook-blocked',{ok:true,normalControlInserted:true,normalKernelRan:true,generatedValidZeroCell:true,noCellInsertionControls:true})
 }
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

