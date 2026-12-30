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


 const otherRepo=join(root,'another-project')
 mkdirSync(otherRepo,{recursive:true})
 const otherGit=(...args)=>execFileSync('git',args,{cwd:otherRepo,env,encoding:'utf8'}).trim()
 otherGit('init','-qb','main');otherGit('config','user.name','Quick Command Test');otherGit('config','user.email','quick-test@example.invalid')
 writeFileSync(join(otherRepo,'README.md'),'# Independent disposable repo\n');otherGit('add','-A');otherGit('commit','-qm','initial')
 const otherAdded=await cli(['repo','add','--path',otherRepo,'--json'],otherRepo)
 if(!otherAdded?.ok)throw new Error('Independent project registration failed')
 await cli(['worktree','activate','--worktree','path:'+child,'--json'],child)
 const settings=page.getByRole('button',{name:'Settings',exact:true})
 if(!await settings.isVisible().catch(()=>false))throw new Error('No actual Settings button')
 await settings.click()
 // The first Settings click opens the observed account menu, rather than the Settings surface.
 const accountSettings=page.getByRole('menuitem',{name:'Settings',exact:true})
 const textSettings=page.getByText('Settings',{exact:true})
 if(await waitFor(async()=>await accountSettings.isVisible().catch(()=>false),3000))await accountSettings.click()
 else if(await textSettings.count()===1&&await textSettings.isVisible().catch(()=>false))await textSettings.click()
 else {await snapshot('actual-settings-menu-unavailable');return}
 const nav=page.locator('[data-settings-sidebar]').getByText('Quick Commands',{exact:true})
 if(!await waitFor(async()=>await nav.isVisible(),15000)){await snapshot('04-quick-settings-not-visible');record('settings-navigation-unavailable','No visible Quick Commands navigation');return}
 await nav.click();await snapshot('04-quick-settings')
 const globalLabel='Probe Global CWD',projectLabel='Probe Project CWD'
 const globalCmd="printf 'QC_GLOBAL_RESULT=%s\\n' \"$PWD\""
 const projectCmd="printf 'QC_PROJECT_RESULT=%s\\n' \"$PWD\""
 async function addCommand(label,command,project){
   const add=page.getByRole('button',{name:/^Add command$/i})
   await add.click({timeout:5000})
   const d=page.getByRole('dialog',{name:'Add Quick Command'})
   if(!await waitFor(async()=>await d.isVisible(),10000))throw new Error('Actual Quick Command dialog did not open')
   await d.getByRole('textbox',{name:'Label',exact:true}).fill(label)
   await d.getByRole('textbox',{name:'Command',exact:true}).fill(command)
   const append=d.getByRole('switch',{name:'Toggle append Enter',exact:true})
   if(await append.getAttribute('aria-checked')!=='true')await append.click()
   const scope=d.getByRole('group',{name:'Scope',exact:true})
   if(!await scope.isVisible().catch(()=>false)){
     const advanced=d.getByRole('button',{name:/^Advanced/})
     if(await advanced.isVisible().catch(()=>false))await advanced.click()
   }
   const scopeLabel=project?'Project':'Global'
   await d.getByText(scopeLabel,{exact:true}).first().click()
   if(project){
     const selector=d.getByRole('combobox',{name:'Choose project',exact:true})
     await selector.click()
     const chosen=page.getByRole('option',{name:'project',exact:true})
     if(!await chosen.isVisible().catch(()=>false)){await snapshot('project-scope-choice-missing');throw new Error('Exact seeded project choice not visible')}
     await chosen.click()
   }
   record('filled-command-'+label,{form:await d.innerText(),label:await d.getByRole('textbox',{name:'Label',exact:true}).inputValue(),command:await d.getByRole('textbox',{name:'Command',exact:true}).inputValue(),append:await append.getAttribute('aria-checked')})
   await snapshot('05-filled-'+(project?'project':'global'))
   await d.getByRole('button',{name:/^Save\b/}).click()
   if(!await waitFor(async()=>!await d.isVisible(),12000))throw new Error('Command save did not close normal dialog')
 }
 await addCommand(globalLabel,globalCmd,false)
 await addCommand(projectLabel,projectCmd,true)
 const savedGlobal=page.getByRole('button',{name:'Edit '+globalLabel,exact:true})
 const savedProject=page.getByRole('button',{name:'Edit '+projectLabel,exact:true})
 const settingsSaved=await savedGlobal.count()>0&&await savedProject.count()>0
 record('saved-quick-commands',{ok:settingsSaved,settingsText:(await page.locator('body').innerText()).slice(0,6000)})
 await snapshot('06-saved-commands')
 if(!settingsSaved)return
 await page.getByRole('button',{name:'Back to app',exact:true}).click()
 async function inventory(dir){
   const r=await cli(['terminal','list','--worktree','path:'+dir,'--json'],dir,true)
   if(!r?.ok||!Array.isArray(r.result?.terminals))throw new Error('Actual terminal inventory unavailable')
   return r.result.terminals
 }
 async function runCommand(dir,label,marker,expectProject){
   const activated=await cli(['worktree','activate','--worktree','path:'+dir,'--json'],dir)
   if(!activated?.ok)throw new Error('Normal workspace activation failed')
   const before=new Set((await inventory(dir)).map(x=>x.handle).filter(Boolean))
   const menu=page.getByRole('button',{name:'More quick commands',exact:true})
   if(!await waitFor(async()=>await menu.isVisible(),15000)){record('quick-menu-unavailable',{dir,label});await snapshot('quick-menu-unavailable');return false}
   await menu.click()
   const global=page.getByRole('option').filter({has:page.getByText(globalLabel,{exact:true})})
   const project=page.getByRole('option').filter({has:page.getByText(projectLabel,{exact:true})})
   const hasGlobal=await global.isVisible().catch(()=>false),hasProject=await project.isVisible().catch(()=>false)
   record('workspace-command-visibility',{dir,hasGlobal,hasProject,expectedProject:expectProject,ok:hasGlobal&&hasProject===expectProject})
   await snapshot('menu-'+(dir===child?'child':dir===testRepo?'base':'other')+'-'+label.replaceAll(' ','-'))
   if(!hasGlobal||hasProject!==expectProject){await page.keyboard.press('Escape');return false}
   const option=label===projectLabel?project:global
   await option.click()
   const expected=marker+'='+dir
   let observation=null
   const success=!!await waitFor(async()=>{
     const created=(await inventory(dir)).filter(x=>typeof x.handle==='string'&&!before.has(x.handle))
     for(const terminal of created){
       const r=await cli(['terminal','read','--terminal',terminal.handle,'--json'],dir,true)
       const tail=r?.result?.terminal?.tail
       if(Array.isArray(tail)){
         // Exact resolved CWD line, not echoed shell input containing literal "$PWD".
         const lines=tail.join('\n').split(/\r?\n/).map(s=>s.trim())
         if(lines.includes(expected)){observation={handle:terminal.handle,lines:lines.slice(-12),worktreeId:terminal.worktreeId??null};return true}
         observation={handle:terminal.handle,lines:lines.slice(-12),worktreeId:terminal.worktreeId??null}
       }
     }
     return false
   },20000)
   record('actual-command-result',{ok:success,dir,label,expected,observation})
   await snapshot('run-'+(dir===child?'child':dir===testRepo?'base':'other')+'-'+label.replaceAll(' ','-'))
   return success
 }
 const a=await runCommand(testRepo,projectLabel,'QC_PROJECT_RESULT',true)
 if(!a)return
 const b=await runCommand(child,projectLabel,'QC_PROJECT_RESULT',true)
 if(!b)return
 const c=await runCommand(otherRepo,globalLabel,'QC_GLOBAL_RESULT',false)
 if(!c)return
 const d=await runCommand(child,globalLabel,'QC_GLOBAL_RESULT',true)
 record('all-quick-command-controls',{ok:a&&b&&c&&d,baseClean:git('status','--porcelain')==='',childClean:execFileSync('git',['status','--porcelain'],{cwd:child,env,encoding:'utf8'}).trim()==='',otherClean:otherGit('status','--porcelain')===''})
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

