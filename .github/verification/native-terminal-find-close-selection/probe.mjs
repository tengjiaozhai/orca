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
 // Actual native comparison screenshots are captured after the interaction.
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
 if(!status)throw Error('Orca CLI not ready')
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry)throw Error('Disposable repo missing')
 const worktree=await cli(['worktree','create','--repo','id:'+entry.id,'--name','selection-proof','--branch','selection-proof','--base-branch','main','--setup','skip','--no-parent','--activate','--json'])
 if(!worktree)throw Error('Disposable worktree create failed')
 const terminal=await cli(['terminal','create','--worktree','active','--title','Fixture terminal','--focus','--json'])
 if(!terminal)throw Error('Fixture terminal creation failed')
 const xterm=page.locator('.xterm:visible').last()
 await xterm.waitFor({state:'visible',timeout:25000})
 const screen=xterm.locator('.xterm-screen')
 await screen.waitFor({state:'visible',timeout:10000})
 await snapshot('03-fixture-terminal')
 const shot=async(name)=>{
   const path=join(out,name+'.png');
   // The CDP compositor timed out in the first run despite a confirmed terminal rendering.
   // Capture the real isolated X11 display, not an HTML reconstruction.
   execFileSync('import',['-window','root',path],{env,timeout:12000,stdio:['ignore','ignore','ignore']});
   const bytes=readFileSync(path);
   record('native-screenshot',{name,method:'X11 root window screenshot',bytes:bytes.length,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)});
   if(bytes.length<10000)throw Error('X11 screenshot unexpectedly blank/small');
   return path
 }
 const input=page.locator('[data-terminal-search-root] input:visible')
 const close=page.locator('[data-terminal-search-root]').getByRole('button',{name:'Close',exact:true})
 const marker='native-selection-control-sentinel'
 const localClipboard=()=>{
   try{return execFileSync('xclip',['-selection','clipboard','-o'],{env,encoding:'utf8',timeout:4000}).trim()}
   catch{return ''}
 }
 const clearClipboard=()=>{
   execFileSync('xclip',['-selection','clipboard','-i'],{env,input:marker,stdio:['pipe','ignore','ignore'],timeout:4000})
   if(localClipboard()!==marker)throw Error('Isolated X display clipboard did not initialize')
 }
 const copyExpected=async(expected)=>{
   clearClipboard()
   await page.keyboard.press('Control+Shift+C')
   await delay(500)
   const value=localClipboard()
   return {matchesFixture:value===expected,unchanged:value===marker,nonempty:value!==''}
 }
 async function locateLine(name){
   // Read only the visible native screenshot, not hidden xterm buffers or application state.
   const screenshot=await shot(name)
   const rows=execFileSync('tesseract',[screenshot,'stdout','--psm','11','tsv'],{encoding:'utf8',timeout:10000,env,stdio:['ignore','pipe','ignore']}).trim().split('\n').slice(1)
   const groups=new Map()
   for(const line of rows){const f=line.split('\t');if(f[0]!=='5'||!f[11])continue;const key=f.slice(1,5).join(':');const words=groups.get(key)||[];words.push({text:f[11],left:Number(f[6]),top:Number(f[7]),width:Number(f[8]),height:Number(f[9])});groups.set(key,words)}
   const bound=await screen.boundingBox();if(!bound)throw Error('Terminal screen not visible')
   for(const words of groups.values()){
      const text=words.map(w=>w.text).join(' ').trim().toLowerCase()
      if(text!=='ordinary copy me')continue
      const first=words[0],last=words.at(-1),left=first.left-1,right=last.left+last.width+1,y=first.top+first.height/2
      if(left>=bound.x-2&&right<=bound.x+bound.width&&y>=bound.y&&y<bound.y+bound.height){record('fixture-visible',{name,text,left,right,y});return {left,right,y}}
   }
   record('ocr-found-fixture',false);throw Error('Could not read ordinary fixture line in native image')
 }
 const drag=async(name)=>{
   const b=await locateLine(name);
   await page.mouse.move(b.left,b.y);await page.mouse.down();await page.mouse.move(b.right,b.y,{steps:16});await page.mouse.up();await delay(200)
 }
 // Type only ordinary harmless sample text in the disposable blank terminal.
 await screen.click({position:{x:25,y:25}})
 await page.keyboard.type("printf '\\nneedle fixture\\nordinary copy me\\n'")
 await page.keyboard.press('Enter')
 await delay(1400)
 await drag('04-fixture-rendered')
 await shot('05-selection-without-find')
 let plain=await copyExpected('ordinary copy me')
 record('normal-native-selection-control',plain)
 if(!plain.matchesFixture)throw Error('Native selection/copy control failed')
 await page.keyboard.press('Control+F')
 await input.waitFor({state:'visible',timeout:10000})
 await input.fill('needle')
 await delay(500)
 await shot('06-find-owned-match')
 await drag('07-find-visible-manual-selection-entry')
 await shot('08-manual-selection-while-find-open')
 const before=await copyExpected('ordinary copy me')
 record('manual-selection-while-find-open',before)
 if(!before.matchesFixture)throw Error('Manual native selection while Find open did not copy fixture')
 await close.click()
 await input.waitFor({state:'hidden',timeout:10000})
 await delay(250)
 await shot('09-manual-selection-after-close')
 const after=await copyExpected('ordinary copy me')
 record('manual-selection-after-find-close',after)
 // Separate control: close a Find whose match remains selected and no other user selection is made.
 await page.keyboard.press('Control+F')
 await input.waitFor({state:'visible',timeout:10000})
 await input.fill('')
 await input.fill('needle')
 await delay(500)
 await shot('10-search-owned-selection-before-close')
 await close.click()
 await input.waitFor({state:'hidden',timeout:10000})
 await delay(250)
 await shot('11-search-owned-selection-after-close')
 const own=await copyExpected('needle')
 record('search-owned-match-after-close',own)
 // Only conclude if the actual native controls passed. Screenshots retain all before/after states.
 const expected=process.env.PROBE_EXPECT_FIXED==='1'
 record('native-terminal-find-close-selection-summary',{manualBefore:before.matchesFixture,manualAfter:after.matchesFixture,manualClipboardUnchanged:after.unchanged,searchOwnedAfter:own.matchesFixture,searchOwnedClipboardUnchanged:own.unchanged,expectedFixed:expected})
 if(after.matchesFixture!==expected||own.matchesFixture||!own.unchanged||(!expected&&!after.unchanged))process.exitCode=1
}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
