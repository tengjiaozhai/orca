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
 const opened=await cli(['file','open','probe.txt','--worktree','path:'+child,'--line','2','--column','1','--focus','--json'],child)
 const visibleEditor=async()=>await waitFor(async()=>{const e=page.locator('.monaco-editor:visible').first();return await e.isVisible()?e:null},25000)
 const editorText=async()=>await page.locator('.monaco-editor:visible .view-lines').first().innerText({timeout:5000}).catch(()=>null)
 let editor=await visibleEditor()
 await snapshot('04-focused-positioned-file')
 if(!opened||!editor){record('focus-position-probe',{editorVisible:!!editor,cliOpened:opened?.ok??false,note:'No editor shown after documented --focus; no typing attempted; check host/app flags before claiming.'});return}
 const focus=await page.evaluate(()=>({tag:document.activeElement?.tagName,className:String(document.activeElement?.className??''),inMonaco:!!document.activeElement?.closest('.monaco-editor')}))
 record('focus-position-initial',{focus,buffer:await editorText()})
 if(!focus.inMonaco){record('focus-position-probe','Monaco is visible but input did not receive focus; cannot safely type.');return}
 const marker='POSITIONMARKER'
 await page.keyboard.type(marker,{delay:60})
 const markerVisible=await waitFor(async()=>((await editorText())??'').includes(marker),9000)
 record('focus-position-typed',{markerVisible:!!markerVisible,buffer:await editorText()})
 if(!markerVisible){record('focus-position-probe','Actual editor did not visibly contain the full marker; no save claim.');return}
 await page.keyboard.press('Control+s')
 const saved=await waitFor(async()=>readFileSync(join(child,'probe.txt'),'utf8').includes(marker),12000)
 const childText=readFileSync(join(child,'probe.txt'),'utf8'),baseText=readFileSync(join(testRepo,'probe.txt'),'utf8')
 record('documented-position-save',{saved:!!saved,childText,baseText,expectedPosition:childText==='first line\nPOSITIONMARKERsecond line\nthird line\n',isolated:baseText==='first line\nsecond line\nthird line\n'})
 await snapshot('05-focused-position-save')
 if(!saved)return
 const nested=join(child,'src')
 const rel=await cli(['file','open','./index.js','--worktree','path:'+child,'--line','1','--column','1','--focus','--json'],nested)
 await waitFor(async()=>((await editorText())??'').includes('export const answer'),9000)
 record('nested-relative-file-open',{cliOpened:rel?.ok??false,reportedPath:rel?.result?.relativePath,editorText:await editorText(),actualContent:readFileSync(join(nested,'index.js'),'utf8')})
 await snapshot('06-relative-file-focus')
 // This uses documented --focus rather than assuming the editor tab is selected.
 const verifyFocus=async()=>await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor'))
 const typeActual=async(m)=>{if(!await visibleEditor()||!await verifyFocus())return false;await page.keyboard.type(m,{delay:60});return !!(await waitFor(async()=>((await editorText())??'').includes(m),9000))}
 const childFile=join(child,'probe.txt'),baseFile=join(testRepo,'probe.txt')
 const select=async(cwd,file='probe.txt',line)=>{await cli(['file','open',file,'--worktree','path:'+cwd,...(line?['--line',String(line),'--column','1']:[]),'--focus','--json'],cwd);return await visibleEditor()}
 await select(child,'probe.txt',3)
 const switchMarker='UNSAVED_SWITCH_' 
 const switchTyped=await typeActual(switchMarker)
 const childBefore=readFileSync(childFile,'utf8')
 record('switch-before',{typed:switchTyped,buffer:await editorText(),childDisk:childBefore})
 if(!switchTyped||childBefore.includes(switchMarker)){record('draft-switch-not-run','No demonstrably unsaved marker.');return}
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'])
 await select(testRepo)
 const baseView=await editorText()
 record('base-same-name-file',{buffer:baseView,isolated:!baseView?.includes(switchMarker),disk:readFileSync(baseFile,'utf8')})
 await snapshot('07-base-same-name')
 await cli(['worktree','activate','--worktree','path:'+child,'--json'])
 await select(child)
 const returned=await editorText()
 record('switch-return',{buffer:returned,markerRetained:returned?.includes(switchMarker)??false,childDisk:readFileSync(childFile,'utf8'),baseDisk:readFileSync(baseFile,'utf8')})
 await snapshot('08-return-unsaved')
 if(!returned?.includes(switchMarker)){record('candidate-draft-switch-loss','Real before/after candidate; verify actual current main and duplicate, not assumed bug.');return}
 if(!await verifyFocus()){record('draft-switch-save-skipped','Editor focus not confirmed.');return}
 await page.keyboard.press('Control+s')
 const afterSwitch=await waitFor(async()=>readFileSync(childFile,'utf8').includes(switchMarker),12000)
 record('switch-saved',{saved:!!afterSwitch,child:readFileSync(childFile,'utf8'),base:readFileSync(baseFile,'utf8')})
 if(!afterSwitch)return
 await select(child,'probe.txt',3)
 const renameMarker='UNSAVED_RENAME_'
 const renameTyped=await typeActual(renameMarker)
 record('rename-before',{typed:renameTyped,buffer:await editorText(),disk:readFileSync(childFile,'utf8')})
 if(!renameTyped||readFileSync(childFile,'utf8').includes(renameMarker)){record('rename-not-run','No demonstrably unsaved rename marker.');return}
 let row=page.locator('[data-file-explorer-row]').filter({has:page.getByText('probe.txt',{exact:true})}).first()
 if(!await row.isVisible().catch(()=>false)){record('rename-not-run','No visible file row.');return}
 await row.click({button:'right',timeout:5000})
 await snapshot('09-file-rename-menu')
 const menu=page.getByRole('menuitem',{name:/^Rename\b/i}).first()
 if(!await menu.isVisible().catch(()=>false)){record('rename-not-run','No actual Rename menu item (first snapshot retained).');await page.keyboard.press('Escape');return}
 await menu.click({timeout:5000})
 const renameInput=page.locator('input:focus').first()
 const val=await renameInput.inputValue({timeout:3000}).catch(()=>null)
 record('rename-input',{value:val})
 if(val!=='probe.txt'&&val!=='probe'){record('rename-not-run','Unexpected input; not editing.');return}
 await renameInput.fill('renamed-probe.txt');await renameInput.press('Enter')
 const renamedPath=join(child,'renamed-probe.txt')
 await waitFor(async()=>existsSync(renamedPath),9000)
 await snapshot('10-after-rename')
 if(!existsSync(renamedPath)){record('rename-result','Rename blocked/awaiting user decision, no force or discard; inspect actual UI.');return}
 await select(child,'renamed-probe.txt')
 const movedBuffer=await editorText()
 record('rename-return',{buffer:movedBuffer,markerRetained:movedBuffer?.includes(renameMarker)??false,oldExists:existsSync(childFile),newDisk:readFileSync(renamedPath,'utf8')})
 await snapshot('11-renamed-editor-focus')
 if(!movedBuffer?.includes(renameMarker)){record('candidate-draft-rename-loss','Real before/after candidate; needs exact current main and duplicate scope.');return}
 if(!await verifyFocus()){record('rename-save-skipped','No editor focus.');return}
 await page.keyboard.press('Control+s')
 const moveSaved=await waitFor(async()=>readFileSync(renamedPath,'utf8').includes(renameMarker),12000)
 record('rename-save',{saved:!!moveSaved,newDisk:readFileSync(renamedPath,'utf8'),oldExists:existsSync(childFile),baseDisk:readFileSync(baseFile,'utf8')})
 await snapshot('12-rename-saved')

 await cli(['worktree','show','--worktree','path:'+child,'--json'],child)
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
