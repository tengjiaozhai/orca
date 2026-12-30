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


 // The actual release advertises skills installed (inventory), not the bundled skills list/get.
 // All user skill files are synthetic, isolated under disposable HOME or the real child worktree.
 const names=['probe-global-review','probe-claude-docs','probe-worktree-checks']
 const specs=[
   {name:names[0],root:join(env.HOME,'.agents','skills'),description:'Review sample project files without changing them.',kind:'home'},
   {name:names[1],root:join(env.HOME,'.claude','skills'),description:'Describe sample Markdown documents.',kind:'home'},
   {name:names[2],root:join(child,'.agents','skills'),description:'Inspect sample workspace source and report findings.',kind:'repo'}
 ]
 const content=(spec)=>'---\nname: '+spec.name+'\ndescription: '+spec.description+'\n---\n\n# '+spec.name+'\n\nThis disposable fixture contains no executable instructions or credentials.\n'
 const fileFor=(spec)=>join(spec.root,spec.name,'SKILL.md')
 const output=async(cwd)=>{
   const result=await cli(['skills','installed','--json'],cwd,true)
   if(!result?.ok||!Array.isArray(result.result?.skills))throw new Error('Public installed-skills inventory unavailable')
   return result.result.skills.filter(s=>names.includes(s.name)).map(s=>({id:s.id,name:s.name,description:s.description,providers:s.providers,sourceKind:s.sourceKind,sourceLabel:s.sourceLabel})).sort((a,b)=>a.name.localeCompare(b.name))
 }
 const before=await output(child)
 record('before-skill-fixture',{ok:before.length===0,inventory:before})
 if(before.length)return
 // Official docs say skills placed in these ordinary agent skill homes are discovered directly.
 for(const spec of specs){
   const path=fileFor(spec)
   mkdirSync(join(spec.root,spec.name),{recursive:true})
   writeFileSync(path,content(spec))
 }
 const filesOK=()=>specs.every(s=>readFileSync(fileFor(s),'utf8')===content(s))
 // Native discovery has a short normal cache TTL; allow it to expire, not forced internal refresh.
 await delay(12000)
 const childInventory=await output(child)
 const childOK=specs.every(spec=>childInventory.some(s=>s.name===spec.name&&s.description===spec.description&&s.sourceKind===spec.kind))&&new Set(childInventory.map(s=>s.id)).size===3
 record('child-installed-inventory',{ok:childOK,inventory:childInventory,filesUnchanged:filesOK()})
 if(!childOK){await snapshot('04-inventory-not-as-expected');return}
 const baseInventory=await output(testRepo)
 const baseOK=specs.slice(0,2).every(spec=>baseInventory.some(s=>s.name===spec.name&&s.description===spec.description&&s.sourceKind===spec.kind&&s.id===childInventory.find(c=>c.name===s.name)?.id))
 record('base-installed-inventory',{globalStable:baseOK,workspaceSkillListed:baseInventory.some(s=>s.name===names[2]),inventory:baseInventory})
 // Inventory includes registered repo roots; record cwd-dependent workspace listing rather than invent access restrictions.
 // Update ordinary skill description on disk, preserve identity, check latest inventory after cache expiry.
 specs[0].description='Review updated sample project files without changing them.'
 writeFileSync(fileFor(specs[0]),content(specs[0]))
 await delay(12000)
 const after=await output(child)
 const stable=after.length===3&&specs.every(spec=>after.some(s=>s.name===spec.name&&s.description===spec.description&&s.id===childInventory.find(c=>c.name===s.name)?.id))
 record('edited-skill-discovery',{ok:stable,inventory:after,filesUnchanged:filesOK()})
 // No Skills-page feature flags or UI interactions are needed for the documented public inventory.
 record('final-fixture-control',{ok:stable&&filesOK()&&baseOK,allFixtureFilesIntact:filesOK(),baseWorkspaceSkillAbsent:!existsSync(join(testRepo,'.agents','skills',names[2],'SKILL.md'))})
 await snapshot('06-skill-audit-final')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

