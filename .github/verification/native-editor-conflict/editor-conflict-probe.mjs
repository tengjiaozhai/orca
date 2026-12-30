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


 const file=join(child,'probe.txt')
 const disk=()=>readFileSync(file,'utf8')
 const initial=disk()
 const explorer=page.getByRole('button',{name:/Explorer/i}).first()
 const row=page.locator('[data-file-explorer-row]').filter({has:page.getByText('probe.txt',{exact:true})}).first()
 if(!await row.isVisible().catch(()=>false)){
   if(!await explorer.isVisible().catch(()=>false))throw new Error('No visible Explorer activity')
   await explorer.click()
 }
 if(!await waitFor(async()=>await row.isVisible(),25000))throw new Error('No visible probe text row')
 await row.dblclick()
 const lines=()=>page.locator('.monaco-editor:visible .view-lines .view-line')
 const normalized=async()=>((await lines().allTextContents()).join('\n')).replace(/\u00a0/g,' ')
 if(!await waitFor(async()=>(await normalized()).includes('second line'),20000))throw new Error('Actual text editor not opened')
 const focusLine=async(text)=>{
   const line=lines().filter({hasText:text}).first()
   await line.click()
   if(!await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor')))throw new Error('Real editor did not receive focus')
   await page.keyboard.press('End')
 }
 const typeAt=async(line,marker)=>{
   await focusLine(line)
   await page.keyboard.type(marker,{delay:85})
   return !!await waitFor(async()=>(await normalized()).includes(line+marker),12000)
 }
 const normalTyped=await typeAt('first line',' NORMAL_SAVE')
 const normal='first line NORMAL_SAVE\nsecond line\nthird line\n'
 if(!normalTyped||disk()!==initial){
   record('normal-save-harness-failure',{buffer:await normalized(),disk:disk()});return
 }
 await page.keyboard.press('Control+s')
 const normalOK=!!await waitFor(async()=>disk()===normal,12000)
 record('normal-save-control',{ok:normalOK,disk:disk(),buffer:await normalized(),base:readFileSync(join(testRepo,'probe.txt'),'utf8')})
 await snapshot('04-normal-save')
 if(!normalOK)return
 // A genuine unsaved edit via user's visible editor; no programmatic buffer or timing manipulation.
 const dirtyTyped=await typeAt('second line',' LOCAL_DRAFT')
 const dirty='first line NORMAL_SAVE\nsecond line LOCAL_DRAFT\nthird line\n'
 if(!dirtyTyped||disk()!==normal){
   record('local-draft-harness-failure',{buffer:await normalized(),disk:disk()});return
 }
 record('local-unsaved-draft',{ok:true,buffer:await normalized(),disk:disk()})
 await snapshot('05-local-draft')
 // Ordinary external editor operation AFTER confirmed dirty buffer, BEFORE explicit save.
 // Keep both original and external change fixture backups outside the workspace.
 const external='first line NORMAL_SAVE\nsecond line\nthird line EXTERNAL_EDIT\n'
 writeFileSync(join(root,'external-original-backup.txt'),normal)
 execFileSync('python3',['-c','from pathlib import Path; import sys; p=Path(sys.argv[1]); p.write_text(p.read_text().replace("third line\\n","third line EXTERNAL_EDIT\\n"))',file],{env})
 writeFileSync(join(root,'external-edited-backup.txt'),disk())
 if(disk()!==external)throw new Error('External editor write control failed')
 const banner=page.getByRole('alert').filter({hasText:/changed on disk/i})
 const observedBefore=!!await waitFor(async()=>await banner.isVisible(),15000)
 record('external-edit-before-save',{banner:observedBefore,buffer:await normalized(),disk:disk()})
 await snapshot('06-external-write')
 if(!(await normalized()).includes('second line LOCAL_DRAFT')){
   record('candidate-draft-lost-before-save',{buffer:await normalized(),disk:disk(),banner:observedBefore});return
 }
 // Actual standard Save, not explicit Overwrite or Keep My Edits.
 await lines().filter({hasText:'second line LOCAL_DRAFT'}).first().click()
 if(!await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor')))throw new Error('Real editor did not receive focus before save')
 await page.keyboard.press('Control+s')
 const alertAfter=!!await waitFor(async()=>await banner.isVisible(),12000)
 const dialog=page.getByRole('dialog').filter({hasText:/changed|overwrite|conflict/i})
 const hasDialog=await dialog.isVisible().catch(()=>false)
 const afterDisk=disk(), afterBuffer=await normalized()
 const safe=afterDisk===external&&afterBuffer.includes('second line LOCAL_DRAFT')
 record('external-conflict-standard-save',{safe,externalPreserved:afterDisk===external,draftPreserved:afterBuffer.includes('second line LOCAL_DRAFT'),alertAfter,hasDialog,buffer:afterBuffer,disk:afterDisk})
 await snapshot('07-standard-save-conflict')
 if(!safe||(!alertAfter&&!hasDialog)){
   record('candidate-save-conflict',{safe,alertAfter,hasDialog,dirty,external,afterDisk,afterBuffer});return
 }
 if(hasDialog){
   const cancel=dialog.getByRole('button',{name:'Cancel',exact:true})
   if(await cancel.isVisible().catch(()=>false))await cancel.click()
 }
 const compare=page.getByRole('button',{name:'Compare',exact:true})
 if(await compare.isVisible().catch(()=>false)){
   await compare.click()
   const modal=page.getByRole('dialog',{name:/File changed on disk/i})
   if(await waitFor(async()=>await modal.isVisible(),12000)){
     const readComparison=async()=>((await modal.locator('.view-line').allTextContents()).join('\n')).replace(/\u00a0/g,' ')
     const both=!!await waitFor(async()=>{const x=await readComparison();return x.includes('EXTERNAL_EDIT')&&x.includes('LOCAL_DRAFT')},12000)
     record('real-conflict-compare',{both,comparison:await readComparison(),disk:disk()})
     await snapshot('08-compare')
     // Safe cancellation, never choose reload, keep or overwrite.
     await page.keyboard.press('Escape')
     const closed=!!await waitFor(async()=>!await modal.isVisible(),7000)
     record('compare-cancel-control',{closed,diskPreserved:disk()===external,draftPreserved:(await normalized()).includes('second line LOCAL_DRAFT')})
   }
 }
 record('final-safe-conflict',{disk:disk(),buffer:await normalized(),base:readFileSync(join(testRepo,'probe.txt'),'utf8')})
 await snapshot('09-safe-cancel')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

