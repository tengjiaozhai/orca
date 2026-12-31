import { deflateSync } from 'node:zlib'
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
const testRepo=join(root,'git-project');mkdirSync(testRepo,{recursive:true})
// Generate two ordinary small, distinct raster images using only literal pixel data.
const png=(changed)=>{
 const w=160,h=96,raw=Buffer.alloc((w*3+1)*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){let i=y*(w*3+1)+1+x*3;let inside=x>25&&x<135&&y>16&&y<80;const rgb=inside?(changed?[205,77,52]:[45,105,195]):[238,238,238];raw.set(rgb,i)}
 const crc32=(b)=>{let n=0xffffffff;for(const v of b){n^=v;for(let k=0;k<8;k++)n=(n>>>1)^((n&1)?0xedb88320:0)}return(n^0xffffffff)>>>0}
 const chunk=(type,data)=>{const t=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([t,data])));return Buffer.concat([len,t,data,crc])}
 const header=Buffer.alloc(13);header.writeUInt32BE(w,0);header.writeUInt32BE(h,4);header[8]=8;header[9]=2;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
const before=png(false),after=png(true),imagePath=join(testRepo,'comparison.png');
const git=(...args)=>execFileSync('git',args,{cwd:testRepo,env,encoding:'utf8'}).trim();
git('init','-qb','main');git('config','user.name','Desktop Test');git('config','user.email','desktop-test@example.invalid');
writeFileSync(imagePath,before);git('add','comparison.png');git('commit','-qm','seed disposable image');writeFileSync(imagePath,after);
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 record(name,{url:page.url(),text:text.slice(0,2500),controls:controls.slice(0,120)})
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

 const shot=async(name)=>{
   const session=await browser.contexts()[0].newCDPSession(page);
   try{
     const r=await Promise.race([session.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(10000).then(()=>{throw Error('native screenshot timeout')})]);
     const bytes=Buffer.from(r.data,'base64');writeFileSync(join(out,name+'.png'),bytes);
     record('native-screenshot',{name,bytes:bytes.length,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)});
     if(bytes.length<5000)throw Error('native screenshot suspiciously small')
   }finally{await session.detach().catch(()=>{})}
 }

 const status=await waitFor(async()=>cli(['status','--json'],testRepo,true),25000)
 if(!status)throw Error('Isolated desktop runtime not ready')
 const added=await cli(['repo','add','--path',testRepo,'--kind','git','--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry)throw Error('Disposable Git project not registered')
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'])

 // The first launch may display its normal welcome overlay only after the workspace opens.
 const later=page.getByRole('button',{name:'Set up later',exact:true})
 const delayedWelcome=await waitFor(async()=>await later.isVisible(),18000)
 if(delayedWelcome){
   await later.click()
   await page.locator('[data-onboarding-overlay]').waitFor({state:'hidden',timeout:15000})
   record('normal onboarding dismissal','Set up later pressed; overlay hidden')
 }
 const row=page.locator('[data-source-control-path="comparison.png"][data-source-control-area="unstaged"]')
 if(!(await row.isVisible().catch(()=>false))) await page.getByRole('button',{name:/Source Control/i}).first().click()
 await row.waitFor({state:'visible',timeout:20000})
 await row.click()
 const original=page.getByText('Original',{exact:true}),modified=page.getByText('Modified',{exact:true})
 await original.waitFor({state:'visible',timeout:20000});await modified.waitFor({state:'visible',timeout:20000})
 const images=page.getByAltText('comparison.png',{exact:true})
 await images.first().waitFor({state:'visible',timeout:15000})
 if(!(await waitFor(async()=>await images.evaluateAll(es=>es.length===2&&es.every(e=>e.complete&&e.naturalWidth===160&&e.naturalHeight===96)),15000)))throw Error('Expected two actual decoded fixture images')
 const side=page.getByRole('button',{name:'Switch to side-by-side diff',exact:true}),inline=page.getByRole('button',{name:'Switch to inline diff',exact:true})
 if(await side.isVisible())await side.click()
 await inline.waitFor({state:'visible',timeout:15000})
 await delay(800)
 const layout=async()=>({original:await original.boundingBox(),modified:await modified.boundingBox(),images:await images.evaluateAll(es=>es.map(e=>({width:e.naturalWidth,height:e.naturalHeight,src:e.getAttribute('src')})))})
 const s=await layout();record('side-by-side-layout',{original:s.original,modified:s.modified,images:s.images.map(({width,height})=>({width,height}))})
 const bothDecoded=s.images.length===2&&s.images.every(x=>x.width===160&&x.height===96)&&s.images[0].src!==s.images[1].src
 const sideBySide=!!s.original&&!!s.modified&&s.modified.x>s.original.x+80&&Math.abs(s.modified.y-s.original.y)<15
 await snapshot('03-side-by-side-controls');await shot('04-image-diff-side-by-side')
 await inline.click();await side.waitFor({state:'visible',timeout:15000});await delay(800)
 const v=await layout();record('stacked-layout',{original:v.original,modified:v.modified,images:v.images.map(({width,height})=>({width,height}))})
 const stacked=!!v.original&&!!v.modified&&v.modified.y>v.original.y+40&&Math.abs(v.modified.x-v.original.x)<15
 await snapshot('05-inline-controls');await shot('06-image-diff-inline')
 const actionTrigger=page.locator('[data-editor-actions-trigger]:visible')
 await actionTrigger.first().waitFor({state:'visible',timeout:10000});await actionTrigger.first().click()
 const items=await page.locator('[role=menuitem]:visible,[role=menuitemcheckbox]:visible,[role=menuitemradio]:visible').evaluateAll(es=>es.map(e=>(e.innerText??'').trim()))
 record('diff-actions-menu',items);await shot('07-image-diff-actions')
 const noAdvertisedModes=!items.some(x=>/swipe|onion.skin/i.test(x))
 await page.keyboard.press('Escape')
 await side.click();await inline.waitFor({state:'visible',timeout:10000})
 const restored=await layout()
 const control=!!restored.original&&!!restored.modified&&restored.modified.x>restored.original.x+80&&Math.abs(restored.modified.y-restored.original.y)<15
 const unchanged=readFileSync(imagePath).equals(after)
 const result={bothDecoded,sideBySide,stacked,noAdvertisedModes,control,unchanged}
 record('actual-controls',result);if(!Object.values(result).every(Boolean))throw Error('Image diff proof incomplete')

}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
