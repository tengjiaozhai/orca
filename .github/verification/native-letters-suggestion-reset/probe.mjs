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
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry)throw Error('Disposable repo missing')
 await cli(['worktree','create','--repo','id:'+entry.id,'--name','emoji-proof','--branch','emoji-proof','--base-branch','main','--setup','skip','--no-parent','--json'])
 await snapshot('03-project-added')
 const action=page.getByRole('button',{name:/Project actions for .*project/i}).first()
 if(await waitFor(async()=>await action.isVisible(),8000)){
   await action.click()
   const change=page.getByRole('menuitem',{name:'Change Project Icon',exact:true})
   await change.waitFor({state:'visible',timeout:10000})
   await change.click()
 }else{
   const settings=page.getByRole('button',{name:'Settings',exact:true})
   await settings.click()
   const menu=page.getByRole('menuitem',{name:'Settings',exact:true})
   if(await waitFor(async()=>await menu.isVisible(),3500))await menu.click()
   const global=page.getByRole('combobox',{name:'Search settings',exact:true})
   await global.waitFor({state:'visible',timeout:12000})
   await global.click()
   await page.keyboard.type('project icon')
   await snapshot('project-icon-search')
   const match=page.getByRole('option',{name:/Project icon/i}).first()
   if(await waitFor(async()=>await match.isVisible(),10000))await match.click()
   else await page.getByText('Project icon',{exact:true}).first().click({timeout:10000})
 }
 await snapshot('04-project-icon-settings')
 const shot=async(name)=>{const session=await browser.contexts()[0].newCDPSession(page);try{const r=await Promise.race([session.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(6500).then(()=>{throw Error('native screenshot timeout')})]);const bytes=Buffer.from(r.data,'base64');writeFileSync(join(out,name+'.png'),bytes);record('native-screenshot',{name,bytes:bytes.length,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)})}catch(e){record('screenshot-error',{name,error:String(e)});await page.screenshot({path:join(out,name+'.png'),timeout:8000}).catch(e=>record('fallback-screenshot-error',String(e)))}finally{await session.detach().catch(()=>{})}}

 const letters=page.getByRole('tab',{name:'Letters',exact:true})
 await letters.waitFor({state:'visible',timeout:18000})
 await letters.click()
 const input=page.getByRole('textbox',{name:'Up to 2 letters'})
 await input.waitFor({state:'visible',timeout:12000})
 const initial=await input.inputValue()
 if(!initial)throw Error('Expected ordinary default letters for disposable project')
 const labelFor=(text)=>page.getByText('Letters “'+text+'”',{exact:true})
 await labelFor(initial).waitFor({state:'visible',timeout:8000})
 const suggestion=page.getByRole('button',{name:/^Use “.+”$/}).first()
 await suggestion.waitFor({state:'visible',timeout:10000})
 const label=await suggestion.getAttribute('aria-label')
 const picked=label?.match(/^Use “(.+)”$/)?.[1]
 if(!picked||picked===initial)throw Error('Expected distinct alternative')
 await suggestion.click()
 await labelFor(picked).waitFor({state:'visible',timeout:10000})
 const selected=await input.inputValue()
 record('suggestion-applied',{initial,picked,selected})
 if(selected!==picked)throw Error('Suggestion control did not apply')
 const reset=page.getByRole('button',{name:'Reset',exact:true})
 await reset.waitFor({state:'visible',timeout:10000})
 await reset.click()
 await labelFor(initial).waitFor({state:'visible',timeout:10000})
 await delay(300)
 const after=await input.inputValue()
 record('after-reset',{initial,picked,input:after,preview:initial})
 await shot('letters-suggestion-reset')
 // Normal control: focusing the field should reflect the label.
 await input.click()
 await delay(200)
 const focused=await input.inputValue()
 if(focused!==initial)throw Error('Focusing field did not reflect saved letters')
 await input.fill('ZZ')
 await labelFor('ZZ').waitFor({state:'visible',timeout:10000})
 await page.getByRole('tab',{name:'Icon',exact:true}).click()
 await letters.click()
 if(await input.inputValue()!=='ZZ')throw Error('Ordinary letters editing did not persist when switching tabs')
 await reset.click()
 await labelFor(initial).waitFor({state:'visible',timeout:10000})
 if(await input.inputValue()!==initial)throw Error('Normal edit and reset control failed')
 const expected=process.env.PROBE_EXPECT_FIXED==='1'
 const fixed=after===initial
 const reproduced=after===picked&&after!==initial
 record('actual-letters-suggestion-reset',{fixed,reproduced,expected,focused})
 if(expected?!fixed:!reproduced)process.exitCode=1

}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
