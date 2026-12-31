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
 const more=page.getByRole('button',{name:'More Explorer Actions',exact:true})
 const rows=page.locator('[data-file-explorer-row]:visible')
 const readFocus=()=>page.evaluate(()=>{const e=document.activeElement;return {tag:e?.tagName,aria:e?.getAttribute('aria-label'),text:e?.innerText?.trim(),row:e?.hasAttribute('data-file-explorer-row'),expanded:e?.getAttribute('aria-expanded'),popup:e?.getAttribute('aria-haspopup')}})
 if(!await waitFor(async()=>await more.isVisible().catch(()=>false)&&await rows.count()>=2,30000)) {
   await snapshot('04-missing-explorer')
   throw Error('File Explorer toolbar and file rows are not visible')
 }
 const aria=await more.getAttribute('aria-haspopup')
 record('toolbar-button',{aria,label:await more.getAttribute('aria-label')})
 if(aria!=='menu')throw Error('The visible control is not a dropdown menu trigger')
 // Focus via visible native product control; ordinary keyboard press goes through the native renderer.
 // Verify first that ordinary row navigation itself remains functional, as a positive control.
 await rows.first().focus()
 const first=await readFocus()
 await page.keyboard.press('ArrowDown')
 const rowControl=await waitFor(async()=>{const f=await readFocus();return f.row&&f.text!==first.text?f:null},10000)
 record('ordinary-arrow-row-navigation',{first,after:rowControl,ok:!!rowControl})
 if(!rowControl)throw Error('Normal row navigation control failed')
 // Normal menu keyboard opening with Enter first. Escape closes it, restoring focus.
 await more.focus()
 await page.keyboard.press('Enter')
 const menu=page.getByRole('menu').filter({visible:true})
 const enterOpens=await waitFor(async()=>await menu.count()===1,5000)
 record('enter-menu-control',{ok:!!enterOpens,focus:await readFocus()})
 if(!enterOpens)throw Error('Normal Enter menu control failed')
 await page.keyboard.press('Escape')
 if(!await waitFor(async()=>await menu.count()===0,5000))throw Error('Normal menu Escape close failed')
 // Pressing the same Radix trigger's standard ArrowDown should open the menu, not change selection.
 const refresh=page.getByRole('button',{name:'Refresh Explorer',exact:true})
 await refresh.focus()
 await page.keyboard.press('Tab')
 const before=await readFocus()
 if(before.aria!=='More Explorer Actions')throw Error('Native Tab did not reach the expected toolbar dropdown')
 record('native-tab-control',{ok:true,focus:before})
 const selectedBefore=await page.locator('[data-file-explorer-row][data-selected="true"]:visible').allTextContents()
 await page.keyboard.press('ArrowDown')
 await delay(1000)
 const after=await readFocus()
 const opened=await menu.count()===1
 const selectedAfter=await page.locator('[data-file-explorer-row][data-selected="true"]:visible').allTextContents()
 record('dropdown-arrowdown-observation',{before,after,opened,selectedBefore,selectedAfter})
 await snapshot('05-toolbar-arrowdown-observation')
 // Try actual screenshot using the native renderer CDP browser surface, instead of a mock screenshot.
 const client=await browser.contexts()[0].newCDPSession(page)
 try { const shot=await Promise.race([client.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(6000).then(()=>{throw Error('native capture timeout')})]); const png=Buffer.from(shot.data,'base64');writeFileSync(join(out,'toolbar-arrowdown.png'),png);record('native-screenshot',{bytes:png.length}) } catch(e){record('native-screenshot-error',String(e))}
 finally {await client.detach().catch(()=>{})}
 const unchanged=JSON.stringify(selectedBefore)===JSON.stringify(selectedAfter)
 const expected=process.env.PROBE_EXPECT_FIXED==='1'
 record('actual-controls',{rowNavigation:!!rowControl,enterOpens:!!enterOpens,arrowDownOpens:opened,selectionUnchanged:unchanged,expectedFixed:expected})
 if(opened!==expected||(expected&&!unchanged)||(!expected&&unchanged))process.exitCode=1
}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
