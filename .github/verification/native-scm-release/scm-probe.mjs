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
 const childGit=(...args)=>execFileSync('git',args,{cwd:child,env,encoding:'utf8'}).trim()
 const childFile=(name)=>join(child,name)
 const read=(name)=>existsSync(childFile(name))?readFileSync(childFile(name),'utf8'):null
 const index=(name)=>{try{return execFileSync('git',['show',':'+name],{cwd:child,env,encoding:'utf8',stdio:['ignore','pipe','ignore']})}catch{return null}}
 const state=()=>({status:childGit('status','--porcelain=v1'),old:read('probe.txt'),renamed:read('renamed-probe.txt'),other:read('README.md'),indexOld:index('probe.txt'),indexNew:index('renamed-probe.txt'),indexOther:index('README.md')})
 const initial=state()
 const check=(name,ok)=>record(name,{ok,state:state()})
 const row=(path,area)=>page.locator('[data-source-control-path="'+path+'"][data-source-control-area="'+area+'"]')
 async function clickRow(path,area,label){
  const target=await waitFor(async()=>await row(path,area).isVisible()?row(path,area):null,25000)
  if(!target)throw new Error('No actual visible row '+path+' '+area)
  await target.hover()
  const button=target.getByRole('button',{name:label,exact:true})
  if(!await button.isVisible())throw new Error('Button not visible: '+label)
  await button.click()
 }
 async function confirm(){
  const d=page.getByRole('dialog').filter({hasText:/Discard|Restore/})
  if(!await d.waitFor({state:'visible',timeout:3500}).then(()=>true,()=>false))return
  const button=d.getByRole('button',{name:/^(Discard|Restore)( all| changes| file)?$/i})
  await button.click({timeout:5000})
 }
 const scm=page.getByRole('button',{name:/Source Control/i}).first()
 if(!await scm.isVisible()){await snapshot('04-scm-missing');throw new Error('Source Control button not visible')}
 await scm.click()
 await snapshot('04-scm')
 // Real Git user workflow: rename a tracked file, then edit it, as commonly done during refactors.
 childGit('mv','probe.txt','renamed-probe.txt')
 writeFileSync(childFile('renamed-probe.txt'),initial.old+'post-rename edit\n')
 writeFileSync(childFile('README.md'),initial.other+'unrelated working edit\n')
 record('rename-start',state())
 await waitFor(async()=>await row('renamed-probe.txt','staged').isVisible(),25000)
 await snapshot('05-staged-rename-after-edit')
 await clickRow('renamed-probe.txt','staged','Unstage')
 const renameUnstage=await waitFor(async()=>!childGit('diff','--cached','--name-only'),15000)
 check('unstage-rename-preserves-both-edits',!!renameUnstage&&read('renamed-probe.txt')===initial.old+'post-rename edit\n'&&!read('probe.txt')&&read('README.md')===initial.other+'unrelated working edit\n')
 await snapshot('06-after-unstage-rename')
 // A normal partial staging workflow with one tracked file. Ordinary stage action and then edit again.
 await clickRow('README.md','unstaged','Stage')
 await waitFor(async()=>index('README.md')===initial.other+'unrelated working edit\n',15000)
 writeFileSync(childFile('README.md'),initial.other+'unrelated working edit\nsecond edit after stage\n')
 await waitFor(async()=>await row('README.md','unstaged').isVisible(),20000)
 await snapshot('07-dual-area')
 await clickRow('README.md','unstaged','Discard changes');await confirm()
 const restored=await waitFor(async()=>read('README.md')===initial.other+'unrelated working edit\n',15000)
 check('discard-unstaged-returns-index-not-head',!!restored&&index('README.md')===initial.other+'unrelated working edit\n'&&read('renamed-probe.txt')===initial.old+'post-rename edit\n')
 await snapshot('08-discard-unstaged')
 await clickRow('README.md','staged','Unstage')
 await waitFor(async()=>index('README.md')===initial.other,15000)
 check('unstage-does-not-discard-working-copy',index('README.md')===initial.other&&read('README.md')===initial.other+'unrelated working edit\n')
 // Restore the original tracked deletion. Renamed copy and README are controls.
 await clickRow('probe.txt','unstaged','Restore file');await confirm()
 await waitFor(async()=>read('probe.txt')===initial.old,15000)
 check('restore-deletion-preserves-unrelated-files',read('probe.txt')===initial.old&&read('renamed-probe.txt')===initial.old+'post-rename edit\n'&&read('README.md')===initial.other+'unrelated working edit\n')
 await snapshot('09-restored-deletion')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

