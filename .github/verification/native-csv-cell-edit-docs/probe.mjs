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
const csvContent='Fruit,Color\nApple,Red\nPear,Green\n'
const csvPath=join(testRepo,'fruit.csv')
const git=(...args)=>execFileSync('git',args,{cwd:testRepo,env,encoding:'utf8'}).trim()
git('init','-qb','main');git('config','user.name','Desktop Test');git('config','user.email','desktop-test@example.invalid')
writeFileSync(csvPath,csvContent);git('add','-A');git('commit','-qm','seed disposable plain CSV')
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
 const opened=await cli(['file','open','fruit.csv','--worktree','path:'+testRepo,'--focus','--json'])
 if(!opened?.ok)throw Error('Normal fruit.csv file open failed')
 const grid=page.locator('[data-testid="csv-grid"]:visible')
 await grid.waitFor({state:'visible',timeout:20000})
 const cell=grid.locator('[role=gridcell]').filter({hasText:'Apple'})
 await cell.waitFor({state:'visible',timeout:15000})
 if(await cell.count()!==1)throw Error('Apple cell not uniquely visible')
 if(await grid.locator('textarea:visible').count())throw Error('Grid unexpectedly starts in edit mode')
 await cell.click()
 await waitFor(async()=> (await cell.getAttribute('aria-selected'))==='true',8000)
 const initialSelected=(await cell.getAttribute('aria-selected'))==='true'&&!(await grid.locator('textarea:visible').count())
 record('single click',{selected:await cell.getAttribute('aria-selected'),editorCount:await grid.locator('textarea:visible').count()})
 await snapshot('03-single-click-selection')
 await shot('03-single-click-selection')
 if(!initialSelected)throw Error('Single click did not show selected cell without editor')
 await cell.dblclick()
 const input=grid.locator('textarea:visible')
 await input.waitFor({state:'visible',timeout:10000})
 const doubleClickEdits=(await input.inputValue())==='Apple'&&await input.evaluate(e=>document.activeElement===e)
 record('double click',{value:await input.inputValue(),focused:await input.evaluate(e=>document.activeElement===e)})
 await snapshot('04-double-click-edit')
 await shot('04-double-click-edit')
 if(!doubleClickEdits)throw Error('Double click did not open focused cell editor')
 await page.keyboard.press('Escape')
 await input.waitFor({state:'hidden',timeout:10000})
 const escapedToSelection=(await cell.getAttribute('aria-selected'))==='true'
 await page.keyboard.press('Enter')
 await input.waitFor({state:'visible',timeout:10000})
 const enterEdits=(await input.inputValue())==='Apple'&&await input.evaluate(e=>document.activeElement===e)
 record('Enter edit',{escapedToSelection,value:await input.inputValue(),focused:await input.evaluate(e=>document.activeElement===e)})
 await snapshot('05-enter-edit')
 await shot('05-enter-edit')
 await page.keyboard.press('Escape')
 await input.waitFor({state:'hidden',timeout:10000})
 await page.keyboard.press('F2')
 await input.waitFor({state:'visible',timeout:10000})
 const f2Edits=(await input.inputValue())==='Apple'&&await input.evaluate(e=>document.activeElement===e)
 record('F2 edit',{value:await input.inputValue(),focused:await input.evaluate(e=>document.activeElement===e)})
 await page.keyboard.press('Escape')
 await input.waitFor({state:'hidden',timeout:10000})
 const unchanged=readFileSync(csvPath,'utf8')===csvContent&&git('status','--porcelain')===''
 const result={initialSelected,doubleClickEdits,escapedToSelection,enterEdits,f2Edits,unchanged}
 record('actual-controls',result)
 if(!Object.values(result).every(Boolean))throw Error('Expected ordinary CSV editing interactions not established')
}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
