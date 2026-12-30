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

 const external=join(root,'ordinary-external-checkout')
 const branch='ordinary-external-branch'
 git('worktree','add','-b',branch,external)
 const externalGit=(...args)=>execFileSync('git',args,{cwd:external,env,encoding:'utf8'}).trim()
 const marker='EXTERNAL_WORKTREE_CONTENT'
 writeFileSync(join(external,'probe.txt'),marker+'\n')
 externalGit('add','probe.txt');externalGit('commit','-qm','external feature branch')
 const original=readFileSync(join(testRepo,'probe.txt'),'utf8')
 const commit=externalGit('rev-parse','HEAD')
 record('plain-git-external-created',{list:git('worktree','list','--porcelain'),commit,clean:externalGit('status','--porcelain')==='',base:original,external:readFileSync(join(external,'probe.txt'),'utf8')})
 const repoList=async()=>cli(['worktree','list','--repo','id:'+entry.id,'--json'],testRepo)
 const listEntry=(value,path)=>findMatching(value,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===path)
 await repoList()
 // The first-run picker selects the workspace arrangement. The left rail Workspaces button
 // toggles sidebar visibility, not arrangement, so never click it blindly.
 const workspaceRadio=page.getByRole('radio',{name:/Workspaces.*Agents grouped by git worktree/i})
 const done=page.getByRole('button',{name:'Done',exact:true})
 if(await workspaceRadio.isVisible().catch(()=>false)){
   await workspaceRadio.click()
   if(await done.isVisible().catch(()=>false))await done.click()
 }
 const sidebar=page.locator('[data-worktree-sidebar-container]:visible').first()
 if(!await sidebar.isVisible().catch(()=>false)){
   const options=page.getByRole('button',{name:'Thread options',exact:true})
   if(await options.isVisible().catch(()=>false)){
     await options.click()
     const show=page.getByRole('menuitem',{name:'Show',exact:true})
     if(await show.isVisible().catch(()=>false)){
       await show.hover()
       const workspaces=page.getByRole('menuitemradio',{name:'Workspaces',exact:true})
       if(await workspaces.isVisible().catch(()=>false))await workspaces.click()
       else { const fallback=page.getByRole('menuitem',{name:'Workspaces',exact:true});if(await fallback.isVisible().catch(()=>false))await fallback.click() }
     }
   }
 }
 const selected=await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'],testRepo)
 const mainVisible=!!await waitFor(async()=>await sidebar.isVisible()&&((await sidebar.innerText()).includes('main')||await sidebar.getByRole('button',{name:/project.*main/i}).count()>0),20000)
 record('workspace-sidebar-control',{mainVisible,activated:selected?.ok??false,body:await sidebar.innerText({timeout:1000}).catch(()=>null)})
 await snapshot('04-project-external-discovery')
 if(!mainVisible)return
 const card=page.getByRole('button',{name:/Review \d+ hidden worktrees? in project/i}).first()
 const discovered=!!await waitFor(async()=>await card.isVisible(),25000)
 record('hidden-worktree-card',{discovered,body:(await page.locator('body').innerText()).slice(0,5000)})
 await snapshot('05-hidden-external-card')
 if(!discovered)return
 await card.click()
 const dialog=page.getByRole('dialog',{name:/Non-Orca worktrees/i})
 if(!await waitFor(async()=>await dialog.isVisible(),10000)){record('visibility-dialog-not-open','Actual card did not open expected dialog');return}
 await snapshot('06-non-orca-worktrees')
 const show=dialog.getByRole('button',{name:new RegExp('^Show .*'+branch+'|^Show .*ordinary-external-checkout','i')}).first()
 if(!await show.isVisible().catch(()=>false)){
   record('show-control-unavailable',{dialog:await dialog.innerText(),buttons:await dialog.getByRole('button').evaluateAll(els=>els.map(el=>({text:el.innerText,aria:el.getAttribute('aria-label')})))})
   return
 }
 await show.click()
 await waitFor(async()=>!await show.isVisible(),15000)
 await snapshot('07-after-show')
 // The regular dialog is closed, leaving the actual sidebar route.
 await page.keyboard.press('Escape')
 await waitFor(async()=>!await dialog.isVisible(),10000)
 const tree=page.locator('[data-worktree-sidebar-container]:visible').first()
 const externalCard=tree.getByText(branch,{exact:true}).first()
 const pathCard=tree.getByText('ordinary-external-checkout',{exact:true}).first()
 const visible=!!await waitFor(async()=>await externalCard.isVisible()||await pathCard.isVisible(),25000)
 const exposed=await repoList()
 const externalEntry=listEntry(exposed,external)
 record('external-shown',{visible,listed:!!externalEntry,entry:externalEntry?.id??null})
 await snapshot('08-external-shown')
 if(!visible||!externalEntry)return
 // Activate via normal visible sidebar row, then open the real file via ordinary Explorer.
 if(await externalCard.isVisible())await externalCard.click()
 else await pathCard.click()
 const fileRow=page.locator('[data-file-explorer-row]').filter({has:page.getByText('probe.txt',{exact:true})}).first()
 if(!await fileRow.isVisible().catch(()=>false)){
   const explorer=page.getByRole('button',{name:/Explorer/i}).first()
   if(await explorer.isVisible().catch(()=>false))await explorer.click()
 }
 if(!await waitFor(async()=>await fileRow.isVisible(),15000)){record('external-explorer-unavailable','No visible file row');await snapshot('09-explorer-missing');return}
 await fileRow.dblclick()
 const editor=async()=>((await page.locator('.monaco-editor:visible .view-lines .view-line').allTextContents()).join('\n')).replace(/\u00a0/g,' ')
 const contentOK=!!await waitFor(async()=>(await editor()).includes(marker),12000)
 record('external-content-opened',{ok:contentOK,visibleBuffer:await editor(),disk:readFileSync(join(external,'probe.txt'),'utf8'),base:readFileSync(join(testRepo,'probe.txt'),'utf8')})
 await snapshot('09-external-content-opened')
 if(!contentOK)return
 // Switch to the untouched main before ordinary clean external removal. No force flags.
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'],testRepo)
 if(externalGit('status','--porcelain')!=='')throw new Error('External checkout not clean; refusing delete test')
 git('worktree','remove',external)
 record('plain-git-external-removed',{absent:!existsSync(external),list:git('worktree','list','--porcelain'),branchRetained:git('rev-parse',branch)===commit,baseUnchanged:readFileSync(join(testRepo,'probe.txt'),'utf8')===original})
 // Documented cleanup happens on the next refresh. Public worktree list plus normal workspace activation.
 const refreshed=await repoList()
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'],testRepo)
 const absentFromSidebar=!!await waitFor(async()=>!await externalCard.isVisible()&&!await pathCard.isVisible(),25000)
 record('external-removal-refresh',{absentFromSidebar,absentFromList:!listEntry(refreshed,external),presentBase:!!listEntry(refreshed,testRepo),baseUnchanged:readFileSync(join(testRepo,'probe.txt'),'utf8')===original,branchRetained:git('rev-parse',branch)===commit})
 await snapshot('10-after-external-removal')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

