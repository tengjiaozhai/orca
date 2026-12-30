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
const baseGuide='# Base Guide\n\nBase project paragraph.\n\n[Details](details.md)\n'
const baseDetails='# Base Details\n\nBase details marker.\n'
writeFileSync(join(testRepo,'guide.md'),baseGuide)
writeFileSync(join(testRepo,'details.md'),baseDetails)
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
 if(!status){record('runtime-not-ready','The actual packaged desktop CLI could not connect to the isolated desktop runtime.');return}
 record('runtime-status',status)
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry){record('project-not-created','No exact seeded repo returned by actual CLI.');return}
 await snapshot('03-project-added')
 const created=await cli(['worktree','create','--repo','id:'+entry.id,'--name','native-desktop-probe','--branch','native-desktop-probe','--base-branch','main','--setup','skip','--no-parent','--json'])
 const gitList=git('worktree','list','--porcelain');record('git-worktree-list',gitList)
 const paths=gitList.split('\n').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9))
 const child=paths.find(p=>resolve(p)!==testRepo)
 if(!created||!child||!existsSync(join(child,'probe.txt'))){record('workspace-not-created','Expected real second Git worktree missing.');return}
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])

 await cli(['worktree','activate','--worktree','path:'+child,'--json'])


 const childGuide='# Child Guide\n\nChild project paragraph.\n\n[Details](details.md)\n'
 const childDetails='# Child Details\n\nChild details marker.\n'
 // Branch differences are ordinary file content, set before opening the Markdown views.
 writeFileSync(join(child,'guide.md'),childGuide)
 writeFileSync(join(child,'details.md'),childDetails)
 const read=(dir,name)=>readFileSync(join(dir,name),'utf8')
 const row=(name)=>page.locator('[data-file-explorer-row]').filter({has:page.getByText(name,{exact:true})}).first()
 const preview=()=>page.locator('.markdown-preview:visible .markdown-body')
 const rendered=async()=>await preview().allTextContents().then(v=>v.join('\n'))
 let currentName='guide.md', openCount=0
 async function showFile(dir,name){
   const activated=await cli(['worktree','activate','--worktree','path:'+dir,'--json'],dir)
   if(!activated?.ok)throw new Error('Actual worktree activate failed')
   const opened=await cli(['file','open',name,'--worktree','path:'+dir,'--focus','--json'],dir)
   if(!opened?.ok)throw new Error('Actual Markdown open failed')
   currentName=name
   const sourceVisible=!!await waitFor(async()=>await page.locator('[aria-label="Source"]:visible').count(),15000)
   await snapshot('opened-markdown-'+(++openCount))
   record('actual-editor-view-controls',{sourceVisible,controls:await page.locator('[aria-label="Source"]:visible,[aria-label="Rich Editor"]:visible,[aria-label="Preview"]:visible').evaluateAll(els=>els.map(el=>({label:el.getAttribute('aria-label'),checked:el.getAttribute('aria-checked')})))})
   if(!sourceVisible)throw new Error('No Markdown Source toggle')
 }
 async function mode(name){
   if(name==='Source'){
     await page.locator('[aria-label="Source"]:visible').first().click({timeout:5000})
     return
   }
   // Released v1.4.328 getMarkdownViewModes only offers Source/Rich in edit tabs.
   // Its actual source-tab context menu explicitly opens a separate read-only Markdown Preview.
   const tab=page.locator('[data-tab-id]:visible').filter({has:page.getByText(currentName,{exact:true})}).first()
   if(!await tab.isVisible().catch(()=>false))throw new Error('No visible source tab for preview')
   await tab.click({button:'right'})
   await snapshot('preview-menu-'+openCount)
   const item=page.getByRole('menuitem',{name:/^Open Markdown Preview/})
   if(!await item.isVisible().catch(()=>false))throw new Error('No actual Open Markdown Preview menu item')
   await item.click({timeout:5000})
 }
 async function checkPreview(want,not){
   const ok=!!await waitFor(async()=>{const s=await rendered();return s.includes(want)&&!s.includes(not)},15000)
   return {ok,rendered:await rendered()}
 }
 await showFile(testRepo,'guide.md');await mode('Preview')
 const baseInitial=await checkPreview('Base project paragraph.','Child project paragraph.')
 record('base-preview-control',baseInitial)
 await snapshot('04-base-preview')
 if(!baseInitial.ok)return
 await showFile(child,'guide.md');await mode('Preview')
 const childInitial=await checkPreview('Child project paragraph.','Base project paragraph.')
 record('child-preview-isolation',childInitial)
 await snapshot('05-child-preview')
 if(!childInitial.ok)return
 const link=preview().getByRole('link',{name:'Details',exact:true}).first()
 if(await link.isVisible().catch(()=>false)){
   await link.click()
   // Internal markdown links may open rich, source or preview. Check visible body for target marker.
   const target=!!await waitFor(async()=>{const s=await page.locator('body').innerText();return s.includes('Child details marker.')&&!s.includes('Base details marker.')},15000)
   record('child-relative-link',{ok:target,body:(await page.locator('body').innerText()).slice(0,5000)})
   await snapshot('06-child-relative-link')
   if(!target)return
 }
 await showFile(child,'guide.md');await mode('Source')
 const lines=()=>page.locator('.monaco-editor:visible .view-lines .view-line')
 const normalized=async()=>((await lines().allTextContents()).join('\n')).replace(/\u00a0/g,' ')
 if(!await waitFor(async()=>(await normalized()).includes('Child project paragraph.'),15000)){record('source-not-open',{buffer:await normalized()});return}
 await lines().filter({hasText:'Child project paragraph.'}).first().click()
 if(!await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor')))throw new Error('Actual source editor did not receive focus')
 await page.keyboard.press('End')
 await page.keyboard.type(' CHILD_SAVED_MARKER',{delay:85})
 const expected=childGuide.replace('Child project paragraph.','Child project paragraph. CHILD_SAVED_MARKER')
 if(!await waitFor(async()=>(await normalized()).includes('Child project paragraph. CHILD_SAVED_MARKER'),12000)){record('typing-harness-failure',{buffer:await normalized()});return}
 if(read(child,'guide.md')!==childGuide){record('draft-not-unsaved','Disk was changed before save');return}
 await page.keyboard.press('Control+s')
 const saveOK=!!await waitFor(async()=>read(child,'guide.md')===expected,12000)
 record('child-source-saved',{ok:saveOK,child:read(child,'guide.md'),base:read(testRepo,'guide.md')})
 await snapshot('07-child-source-saved')
 if(!saveOK)return
 await mode('Preview')
 record('child-preview-updated',await checkPreview('CHILD_SAVED_MARKER','Base project paragraph.'))
 await snapshot('08-child-preview-updated')
 await showFile(testRepo,'guide.md');await mode('Preview')
 const backBase=await checkPreview('Base project paragraph.','CHILD_SAVED_MARKER')
 record('base-preview-after-child-save',{...backBase,diskUnchanged:read(testRepo,'guide.md')===baseGuide})
 await snapshot('09-base-preview-after')
 await showFile(child,'guide.md');await mode('Preview')
 const backChild=await checkPreview('CHILD_SAVED_MARKER','Base project paragraph.')
 record('child-preview-after-return',{...backChild,diskMatches:read(child,'guide.md')===expected,baseUnchanged:read(testRepo,'guide.md')===baseGuide,detailsUntouched:read(child,'details.md')===childDetails&&read(testRepo,'details.md')===baseDetails})
 await snapshot('10-child-preview-return')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

