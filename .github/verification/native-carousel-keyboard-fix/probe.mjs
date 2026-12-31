import { createRequire } from 'node:module'
import { spawn, execFileSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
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
function makePng(rgb){
 const w=260,h=150
 const crc32=b=>{let n=0xffffffff;for(const x of b){n^=x;for(let j=0;j<8;j++)n=n&1?0xedb88320^(n>>>1):n>>>1}return(n^0xffffffff)>>>0}
 const chunk=(type,data)=>{const name=Buffer.from(type),head=Buffer.alloc(4),tail=Buffer.alloc(4);head.writeUInt32BE(data.length);tail.writeUInt32BE(crc32(Buffer.concat([name,data])));return Buffer.concat([head,name,data,tail])}
 const hdr=Buffer.alloc(13);hdr.writeUInt32BE(w,0);hdr.writeUInt32BE(h,4);hdr[8]=8;hdr[9]=2
 const raw=Buffer.alloc((w*3+1)*h)
 for(let y=0;y<h;y++){for(let x=0;x<w;x++){const i=y*(w*3+1)+1+x*3;const shade=x>30&&x<230&&y>35&&y<115?0:35;for(let c=0;c<3;c++)raw[i+c]=Math.max(0,rgb[c]-shade)}}
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',hdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))])
}
for(const [name,rgb] of [['forest.png',[55,175,80]],['sunset.png',[230,145,60]],['ocean.png',[50,125,230]]])writeFileSync(join(testRepo,name),makePng(rgb))
const baseGuide='# Design walkthrough\n\nThree annotated screenshots from a local artifact.\n\n```carousel\n![Forest preview](./forest.png)\n<!-- slide -->\n![Sunset preview](./sunset.png)\n<!-- slide -->\n![Ocean preview](./ocean.png)\n```\n\nOrdinary document text.\n'
writeFileSync(join(testRepo,'guide.md'),baseGuide)
git('add','-A');git('commit','-qm','seed test repository')
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 try{const cdp=await page.context().newCDPSession(page);const shot=await Promise.race([cdp.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(9000).then(()=>{throw Error('CDP screenshot timed out')})]);writeFileSync(join(out,name+'.png'),Buffer.from(shot.data,'base64'));await Promise.race([cdp.detach(),delay(2000)])}catch(e){await page.screenshot({path:join(out,name+'.png'),timeout:10000}).catch(e=>record('screenshot-error',String(e)))}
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
 page.setDefaultTimeout(10000)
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
 if(!created||!child||!existsSync(join(child,'guide.md')))throw Error('Worktree missing')
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])

 await cli(['worktree','activate','--worktree','path:'+child,'--json'])



 const read=(dir,name)=>readFileSync(join(dir,name),'utf8')
 const opened=await cli(['file','open','guide.md','--worktree','path:'+child,'--focus','--json'],child)
 if(!opened?.ok)throw new Error('Actual Markdown file open failed')
 const sourceTab=page.locator('[data-tab-id]:visible').filter({hasText:'guide.md'}).last()
 await sourceTab.waitFor({state:'visible',timeout:15000})
 // Current source shows a first-run model update notice; dismiss only its visible Got it action.
 const gotIt=page.getByRole('button',{name:'Got it',exact:true})
 const dismissNotice=async()=>{
   if(await gotIt.isVisible().catch(()=>false)){
     await gotIt.click({timeout:5000})
     record('dismissed-first-run-notice',true)
     await delay(500)
   }
 }
 const openPreview=page.getByRole('menuitem',{name:'Open Markdown Preview'})
 const preview=page.locator('.markdown-preview:visible').last()
 let openedPreview=false
 for(let i=0;i<3&&!openedPreview;i++){
   await delay(900)
   await dismissNotice()
   await sourceTab.click({button:'right',timeout:10000})
   if(await waitFor(async()=>await openPreview.isVisible(),6000)){
     try{await openPreview.click({timeout:6000})}catch(error){record('native-preview-entry-retry',{attempt:i+1,error:String(error).slice(0,500)})}
     openedPreview=Boolean(await waitFor(async()=>await preview.isVisible(),6000))
   }
   if(!openedPreview){
     await page.keyboard.press('Escape')
     await dismissNotice()
   }
 }
 if(!openedPreview)throw Error('Could not open preview through ordinary tab context menu')
 record('native-preview-entry','Open Markdown Preview from actual tab context menu')
 await preview.waitFor({state:'visible',timeout:20000})
 const region=preview.getByRole('region',{name:'Image carousel'})
 await region.waitFor({state:'visible',timeout:15000})
 const first=region.getByAltText('Forest preview')
 if(!await waitFor(async()=>first.evaluate(e=>e.complete&&e.naturalWidth===260),15000))throw Error('Real local carousel image did not render')
 record('actual-carousel',{text:await region.innerText(),first:await first.evaluate(el=>({width:el.naturalWidth,height:el.naturalHeight}))})
 await region.getByRole('button',{name:'Expand image'}).click({timeout:10000})
 const dialog=page.locator('[data-testid="pan-zoom-image-canvas"]').locator('xpath=ancestor::*[@role="dialog"][1]')
 await dialog.waitFor({state:'visible',timeout:10000})
 const observe=()=>page.evaluate(()=>{
   const canvas=document.querySelector('[data-testid="pan-zoom-image-canvas"]')
   const image=canvas?.querySelector('img')
   const modal=canvas?.closest('[role="dialog"]')
   const rect=image?.getBoundingClientRect()
   return {title:modal?.querySelector('h2')?.textContent??null,text:modal?.innerText?.trim().slice(0,300)??'',image:{alt:image?.getAttribute('alt')??null,width:image?.naturalWidth??null,height:image?.naturalHeight??null,complete:image?.complete??false,visible:!!rect&&rect.width>0&&rect.height>0&&getComputedStyle(image).visibility!=='hidden'},focus:{tag:document.activeElement?.tagName,aria:document.activeElement?.getAttribute('aria-label'),inside:!!document.activeElement?.closest('[role="dialog"]')}}
 })
 const reached=async(name)=>Boolean(await waitFor(async()=>{const s=await observe();return s.image.alt===name&&s.image.width>0&&s.image.complete&&s.image.visible&&s.text.includes(name)},15000))
 record('lightbox-initial-observation',await observe())
 if(!await reached('Forest preview'))throw Error('Real lightbox image failed to render')
 const initial=await observe()
 record('lightbox-first',initial)
 if(initial.focus.tag!=='DIV'||!initial.focus.inside)throw Error('Initial dialog focus changed')
 // Navigate using actual arrow-key shortcut; it must work before the target path.
 await page.keyboard.press('ArrowRight')
 if(!await reached('Sunset preview'))throw Error('Keyboard ArrowRight control failed')
 record('normal-arrow-right',await observe())
 await page.keyboard.press('ArrowLeft')
 if(!await reached('Forest preview'))throw Error('Keyboard ArrowLeft control failed')
 // Actual mouse click and arrow back establish the normal toolbar and keyboard paths.
 await page.locator('button[data-image-step="next"]:visible').click({timeout:10000})
 if(!await reached('Sunset preview'))throw Error('Mouse Next image control failed')
 const pointer=await observe()
 record('normal-mouse-next',pointer)
 if(pointer.focus.tag!=='DIV'||!pointer.focus.inside)throw Error('Pointer step unexpectedly changed focus behavior')
 await page.locator('button[data-image-step="previous"]:visible').click({timeout:10000})
 if(!await reached('Forest preview'))throw Error('Normal return to first slide failed')
 // Actual Tab traversal through controls to Next.
 let found=false
 for(let i=0;i<20;i++){
   await page.keyboard.press('Tab')
   if((await observe()).focus.aria==='Next image'){found=true;break}
 }
 if(!found)throw Error('Tab traversal could not reach next-image button')
 const before=await observe()
 await page.keyboard.press('Enter')
 if(!await reached('Sunset preview'))throw Error('First real Enter did not navigate')
 const middle=await observe()
 record('keyboard-next-first', {before,middle})
 await page.keyboard.press('Enter')
 await delay(600)
 const after=await observe()
 const advancedAgain=await reached('Ocean preview')
 record('keyboard-next-second',{after,advancedAgain})
 // Screenshot after actual target behavior before any additional controls.
 await snapshot('04-keyboard-next-result')
 const expected=process.env.PROBE_EXPECT_FIXED==='1'
 let previousPreserved=true
 let wrapped=false
 if(expected){
   await page.keyboard.press('Enter')
   wrapped=await reached('Forest preview')
   const wrappedState=await observe()
   record('keyboard-next-wrap',{wrapped,state:wrappedState})
   if(!wrapped||wrappedState.focus.aria!=='Next image')throw Error('Next wrap control did not retain focus')
   await page.keyboard.press('Shift+Tab')
   const prevFocus=await observe()
   if(prevFocus.focus.aria!=='Previous image')throw Error('Shift+Tab from Next did not reach Previous')
   await page.keyboard.press('Enter')
   const prev1=await reached('Ocean preview')
   const prev1State=await observe()
   await page.keyboard.press('Enter')
   const prev2=await reached('Sunset preview')
   const prev2State=await observe()
   previousPreserved=prev1&&prev2&&prev1State.focus.aria==='Previous image'&&prev2State.focus.aria==='Previous image'
   record('keyboard-previous-controls',{prev1,prev1State,prev2,prev2State,previousPreserved})
   if(!previousPreserved)throw Error('Previous keyboard focus control failed')
   await snapshot('05-keyboard-previous-result')
 }
 const unchanged=read(child,'guide.md')===baseGuide
 const preserved=middle.focus.aria==='Next image'
 record('actual-carousel-controls',{arrowControl:true,mouseControl:true,firstEnter:true,secondEnter:advancedAgain,nextFocusPreserved:preserved,previousPreserved,wrapped,unchanged,expectedFixed:expected})
 if(!unchanged||advancedAgain!==expected||preserved!==expected)process.exitCode=1

}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
