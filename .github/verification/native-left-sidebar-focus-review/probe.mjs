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
const env={...safeEnvironment, HOME:join(root,'home'),XDG_CONFIG_HOME:join(root,'home','.config'),XDG_CACHE_HOME:join(root,'home','.cache'),XDG_DATA_HOME:join(root,'home','.local','share'),ORCA_USER_DATA_PATH:join(root,'profile'),ORCA_DEV_USER_DATA_PATH:join(root,'profile'),ORCA_BACKGROUND_LAUNCH:'1'}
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
const gap=Array.from({length:28},(_,i)=>'Paragraph '+(i+1)+' of ordinary documentation with enough reading space.').join('\n\n')
const baseGuide='# Navigation guide\n\n## Plain control\n\n'+gap+'\n\n## ++Underline destination++\n\n'+gap+'\n\n## C++ reference\n\n'+gap+'\n'
writeFileSync(join(testRepo,'guide.md'),baseGuide)
git('add','-A');git('commit','-qm','seed test repository')
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 // Capture actual evidence separately after the interaction to avoid startup screenshot latency.
 record(name,{url:page.url(),text:text.slice(0,2500),controls:controls.slice(0,25)})
}
async function cli(args,cwd=testRepo,quiet=false){
 try{const {stdout,stderr}=await run(process.env.PROBE_CLI?process.execPath:'orca-ide',process.env.PROBE_CLI?[process.env.PROBE_CLI,...args]:args,{cwd,env,timeout:20000,maxBuffer:1000000});const value=JSON.parse(stdout);if(!quiet)record('cli '+args.join(' '),value);return value}
 catch(e){if(!quiet)record('cli failure '+args.join(' '),{message:String(e.message).slice(0,500),stdout:String(e.stdout??'').slice(0,1200),stderr:String(e.stderr??'').slice(0,1200)});return null}
}
function findMatching(o,predicate){if(!o||typeof o!=='object')return null;if(predicate(o))return o;for(const v of Object.values(o)){const x=findMatching(v,predicate);if(x)return x}return null}
async function waitFor(fn,ms=30000){const end=Date.now()+ms;while(Date.now()<end){const x=await fn().catch(()=>null);if(x)return x;await delay(750)}return null}
async function main(){
 const fd=openSync(join(out,'app.log'),'w')
 app=spawn(process.env.PROBE_APP,[...(process.env.PROBE_APP_ROOT?[process.env.PROBE_APP_ROOT]:[]),'--remote-debugging-port=9222','--remote-debugging-address=127.0.0.1',`--user-data-dir=${env.ORCA_USER_DATA_PATH}`,'--ozone-platform=x11'],{env,cwd:process.env.PROBE_APP_ROOT??root,stdio:['ignore',fd,fd]})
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
 const status=await waitFor(async()=>{const value=await cli(['status','--json'],testRepo,true);return value?.result?.runtime?.reachable===true&&value?.result?.runtime?.state==='ready'?value:null},60000)
 if(!status)throw Error('Runtime not ready')
 record('runtime-status',status)
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry)throw Error('Seeded repo missing')
 await snapshot('03-project-added')
 const created=await cli(['worktree','create','--repo','id:'+entry.id,'--name','native-desktop-probe','--branch','native-desktop-probe','--base-branch','main','--setup','skip','--no-parent','--json'])
 const gitList=git('worktree','list','--porcelain');record('git-worktree-list',gitList)
 const paths=gitList.split('\n').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9))
 const child=paths.find(p=>resolve(p)!==testRepo)
 if(!created||!child||!existsSync(join(child,'guide.md')))throw Error('Worktree missing')
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])

 await cli(['worktree','activate','--worktree','path:'+child,'--json'])



 const openedFile=await cli(['file','open','guide.md','--worktree','path:'+child,'--focus','--json'],child)
 if(!openedFile?.ok)throw Error('Actual document open failed')
 const shell=page.locator('[data-sidebar-content-shell]:visible')
 const seam=page.locator('[data-sidebar-resize-handle]:visible')
 const right=page.locator('.panel-drag-handle.is-edge-left[role="separator"]:visible')
 if(!await waitFor(async()=>await shell.count()===1&&await seam.count()===1&&await right.count()===1,30000)){
   await snapshot('04-no-visible-sidebar')
   throw Error('Expected visible left workspace and right sidebar resize controls')
 }
 // Dismiss only the known, optional visible welcome card if its overlay takes focus.
 const lateSkip=page.getByRole('button',{name:'Set up later',exact:true})
 if(await lateSkip.isVisible().catch(()=>false))await lateSkip.click()
 const width=()=>shell.evaluate(el=>Math.round(el.getBoundingClientRect().width))
 const focus=()=>page.evaluate(()=>{const e=document.activeElement;return {tag:e?.tagName,aria:e?.getAttribute('aria-label'),role:e?.getAttribute('role'),tabIndex:e?.tabIndex,left:e?.hasAttribute('data-sidebar-resize-handle'),text:e?.innerText?.trim().slice(0,80)}})
 // Real pointer control: drag the visible seam, then return it to the same position.
 const initial=await width()
 const box=await seam.boundingBox()
 if(!box)throw Error('Left seam has no actual painted dimensions')
 const x=box.x+box.width/2,y=box.y+Math.min(180,box.height/2)
 const hit=await page.evaluate(({x,y})=>!!document.elementFromPoint(x,y)?.closest('[data-sidebar-resize-handle]'),{x,y})
 if(!hit)throw Error('The actual seam point was covered')
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+32,y,{steps:4});await page.mouse.up()
 const grown=await waitFor(async()=>{const w=await width();return w>initial+16?w:null},5000)
 if(!grown)throw Error('Normal left pointer drag failed')
 const box2=await seam.boundingBox()
 if(!box2)throw Error('Moved sidebar resize handle missing')
 const x2=box2.x+box2.width/2
 await page.mouse.move(x2,y);await page.mouse.down();await page.mouse.move(x2-(grown-initial),y,{steps:4});await page.mouse.up()
 const restored=await waitFor(async()=>Math.abs(await width()-initial)<=1,5000)
 record('left-pointer-control',{initial,grown,restored:await width(),ok:!!restored})
 if(!restored)throw Error('Normal pointer restore failed')
 // The already-supported right keyboard separator is the normal positive control.
 await right.focus()
 const rightBefore=Number(await right.getAttribute('aria-valuenow'))
 await page.keyboard.press('ArrowLeft')
 const rightGrown=await waitFor(async()=>{const n=Number(await right.getAttribute('aria-valuenow'));return n>rightBefore?n:null},5000)
 if(!rightGrown)throw Error('Right separator keyboard resize control failed')
 await page.keyboard.press('ArrowRight')
 const rightRestored=await waitFor(async()=>Number(await right.getAttribute('aria-valuenow'))===rightBefore,5000)
 record('right-keyboard-control',{before:rightBefore,after:rightGrown,restored:!!rightRestored})
 if(!rightRestored)throw Error('Right separator keyboard restore control failed')
 // Actual native accessibility tree for the workspace seam, and tab sequence from the last visible sidebar control.
 const client=await browser.contexts()[0].newCDPSession(page)
 await client.send('Accessibility.enable')
 const {root:domRoot}=await client.send('DOM.getDocument')
 const {nodeId}=await client.send('DOM.querySelector',{nodeId:domRoot.nodeId,selector:'[data-sidebar-resize-handle]'})
 const {node:domNode}=await client.send('DOM.describeNode',{nodeId})
 const {nodes}=await client.send('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:false})
 const ax=nodes.find(n=>n.backendDOMNodeId===domNode.backendNodeId)??nodes[0]
 const nativeAX={ignored:ax?.ignored??null,role:ax?.role?.value??null,name:ax?.name?.value??null,focusable:ax?.properties?.find(p=>p.name==='focusable')?.value?.value??false,value:ax?.value?.value??null}
 record('left-seam-ax',nativeAX)
 const previous=await shell.evaluate(el=>{
   const options=[...el.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')]
     .filter(e=>e instanceof HTMLElement&&e.tabIndex>=0&&!e.matches(':disabled')&&!e.closest('[inert],[aria-hidden="true"]')&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility==='visible')
   const last=options.at(-1)
   if(!last)return null
   last.focus()
   return {role:last.getAttribute('role'),tag:last.tagName,aria:last.getAttribute('aria-label'),title:last.title,text:last.innerText?.trim().slice(0,80),focused:document.activeElement===last}
 })
 if(!previous?.focused)throw Error('Could not focus a normal reachable sidebar control')
 const before=await width()
 const sequence=[]
 let afterTab
 for(let i=0;i<48;i++){
   await page.keyboard.press('Tab');await delay(80)
   afterTab=await focus();sequence.push(afterTab)
   if(afterTab.left===true)break
 }
 const tabReaches=afterTab?.left===true
 record('left-tab-sequence',{previous,afterTab,tabReaches,before,sequence})
 const fixed=process.env.PROBE_EXPECT_FIXED==='1'
 if(tabReaches!==fixed)throw Error('Left sidebar tab sequence did not reproduce the expected state')
 if(fixed){
   if(nativeAX.ignored!==false||nativeAX.role!=='separator'||!nativeAX.focusable||!nativeAX.name)throw Error('New left native AX semantics missing')
   await page.keyboard.press('ArrowRight')
   const rightGrow=await waitFor(async()=>{const n=await width();return n===before+16?n:null},5000)
   if(!rightGrow)throw Error('Left keyboard right did not widen sixteen pixels')
   const ariaNow=await waitFor(async()=>{const n=Number(await seam.getAttribute('aria-valuenow'));return n===rightGrow?n:null},5000)
   if(ariaNow!==rightGrow)throw Error('ARIA width did not follow keyboard resize after paint')
   const readAX=async()=>{const {nodes}=await client.send('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:false});const n=nodes.find(v=>v.backendDOMNodeId===domNode.backendNodeId)??nodes[0]; return Number(n?.value?.value)}
   const axNow=await waitFor(async()=>{const n=await readAX();return n===rightGrow?n:null},5000)
   if(axNow!==rightGrow)throw Error('Native AX width did not follow keyboard resize after paint')
   await page.keyboard.press('Shift+ArrowLeft')
   const leftAfterShift=await waitFor(async()=>{const n=await width();return n===Math.max(220,rightGrow-64)?n:null},5000)
   if(!leftAfterShift)throw Error('Left keyboard shift-arrow did not narrow/clamp')
   await page.keyboard.press('End')
   const max=await waitFor(async()=>await width()===500,5000)
   await page.keyboard.press('Home')
   const min=await waitFor(async()=>await width()===220,5000)
   if(!max||!min)throw Error('Left separator Home/End bounds incorrect')
   await page.keyboard.press('ArrowRight')
   const after=await waitFor(async()=>{const n=await width();return n===236?n:null},5000)
   if(!after)throw Error('Left separator does not resize from its lower limit')
   record('left-key-controls',{before,rightGrow,ariaNow,axNow,leftAfterShift,max,min,after,focus:await focus()})
 }else{
   if(nativeAX.role==='separator'||nativeAX.focusable)throw Error('Release seam already has expected accessibility semantics')
   record('left-key-unavailable',{width:await width(),focus:afterTab})
 }

 // Regression for the review: real Mod+B with the newly tabbable separator focused.
 const expectedFocusFix=process.env.PROBE_EXPECT_FOCUS_FIX==='1'
 const readFocus=()=>page.evaluate(()=>{
   const e=document.activeElement
   return {body:e===document.body,tag:e?.tagName,className:typeof e?.className==='string'?e.className:'',editor:!!e?.matches('.monaco-editor :is(.native-edit-context, textarea.inputarea),.rich-markdown-editor[contenteditable="true"],.markdown-preview'),terminal:!!e?.matches('.xterm-helper-textarea'),seam:!!e?.matches('[data-sidebar-resize-handle]'),aria:e?.getAttribute('aria-label')}
 })
 const leftRegion=page.locator('#workspace-list-region')
 const rightRegion=page.locator('[data-right-sidebar-open]')
 const focusRegion=async(region,label)=>{
   const desc=await region.evaluate(el=>{
      const opts=[...el.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')]
      const chosen=opts.find(e=>e instanceof HTMLElement&&e.tabIndex>=0&&!e.matches(':disabled')&&!e.closest('[inert],[aria-hidden="true"]')&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility==='visible')
      if(!chosen)return null
      chosen.focus()
      return {focused:document.activeElement===chosen,tag:chosen.tagName,label:chosen.getAttribute('aria-label')??chosen.title??chosen.innerText?.slice(0,80)}
   })
   if(!desc?.focused)throw Error(label+' expected a normal focusable control')
   return desc
 }
 const waitFocused=async kind=>await waitFor(async()=>{const f=await readFocus();return f[kind]?f:null},7500)
 const toggle=async(key,visible,show)=>{
   await page.keyboard.press(key)
   if(!await waitFor(async()=>(await visible.count()>0)===show,8000))throw Error('Keyboard panel toggle failed: '+key+' want '+show)
   // A natural frame and layout settle for the existing scheduled focus return.
   await delay(500)
 }
 const runPane=async(kind)=>{
   if(!await waitFocused(kind))throw Error(kind+' is not initially focused')
   // Positive controls for existing list and right sidebar focus return, including both hide shortcuts.
   const leftControl=await focusRegion(leftRegion,'left list')
   await toggle('Control+b',seam,false)
   const leftResult=await waitFocused(kind)
   record(kind+'-existing-list-focus-control',{leftControl,after:leftResult??await readFocus()})
   if(!leftResult)throw Error(kind+' existing left-list return failed')
   await toggle('Control+b',seam,true)
   const rightControl=await focusRegion(rightRegion,'right panel')
   await toggle('Control+l',rightRegion,false)
   const rightResult=await waitFocused(kind)
   record(kind+'-existing-right-focus-control',{rightControl,after:rightResult??await readFocus()})
   if(!rightResult)throw Error(kind+' existing right-panel return failed')
   await toggle('Control+l',rightRegion,true)
   // Direct focus corresponds to ordinary Tab reachability already proven above with real Tab.
   await seam.focus()
   if(!(await readFocus()).seam)throw Error(kind+' resize seam failed to take focus')
   await toggle('Control+b',seam,false)
   const expected=expectedFocusFix?kind:'body'
   const seamResult=await waitFocused(expected)
   record(kind+'-seam-hide-focus',{expected,observed:seamResult??await readFocus(),fix:expectedFocusFix})
   if(!seamResult)throw Error(kind+' hide focus result differed from expected '+expected)
   // Capture the true rendered window while the hidden-sidebar focus state is current.
   try{await page.screenshot({path:join(out,kind+'-hidden-sidebar-focus.png'),timeout:6000})}catch(e){record(kind+'-screenshot-error',String(e))}
   await toggle('Control+b',seam,true)
 }
 // The front pane is an actual Monaco text file, not a mock store/editor.
 const code=await cli(['file','open','probe.txt','--worktree','path:'+child,'--focus','--json'],child)
 if(!code?.ok)throw Error('Text editor open failed')
 await runPane('editor')
 // A regular blank shell is used; no shell command or agent account is invoked.
 const terminal=await cli(['terminal','create','--worktree','path:'+child,'--title','Focus control','--focus','--json'],child)
 if(!terminal?.ok)throw Error('Plain terminal open failed')
 await runPane('terminal')
 try{await page.bringToFront();const shot=await Promise.race([client.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(6000).then(()=>{throw Error('native capture timeout')})]);const png=Buffer.from(shot.data,'base64');writeFileSync(join(out,'left-sidebar-keyboard.png'),png);record('native-screenshot',{bytes:png.length})}catch(e){record('native-screenshot-error',String(e))}
 finally{await client.detach().catch(()=>{})}
 if(!existsSync(join(out,'left-sidebar-keyboard.png'))){try{await page.screenshot({path:join(out,'left-sidebar-keyboard.png'),timeout:6000});record('native-screenshot-fallback',{path:'left-sidebar-keyboard.png'})}catch(e){record('native-screenshot-fallback-error',String(e))}}
 record('actual-controls',{leftPointer:!!restored,rightKeyboard:!!rightRestored,tabReaches,axRole:nativeAX.role,axFocusable:nativeAX.focusable,expectedFixed:fixed})
}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
