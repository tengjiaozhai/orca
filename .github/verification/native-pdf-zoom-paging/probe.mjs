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
// Eight ordinary document pages, generated locally as a minimal text PDF.
function makeReaderPdf(){
 const objects=[]
 const kids=Array.from({length:8},(_,i)=>(4+2*i)+' 0 R').join(' ')
 objects.push('<< /Type /Catalog /Pages 2 0 R >>')
 objects.push('<< /Type /Pages /Count 8 /Kids ['+kids+'] >>')
 objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
 for(let i=0;i<8;i++){
   const text='BT /F1 24 Tf 60 725 Td (Reader guide page '+(i+1)+' of 8) Tj ET\nBT /F1 13 Tf 60 660 Td (A test page for ordinary document navigation.) Tj ET\n'
   const stream=[text,...Array.from({length:22},(_,j)=>'BT /F1 12 Tf 60 '+(625-j*23)+' Td (Paragraph '+(j+1)+' - reader notes for page '+(i+1)+'.) Tj ET\n')].join('')
   objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+2*i)+' 0 R >>')
   objects.push('<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'endstream')
 }
 let pdf='%PDF-1.4\n'; const offsets=[0]
 for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n'}
 const xref=Buffer.byteLength(pdf);pdf+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n'
 return Buffer.from(pdf)
}
const basePdf=makeReaderPdf()
writeFileSync(join(testRepo,'reader.pdf'),basePdf)
git('add','-A');git('commit','-qm','seed test repository')
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 try{const cdp=await page.context().newCDPSession(page);const shot=await cdp.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false});writeFileSync(join(out,name+'.png'),Buffer.from(shot.data,'base64'));await cdp.detach()}catch(e){await page.screenshot({path:join(out,name+'.png'),timeout:10000}).catch(e=>record('screenshot-error',String(e)))}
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
 if(!created||!child||!existsSync(join(child,'reader.pdf')))throw Error('Worktree missing')
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])

 await cli(['worktree','activate','--worktree','path:'+child,'--json'])



 const opened=await cli(['file','open','reader.pdf','--worktree','path:'+child,'--focus','--json'],child)
 if(!opened?.ok)throw new Error('Actual PDF open failed')
 const viewport=page.locator('[data-pdf-viewport]:visible').last()
 await viewport.waitFor({state:'visible',timeout:20000})
 if(!await waitFor(async()=>await viewport.locator('.pdfViewer .page').count()===8,25000))throw Error('Expected eight real PDF pages')
 if(!await waitFor(async()=>await viewport.evaluate(el=>el.scrollHeight>el.clientHeight*4),15000))throw Error('PDF scroll geometry unavailable')
 await snapshot('04-reader-open')
 const zoomIn=page.locator('button[title="Zoom in"]:visible').last()
 await zoomIn.waitFor({state:'visible',timeout:10000})
 const zoomLabel=()=>zoomIn.evaluate(e=>e.parentElement?.innerText.trim()??'')
 const observe=()=>viewport.evaluate(el=>({scrollTop:el.scrollTop,clientHeight:el.clientHeight,scrollHeight:el.scrollHeight,viewportFocused:document.activeElement===el,focusedTag:document.activeElement?.tagName,focusedTitle:document.activeElement?.getAttribute('title')??null}))
 const zoomInBox=await zoomIn.boundingBox()
 const readerBox=await viewport.boundingBox()
 record('reader-geometry',{readerBox,zoomInBox})
 const focusReader=async()=>{
   if((await observe()).viewportFocused)return 'already focused on open'
   const box=await viewport.boundingBox()
   await page.mouse.click(box.x+box.width/2,box.y+box.height/2)
   if((await observe()).viewportFocused)return 'actual center page click'
   for(let i=0;i<60;i++){
     await page.keyboard.press('Tab')
     if((await observe()).viewportFocused)return 'actual tab navigation'
   }
   return 'no native focus'
 }
 const pageDown=async()=>{const before=await observe();await page.keyboard.press('PageDown');await delay(950);const after=await observe();return {before,after,moved:after.scrollTop-before.scrollTop>50}}
 // Actual mouse focus in PDF and real PageDown establish the normal reader path.
 record('normal-reader-focus-method',await focusReader())
 const normal=await pageDown()
 record('normal-PageDown',normal)
 if(!normal.moved||!normal.before.viewportFocused)throw Error('Normal PDF paging control failed; do not count as a defect')
 await snapshot('01-normal-page-down')
 const oldZoom=await zoomLabel()
 await zoomIn.click()
 if(!await waitFor(async()=>await zoomLabel()!==oldZoom,10000))throw Error('Zoom button did not change displayed scale')
 await delay(650)
 const mouse=await pageDown()
 record('mouse-zoom-PageDown',{beforeZoom:oldZoom,afterZoom:await zoomLabel(),...mouse})
 await snapshot('02-mouse-zoom-paging')
 // The manually clicked reader surface remains a normal control even on an older build.
 record('manual-reader-focus-method',await focusReader())
 const manual=await pageDown()
 record('page-Click-then-PageDown',manual)
 if(!manual.moved||!manual.before.viewportFocused)throw Error('Manual refocus control failed')
 // Real Tab traversal to zoom out/fit/in; use the keyboard instead of synthetic focus.
 let keyboardTarget=null
 for(let i=0;i<20;i++){
   await page.keyboard.press('Tab')
   const focus=await page.evaluate(()=>({tag:document.activeElement?.tagName,title:document.activeElement?.getAttribute('title')??null}))
   if(focus.tag==='BUTTON'&&['Zoom out','Fit to width','Zoom in'].includes(focus.title)){keyboardTarget=focus.title;break}
 }
 if(!keyboardTarget)throw Error('Normal Tab traversal did not reach PDF zoom toolbar')
 const beforeKey=await zoomLabel()
 await page.keyboard.press('Enter')
 if(!await waitFor(async()=>await zoomLabel()!==beforeKey,10000))throw Error('Keyboard zoom activation did not change displayed scale')
 const keyboard=await observe()
 record('keyboard-zoom-focus',{target:keyboardTarget,beforeZoom:beforeKey,afterZoom:await zoomLabel(),focus:keyboard.focusedTitle,focusPreserved:keyboard.focusedTitle===keyboardTarget})
 await snapshot('03-keyboard-zoom-focus')
 const unchanged=readFileSync(join(child,'reader.pdf')).equals(basePdf)
 const expected=process.env.PROBE_EXPECT_FIXED==='1'
 record('actual-pdf-navigation-controls',{normal:normal.moved,mouseZoomPageDown:mouse.moved,mouseFocus:mouse.before.viewportFocused,manual:manual.moved,keyboardPreserved:keyboard.focusedTitle===keyboardTarget,unchanged,expectedFixed:expected})
 if(!normal.moved||!manual.moved||!unchanged||keyboard.focusedTitle!==keyboardTarget||mouse.moved!==expected||mouse.before.viewportFocused!==expected)process.exitCode=1
}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
