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
 await cli(['file','open','probe.txt','--worktree','path:'+child,'--json'],child)
 const dismiss=page.getByRole('button',{name:'Dismiss update',exact:true})
 if(await dismiss.isVisible().catch(()=>false))await dismiss.click()
 const chooseFileTab=async(name)=>{
   const tab=page.locator('[data-tab-id]').filter({hasText:name}).first()
   if(await tab.isVisible().catch(()=>false)){await tab.click({timeout:5000});return true}
   const row=page.locator('[data-file-explorer-row]').filter({has:page.getByText(name,{exact:true})}).first()
   if(await row.isVisible().catch(()=>false)){await row.click({timeout:5000});return true}
   return false
 }
 const visibleEditor=async()=>await waitFor(async()=>{const e=page.locator('.monaco-editor:visible').first();return await e.isVisible()?e:null},18000)
 const editorText=async()=>await page.locator('.monaco-editor:visible .view-lines').first().innerText({timeout:5000}).catch(()=>null)
 const typeMarker=async(marker)=>{const editor=await visibleEditor();if(!editor)return false;const line=editor.locator('.view-line').first();if(await line.isVisible().catch(()=>false))await line.click({timeout:7000});else await editor.click({timeout:7000});const focus=await page.evaluate(()=>({tag:document.activeElement?.tagName,className:String(document.activeElement?.className??''),inMonaco:!!document.activeElement?.closest('.monaco-editor')}));record('editor-focus',focus);if(!focus.inMonaco)return false;await page.keyboard.press('Control+End');await page.keyboard.press('Enter');await page.keyboard.type(marker,{delay:60});return !!(await waitFor(async()=>((await editorText())??'').includes(marker),9000))}
 await chooseFileTab('probe.txt')
 let editor=await visibleEditor()
 await snapshot('04-workspace-file-open')
 if(!editor){record('native-file-save','No visible editor after selecting file tab or explorer; not claiming an edit.');return}
 const editMarker='native-desktop-marker'
 const typed=await typeMarker(editMarker)
 record('native-edit-visible',{typed,text:await editorText()})
 if(!typed){record('native-file-save','Actual editor marker not visible; not attempting later actions.');return}
 await page.keyboard.press('Control+s')
 const saved=await waitFor(async()=>readFileSync(join(child,'probe.txt'),'utf8').includes(editMarker),12000)
 record('native-file-save',{saved:!!saved,childContent:readFileSync(join(child,'probe.txt'),'utf8'),baseContent:readFileSync(join(testRepo,'probe.txt'),'utf8')})
 assert.equal(readFileSync(join(testRepo,'probe.txt'),'utf8'),'baseline line\n','Base worktree changed while editing child')
 await snapshot('05-workspace-after-edit')
 if(!saved)return
 // Ordinary unsaved editor work followed by selecting another worktree and returning.
 const switchMarker='unsaved-switch-marker'
 const typedSwitch=await typeMarker(switchMarker)
 const beforeSwitchDisk=readFileSync(join(child,'probe.txt'),'utf8')
 record('before-switch',{typed:typedSwitch,buffer:await editorText(),diskHasMarker:beforeSwitchDisk.includes(switchMarker)})
 if(!typedSwitch||beforeSwitchDisk.includes(switchMarker)){record('switch-probe-skipped','No demonstrably unsaved marker.');return}
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'],testRepo)
 await snapshot('06-switch-to-base')
 await cli(['worktree','activate','--worktree','path:'+child,'--json'],child)
 await chooseFileTab('probe.txt')
 editor=await visibleEditor()
 const afterSwitch=await editorText()
 record('after-switch',{editorVisible:!!editor,buffer:afterSwitch,markerRetained:afterSwitch?.includes(switchMarker)??false,childDisk:readFileSync(join(child,'probe.txt'),'utf8'),baseDisk:readFileSync(join(testRepo,'probe.txt'),'utf8')})
 await snapshot('07-switch-back')
 if(!editor||!afterSwitch?.includes(switchMarker)){record('possible-unsaved-switch-loss','Needs current-main and duplicate checks; not assumed a bug.');return}
 await editor.click({timeout:7000});await page.keyboard.press('Control+s')
 const switchSaved=await waitFor(async()=>readFileSync(join(child,'probe.txt'),'utf8').includes(switchMarker),12000)
 record('switch-save',{saved:!!switchSaved,childDisk:readFileSync(join(child,'probe.txt'),'utf8'),baseDisk:readFileSync(join(testRepo,'probe.txt'),'utf8')})
 if(!switchSaved)return
 // Normal file-explorer rename while the editor contains an unsaved line.
 const renameMarker='unsaved-rename-marker'
 const renameTyped=await typeMarker(renameMarker)
 if(!renameTyped||readFileSync(join(child,'probe.txt'),'utf8').includes(renameMarker)){record('rename-probe-skipped','No demonstrably unsaved rename marker.');return}
 const row=page.locator('[data-file-explorer-row]').filter({has:page.getByText('probe.txt',{exact:true})}).first()
 if(!await row.isVisible().catch(()=>false)){record('rename-probe-skipped','No visible explorer file row.');return}
 await row.click({button:'right',timeout:5000})
 const menu=page.getByRole('menuitem',{name:/^Rename\b/i}).first()
 await snapshot('08-explorer-rename-menu')
 if(!await menu.isVisible().catch(()=>false)){record('rename-probe-skipped','Rename action not present in actual menu.');await page.keyboard.press('Escape');return}
 await menu.click({timeout:5000})
 const input=page.locator('input:focus').first()
 const inputValue=await input.inputValue({timeout:3000}).catch(()=>null)
 record('rename-input',{value:inputValue})
 if(inputValue!=='probe.txt'&&inputValue!=='probe'){record('rename-probe-skipped','Unexpected rename control, not typing.');return}
 await input.fill('renamed-probe.txt')
 await input.press('Enter')
 await waitFor(async()=>existsSync(join(child,'renamed-probe.txt')),7000)
 const newPath=join(child,'renamed-probe.txt'),oldPath=join(child,'probe.txt')
 await snapshot('09-after-normal-rename')
 const renamed=existsSync(newPath)
 record('rename-before-save',{renamed,oldExists:existsSync(oldPath),newContent:renamed?readFileSync(newPath,'utf8'):null,oldContent:existsSync(oldPath)?readFileSync(oldPath,'utf8'):null,buffer:await editorText()})
 if(!renamed){record('rename-control','Rename was blocked or awaiting decision; no force applied.');return}
 const afterRenameText=await editorText()
 if(afterRenameText?.includes(renameMarker)){
   editor=await visibleEditor()
   await editor.click({timeout:5000})
   await page.keyboard.press('Control+s')
   await waitFor(async()=>readFileSync(newPath,'utf8').includes(renameMarker)||existsSync(oldPath),12000)
   record('rename-save',{newContent:readFileSync(newPath,'utf8'),oldExists:existsSync(oldPath),oldContent:existsSync(oldPath)?readFileSync(oldPath,'utf8'):null})
 }else record('possible-rename-draft-loss','Unsaved line not shown after rename; inspect actual state, current main and overlapping fixes before conclusion.')
 await snapshot('10-after-rename-save')
 await cli(['worktree','show','--worktree','path:'+child,'--json'],child)
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
