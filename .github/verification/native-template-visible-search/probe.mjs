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
mkdirSync(join(testRepo,'.orca','templates'),{recursive:true});writeFileSync(join(testRepo,'.orca','templates','meeting-agenda.md'),'# Meeting agenda\n\n- Review progress\n')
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
 if(!created||!child||!existsSync(join(child,'.orca/templates/meeting-agenda.md')))throw Error('Worktree missing')
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])

 await cli(['worktree','activate','--worktree','path:'+child,'--json'])




 const openPicker=async()=>{
   const opened=await cli(['file','open','README.md','--worktree','path:'+child,'--focus','--json'],child)
   if(!opened?.ok)throw Error('Real editor open failed')
   const sourceTab=page.locator('[data-tab-id]:visible').filter({hasText:'README.md'}).last()
   await sourceTab.waitFor({state:'visible',timeout:20000});await sourceTab.click()
   const dismiss=page.getByRole('button',{name:'Dismiss setup scripts'});if(await dismiss.isVisible().catch(()=>false))await dismiss.click()
   const plus=page.getByRole('button',{name:'New tab',exact:true}).first();await plus.waitFor({state:'visible',timeout:10000});await plus.click()
   const item=page.getByText('New Markdown',{exact:true}).first();await item.waitFor({state:'visible',timeout:10000});await item.click()
   const dlg=page.getByRole('dialog').filter({has:page.locator('[cmdk-input]')}).last()
   await dlg.waitFor({state:'visible',timeout:20000})
   return dlg
 }
 let dlg=await openPicker()
 let input=dlg.locator('[cmdk-input]')
 const visible=async (text)=>dlg.locator('[data-slot="command-item"]').filter({hasText:text}).isVisible().catch(()=>false)
 await page.locator('[data-onboarding-modal]').isVisible().catch(()=>false)
 const initial=await visible('Blank Markdown'), controlInitial=await visible('Meeting agenda')
 record('initial-picker',{initial,controlInitial,text:await dlg.innerText()})
 if(!initial||!controlInitial) throw Error('Expected real New Markdown picker options not present')
 await input.fill('meeting-agenda.md')
 await delay(250)
 const normalTemplate=await visible('Meeting agenda')
 record('ordinary-template-search',{normalTemplate,text:await dlg.innerText()})
 if(!normalTemplate)throw Error('Unrelated normal template query did not work')
 await input.fill('blank markdown')
 await delay(250)
 const ordinaryBlank=await visible('Blank Markdown')
 record('ordinary-blank-search',{ordinaryBlank,text:await dlg.innerText()})
 if(!ordinaryBlank)throw Error('Existing English blank title search did not work')
 await input.fill('untitled.md')
 await delay(250)
 const visibleSubtitle=await visible('Blank Markdown')
 record('displayed-subtitle-query',{visibleSubtitle,text:await dlg.innerText()})
 await snapshot('04-displayed-subtitle-query')
 const expected=process.env.PROBE_EXPECT_FIXED==='1'
 if(visibleSubtitle!==expected)throw Error('Actual subtitle result differs from expected')
 await input.fill('')
 await delay(250)
 if(!await visible('Blank Markdown')||!await visible('Meeting agenda'))throw Error('Clear query failed to restore normal listing')
 await page.keyboard.press('Escape')
 await delay(500)
 await page.getByRole('button',{name:'Settings',exact:true}).first().click()
 await delay(700)
 await snapshot('05-settings-open')
 const language=page.getByRole('button',{name:'Language',exact:true}).or(page.getByRole('combobox',{name:'Language',exact:true})).first()
 if(!await language.isVisible().catch(()=>false)){
   const appearance=page.getByRole('button',{name:'Appearance',exact:true}).first()
   if(await appearance.isVisible().catch(()=>false))await appearance.click()
 }
 if(!await waitFor(async()=>language.isVisible(),10000))throw Error('Language selector not visible; English evidence recorded')
 await language.click()
 const chinese=page.getByText(/中文.*简体|简体中文/).first()
 if(!await waitFor(async()=>chinese.isVisible(),7000))throw Error('Simplified Chinese choice not visible')
 await chinese.click()
 await delay(1000)
 await page.keyboard.press('Escape')
 await cli(['file','open','README.md','--worktree','path:'+child,'--focus','--json'],child)
 await delay(800)
 const localPlus=page.getByRole('button',{name:'新标签页',exact:true}).first();await localPlus.waitFor({state:'visible',timeout:10000});await localPlus.click()
 const localItem=page.getByText('新 Markdown',{exact:true}).first();await localItem.waitFor({state:'visible',timeout:10000});await localItem.click()
 dlg=page.getByRole('dialog').filter({has:page.locator('[cmdk-input]')}).last()
 await dlg.waitFor({state:'visible',timeout:20000})
 input=dlg.locator('[cmdk-input]')
 if(!await visible('空白 Markdown'))throw Error('Translated Blank Markdown not visible in actual dialog')
 await input.fill('空白')
 await delay(300)
 const localizedBlank=await visible('空白 Markdown')
 record('localized-title-query',{localizedBlank,text:await dlg.innerText()})
 await snapshot('06-localized-title-query')
 if(localizedBlank!==expected)throw Error('Actual localized result differs from expected')
 await input.fill('')
 await delay(200)
 if(!await visible('空白 Markdown'))throw Error('Clearing restored no blank choice')
 await page.keyboard.press('Escape')

}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
