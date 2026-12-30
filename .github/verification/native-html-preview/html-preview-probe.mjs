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
const html=(title)=>'<!doctype html>\n<html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body>\n<h1>\n'+title+'\n</h1>\n<img src="badge.svg" alt="Fixture badge">\n</body></html>\n'
const svg=(width,color)=>'<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="20"><rect width="100%" height="100%" fill="'+color+'"/></svg>\n'
const baseHtml=html('BASE_HTML')
const baseCss='h1 { color: rgb(12, 34, 56); }\n'
const baseSvg=svg(31,'#112233')
writeFileSync(join(testRepo,'index.html'),baseHtml)
writeFileSync(join(testRepo,'style.css'),baseCss)
writeFileSync(join(testRepo,'badge.svg'),baseSvg)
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


 const childHtml=html('CHILD_HTML'),childCss='h1 { color: rgb(65, 43, 21); }\n',childSvg=svg(47,'#332211')
 writeFileSync(join(child,'index.html'),childHtml)
 writeFileSync(join(child,'style.css'),childCss)
 writeFileSync(join(child,'badge.svg'),childSvg)
 const read=(dir,name)=>readFileSync(join(dir,name),'utf8')
 const baseUnchanged=()=>read(testRepo,'index.html')===baseHtml&&read(testRepo,'style.css')===baseCss&&read(testRepo,'badge.svg')===baseSvg
 let openCount=0
 // The release's public rendered Electron webview control is labelled "HTML preview".
 // No access to capability URLs or app private state. Background launch may hide the window.
 const guestDiagnostics=async()=>await page.locator('webview[aria-label="HTML preview"]').evaluateAll(els=>els.map(w=>{
   const r=w.getBoundingClientRect()
   return {width:r.width,height:r.height,display:getComputedStyle(w).display,visibility:getComputedStyle(w).visibility,connected:w.isConnected,canReadGuestDom:typeof w.executeJavaScript==='function'}
 }))
 let lastGuestError=null
 const guestDom=async()=>{
   const all=page.locator('webview[aria-label="HTML preview"]')
   const diagnostics=await guestDiagnostics()
   const actuallyVisible=diagnostics.flatMap((d,i)=>d.width>0&&d.height>0&&d.display!=='none'&&d.visibility!=='hidden'?[i]:[])
   const candidates=diagnostics.length===1?[0]:actuallyVisible
   if(candidates.length!==1)return []
   try{
     const data=await all.nth(candidates[0]).evaluate(async w=>await w.executeJavaScript('({heading:document.querySelector("h1")?.textContent?.trim(),color:document.querySelector("h1")?getComputedStyle(document.querySelector("h1")).color:null,image:document.querySelector("img")?{loaded:document.querySelector("img").complete,width:document.querySelector("img").naturalWidth,height:document.querySelector("img").naturalHeight}:null})'))
     lastGuestError=null
     return [data]
   }catch(e){lastGuestError=e?.name??'GuestReadError';return []}
 }
 async function verify(title,color,width){
   const ok=!!await waitFor(async()=>{const g=await guestDom();return g.length===1&&g[0]?.heading===title&&g[0]?.color===color&&g[0]?.image?.loaded===true&&g[0]?.image?.width===width&&g[0]?.image?.height===20},18000)
   const rendered=await guestDom()
   return {ok,rendered,guestControls:await guestDiagnostics(),lastGuestError}
 }
 async function openSource(dir){
   const activated=await cli(['worktree','activate','--worktree','path:'+dir,'--json'],dir)
   const opened=await cli(['file','open','index.html','--worktree','path:'+dir,'--focus','--json'],dir)
   if(!activated?.ok||!opened?.ok)throw new Error('Actual HTML source open failed')
   const line=page.locator('.monaco-editor:visible .view-lines .view-line')
   const visible=!!await waitFor(async()=>await line.count()>0,15000)
   await snapshot('source-open-'+(++openCount))
   if(!visible)throw new Error('No visible HTML source editor')
 }
 async function openPreview(){
   const b=page.getByRole('button',{name:'Preview',exact:true})
   if(!await waitFor(async()=>await b.isVisible(),10000))throw new Error('No actual Preview toolbar button')
   await b.click()
 }
 await openSource(testRepo);await openPreview()
 const base=await verify('BASE_HTML','rgb(12, 34, 56)',31)
 record('base-preview-relative-assets',base);await snapshot('04-base-preview')
 if(!base.ok)return
 await openSource(child);await openPreview()
 const childBefore=await verify('CHILD_HTML','rgb(65, 43, 21)',47)
 record('child-preview-relative-assets',childBefore);await snapshot('05-child-preview')
 if(!childBefore.ok)return
 // Real source editing, not an external file rewrite. Use actual visible Monaco text row and keyboard.
 await openSource(child)
 const lines=()=>page.locator('.monaco-editor:visible .view-lines .view-line')
 const buffer=async()=>((await lines().allTextContents()).join('\n')).replace(/\u00a0/g,' ')
 const line=lines().filter({hasText:'CHILD_HTML'}).first()
 if(!await waitFor(async()=>await line.isVisible(),12000))throw new Error('Actual child source text not visible')
 await line.click()
 if(!await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor')))throw new Error('Source editor not focused')
 await page.keyboard.press('End');await page.keyboard.type(' CHILD_SAVED_MARKER',{delay:85})
 if(!await waitFor(async()=>(await buffer()).includes('CHILD_HTML CHILD_SAVED_MARKER'),12000)){record('typing-harness-failure',{buffer:await buffer()});return}
 if(read(child,'index.html')!==childHtml){record('draft-not-unsaved','Disk changed before save');return}
 const expected=childHtml.replace('CHILD_HTML','CHILD_HTML CHILD_SAVED_MARKER')
 await page.keyboard.press('Control+s')
 const saved=!!await waitFor(async()=>read(child,'index.html')===expected,12000)
 record('child-source-save',{ok:saved&&baseUnchanged(),disk:read(child,'index.html'),baseUnchanged:baseUnchanged()})
 await snapshot('06-child-source-save')
 if(!saved)return
 await openPreview()
 // Ordinary documented Preview options → Reload, never forced direct webview navigation.
 const options=page.getByRole('button',{name:'Preview options',exact:true})
 if(!await waitFor(async()=>await options.isVisible(),12000)){record('reload-menu-unavailable',{rendered:await guestDom()});await snapshot('07-preview-options-unavailable');return}
 await options.click()
 const reload=page.getByRole('menuitem',{name:'Reload',exact:true})
 if(!await reload.isVisible().catch(()=>false)){record('reload-menu-item-unavailable',{body:(await page.locator('body').innerText()).slice(0,2500)});return}
 await reload.click()
 const updated=await verify('CHILD_HTML CHILD_SAVED_MARKER','rgb(65, 43, 21)',47)
 record('child-preview-reload',{...updated,baseUnchanged:baseUnchanged()})
 await snapshot('08-child-reload')
 if(!updated.ok)return
 // Return directly to each existing preview through normal public workspace activation.
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'],testRepo)
 const baseReturn=await verify('BASE_HTML','rgb(12, 34, 56)',31)
 record('base-preview-return',{...baseReturn,baseUnchanged:baseUnchanged()})
 await snapshot('09-base-return')
 if(!baseReturn.ok)return
 await cli(['worktree','activate','--worktree','path:'+child,'--json'],child)
 const childReturn=await verify('CHILD_HTML CHILD_SAVED_MARKER','rgb(65, 43, 21)',47)
 record('child-preview-return',{...childReturn,childHtmlMatches:read(child,'index.html')===expected,childAssetsUnchanged:read(child,'style.css')===childCss&&read(child,'badge.svg')===childSvg,baseUnchanged:baseUnchanged()})
 await snapshot('10-child-return')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

