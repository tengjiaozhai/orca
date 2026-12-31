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
const gap=Array.from({length:28},(_,i)=>'Paragraph '+(i+1)+' of ordinary documentation with enough reading space.').join('\n\n')
const baseGuide='# Navigation guide\n\n## Plain control\n\n'+gap+'\n\n## ++Underline destination++\n\n'+gap+'\n\n## C++ reference\n\n'+gap+'\n'
writeFileSync(join(testRepo,'guide.md'),baseGuide)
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




 const opened=await cli(['file','open','probe.txt','--worktree','path:'+child,'--focus','--json'],child)
 if(!opened?.ok)throw Error('Actual file open failed')
 const code=page.locator('.monaco-editor:visible').first()
 await code.waitFor({state:'visible',timeout:18000})
 const focus=async()=>{const view=code.locator('.view-lines').first();await waitFor(async()=>((await view.innerText({timeout:1000})).includes('first')),10000);await view.click({position:{x:25,y:10},force:true});const textarea=code.locator('textarea.inputarea:visible');if(await textarea.count()===1){await textarea.focus()}record('focused-editor',await page.evaluate(()=>({class:document.activeElement?.className,role:document.activeElement?.getAttribute('role'),tag:document.activeElement?.tagName})))}
 const replaceInput=code.locator('.find-widget:not([aria-hidden="true"]) .replace-part :is(input,textarea):visible')
 const findInput=code.locator('.find-widget:not([aria-hidden="true"]) .find-part :is(input,textarea):visible')
 const isReplaceOpen=async()=>await code.locator('.find-widget.replaceToggled[aria-hidden="false"]').count()>0
 const isFindOpen=async()=>await findInput.count()>0
 await focus();await page.keyboard.press('Control+h')
 const defaultReplace=await waitFor(isReplaceOpen,6000)
 record('monaco-widget-dom',await code.locator('.find-widget').evaluateAll(els=>els.map(e=>e.outerHTML.slice(0,18000))))
 record('default-replace',{ok:!!defaultReplace})
 await snapshot('04-default-replace')
 if(!defaultReplace)throw Error('Default replace control failed')
 await page.keyboard.press('Escape')
 await focus();await page.keyboard.press('Control+f')
 const defaultFind=await waitFor(isFindOpen,6000)
 record('default-find',{ok:!!defaultFind})
 if(!defaultFind)throw Error('Default find control failed')
 await page.keyboard.press('Escape')
 const settings=page.getByRole('button',{name:'Settings',exact:true})
 if(await settings.count()===1){await settings.click()}else{
   const account=page.locator('button:visible').filter({hasText:'Settings'}); if(await account.count()===1){await account.click()}else{await snapshot('05-settings-entry-unavailable');throw Error('Settings control not found')}
 }
 const menu=page.getByRole('menuitem',{name:'Settings',exact:true});if(await menu.isVisible().catch(()=>false)||await waitFor(async()=>await menu.isVisible(),3500)){await menu.click()}
 await snapshot('05-settings-page')
 const nav=page.getByText('Keyboard shortcuts',{exact:true}).first()
 await nav.click({timeout:15000})
 const search=page.getByPlaceholder('Search command or keys')
 await search.fill('Replace in editor',{timeout:12000})
 const recorder=page.getByRole('button',{name:'Change shortcut for Replace in editor',exact:true})
 await recorder.click({timeout:10000})
 await page.keyboard.press('Control+Alt+h')
 const recording=await waitFor(async()=>await recorder.count()&&((await recorder.innerText()).includes('Alt')),8000)
 record('configured-replace',{ok:!!recording,display:await recorder.innerText().catch(()=>null)})
 await snapshot('05-custom-replace-setting')
 if(!recording)throw Error('Custom replacement shortcut not saved')
 await page.getByRole('button',{name:'Close settings',exact:true}).click()
 await code.waitFor({state:'visible',timeout:15000})
 await focus();if(await isFindOpen()){await page.keyboard.press('Escape');await focus()};if(await isReplaceOpen())throw Error('Replace already open before custom chord');record('before-custom',{open:await isReplaceOpen()});await page.keyboard.press('Control+Alt+h')
 await delay(1000)
 const custom=await isReplaceOpen()
 record('custom-replace-dispatch',{ok:custom})
 await snapshot('06-custom-replace-observation')
 if(custom){const input=findInput.first();await input.fill('second');await replaceInput.first().fill('changed');const replaceAll=code.locator('.find-widget .replace-part [title*="Replace All"],.find-widget .replace-part [aria-label*="Replace All"]').first()
   if(await replaceAll.count()===1){await replaceAll.click();await page.keyboard.press('Escape');await focus();await page.keyboard.press('Control+s');await delay(750);record('saved-output',{content:readFileSync(join(child,'probe.txt'),'utf8')});}
 }
 const expected=process.env.PROBE_EXPECT_FIXED==='1';record('summary',{defaultReplace:!!defaultReplace,defaultFind:!!defaultFind,configured:!!recording,custom,expectedFixed:expected})
 if(!defaultReplace||!defaultFind||!recording||custom!==expected)process.exitCode=1

}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
