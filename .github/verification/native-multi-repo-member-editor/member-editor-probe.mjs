import { createRequire } from 'node:module'
import { spawn, execFileSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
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

 const parent=join(root,'member-project');mkdirSync(parent,{recursive:true});const sourceByName={};const gitAt=(p,...args)=>execFileSync('git',args,{cwd:p,env,encoding:'utf8'}).trim()
 for(const name of ['api','web']){const p=join(parent,name);sourceByName[name]=p;mkdirSync(join(p,'src'),{recursive:true});gitAt(p,'init','-qb','main');gitAt(p,'config','user.name','Desktop Test');gitAt(p,'config','user.email','desktop-test@example.invalid');writeFileSync(join(p,'src','index.txt'),name.toUpperCase()+'_INDEX_MARKER\n');gitAt(p,'add','src/index.txt');gitAt(p,'commit','-qm','Seed '+name);assert.equal(gitAt(p,'status','--porcelain'),'')}
 const sourceHeads=Object.fromEntries(Object.entries(sourceByName).map(([k,p])=>[k,gitAt(p,'rev-parse','HEAD')]))
 const scan=await page.evaluate(path=>window.api.projectGroups.scanNested({path}),parent);record('nested-scan',scan);assert.equal(scan.selectedPathKind,'non_git_folder');assert.ok(['api','web'].every(k=>scan.repos.some(r=>r.path===sourceByName[k])))
 const imported=await page.evaluate(args=>window.api.projectGroups.importNested(args),{parentPath:parent,groupName:'Member Routing Fixture',projectPaths:[sourceByName.api,sourceByName.web],mode:'project'});record('actual-multi-repo-import',imported);assert.equal(imported.failedCount,0)
 const projects=await cli(['project','list','--json']);const project=projects?.result?.projects?.find(p=>p.displayName==='Member Routing Fixture');record('project-members',project);if(!project?.id||!['api','web'].every(k=>project.members?.some(m=>m.kind==='git'&&m.sourcePath===sourceByName[k]))){record('harness-blocked','Actual project membership not confirmed');return}
 const created=await cli(['worktree','create','--project',project.displayName,'--name','Member route check','--member','api','--member','web','--branch','feature/member-route','--setup','skip','--no-parent','--activate','--json']);const raw=created?.result?.worktree;assert.ok(raw?.id);const selector='id:'+raw.id;const shown=(await cli(['worktree','show','--worktree',selector,'--json']))?.result?.worktree;const task=shown??raw;const taskRoot=task.taskFolderRoot;const members=(task.taskFolderMembers??[]).filter(m=>m.kind==='git');record('task-folder',{root:taskRoot,id:task.id,members})
 const api=members.find(m=>m.sourcePath===sourceByName.api),web=members.find(m=>m.sourcePath===sourceByName.web);if(!taskRoot||members.length!==2||!api?.checkoutPath||!web?.checkoutPath){record('harness-blocked','Actual two Task Folder member checkouts not confirmed');return}
 for(const m of [api,web]){assert.ok(m.checkoutPath!==m.sourcePath&&m.checkoutPath.startsWith(taskRoot+'/'));assert.equal(gitAt(m.checkoutPath,'rev-parse','--show-toplevel'),m.checkoutPath);assert.equal(gitAt(m.checkoutPath,'status','--porcelain'),'')}
 const f=m=>join(m.checkoutPath,'src','index.txt');const apiPath=api.relativePath+'/src/index.txt',webPath=web.relativePath+'/src/index.txt';assert.equal(readFileSync(f(api),'utf8'),'API_INDEX_MARKER\n');assert.equal(readFileSync(f(web),'utf8'),'WEB_INDEX_MARKER\n');const initialHeads={api:gitAt(api.checkoutPath,'rev-parse','HEAD'),web:gitAt(web.checkoutPath,'rev-parse','HEAD')};const branches={api:gitAt(api.checkoutPath,'branch','--show-current'),web:gitAt(web.checkoutPath,'branch','--show-current')};record('git-member-control',{initialHeads,branches,apiPath,webPath});assert.equal(branches.api,branches.web)
 const view=page.getByRole('radio',{name:/Workspaces.*Agents grouped by git worktree/i});if(await view.isVisible().catch(()=>false)){await view.click();const done=page.getByRole('button',{name:'Done',exact:true});if(await done.isVisible().catch(()=>false))await done.click()}
 const norm=x=>x.replaceAll('\u00a0',' ');const editorText=async()=>norm((await page.locator('.monaco-editor:visible .view-lines,.cm-content:visible').allTextContents()).join('\n'));const observe=async(marker)=>waitFor(async()=>{const t=await editorText();return t.includes(marker)?t:null},15000);const open=async(path)=>cli(['file','open',path,'--worktree',selector,'--line','1','--column','1','--focus','--json'])
 await open(apiPath);const apiInitial=await observe('API_INDEX_MARKER');await open(webPath);const webInitial=await observe('WEB_INDEX_MARKER');record('initial-editor-members',{apiInitial,webInitial,apiPath,webPath});if(!apiInitial||!webInitial){record('harness-blocked','Both actual member editors not established');return}
 const picker=page.getByRole('button',{name:/^Select repository,/}).first();if(!await picker.isVisible().catch(()=>false))await page.keyboard.press('Control+Shift+G');const pickerReady=await waitFor(async()=>await picker.isVisible().catch(()=>false)?true:null,15000);if(!pickerReady){await snapshot('member-picker-unavailable');record('harness-blocked','Actual per-member SCM picker not established');return}
 const rows=()=>page.locator('[data-testid="source-control-entry"]:visible').evaluateAll(es=>es.map(e=>({path:e.getAttribute('data-source-control-path'),area:e.getAttribute('data-source-control-area'),text:(e.textContent||'').trim()})))
 async function selectMember(m){if(await picker.getAttribute('title')!==m.checkoutPath){await picker.click();const opt=page.locator('[role=menuitem][title='+JSON.stringify(m.checkoutPath)+']:visible').first();if(!await waitFor(async()=>await opt.isVisible().catch(()=>false),5000)){record('missing-member-option',{path:m.checkoutPath});return false}await opt.click()}return Boolean(await waitFor(async()=>await picker.getAttribute('title').catch(()=>null)===m.checkoutPath?true:null,10000))}
 async function uncommitted(){const trigger=page.getByTestId('source-control-change-scope-trigger').first();if(await trigger.isVisible().catch(()=>false)){if(!(await trigger.innerText()).includes('Uncommitted')){await trigger.click();const option=page.getByRole('menuitemradio',{name:/^Uncommitted/}).first();if(await option.isVisible().catch(()=>false))await option.click();else await page.keyboard.press('Escape')}}}
 const cleanLabel=()=>page.getByText('No uncommitted changes.',{exact:true}).first()
 async function memberStatus(m,wantsDirty){if(!await selectMember(m))return{selected:false};await uncommitted();const observed=await waitFor(async()=>{const es=await rows();if(wantsDirty)return es.some(e=>e.area==='unstaged'&&(e.path==='src/index.txt'||e.path?.endsWith('/src/index.txt')))?es:null;return es.length===0&&await cleanLabel().isVisible().catch(()=>false)?{rows:es,clean:true}:null},18000);return{selected:true,checkout:await picker.getAttribute('title'),rows:await rows(),observed,git:gitAt(m.checkoutPath,'status','--porcelain')}}
 const apiClean=await memberStatus(api,false),webClean=await memberStatus(web,false);record('initial-member-status',{apiClean,webClean});await snapshot('both-members-clean');if(!apiClean.selected||!webClean.selected){record('harness-blocked','Both actual member SCM selections not proven');return}
 await open(apiPath);const activeApi=await observe('API_INDEX_MARKER');if(!activeApi){record('harness-blocked','API editor not active');return}const line=page.locator('.monaco-editor:visible .view-lines .view-line').filter({hasText:'API_INDEX_MARKER'}).first();if(!await line.isVisible().catch(()=>false)){record('harness-blocked','Real editor line inaccessible');return}await line.click();if(!await page.evaluate(()=>Boolean(document.activeElement?.closest('.monaco-editor')))){record('harness-blocked','Editor keyboard focus absent');return}await page.keyboard.press('End');await page.keyboard.type(' API_ONLY_EDIT');const edited=await observe('API_INDEX_MARKER API_ONLY_EDIT');const unsaved=readFileSync(f(api),'utf8')==='API_INDEX_MARKER\n';record('api-before-save',{edited,unsaved});if(!edited||!unsaved){record('harness-blocked','True unsaved API buffer not established');return}await page.keyboard.press('Control+S');const saved=await waitFor(async()=>readFileSync(f(api),'utf8').includes('API_ONLY_EDIT')?true:null,12000);const files={api:readFileSync(f(api),'utf8'),web:readFileSync(f(web),'utf8'),originalApi:readFileSync(join(sourceByName.api,'src','index.txt'),'utf8'),originalWeb:readFileSync(join(sourceByName.web,'src','index.txt'),'utf8')};const diskStatus={api:gitAt(api.checkoutPath,'status','--porcelain'),web:gitAt(web.checkoutPath,'status','--porcelain')};record('current-git-save',{saved,files,diskStatus});await snapshot('api-saved')
 const apiDirty=await memberStatus(api,true),webStillClean=await memberStatus(web,false),apiDirtyAgain=await memberStatus(api,true);record('member-status-after-save',{apiDirty,webStillClean,apiDirtyAgain});await snapshot('member-status-after-save')
 if(saved&&files.api.includes('API_ONLY_EDIT')&&files.web==='WEB_INDEX_MARKER\n'&&files.originalApi==='API_INDEX_MARKER\n'&&files.originalWeb==='WEB_INDEX_MARKER\n'&&diskStatus.api==='M src/index.txt'&&diskStatus.web===''){gitAt(api.checkoutPath,'add','src/index.txt');gitAt(api.checkoutPath,'commit','-qm','Update API alone');const apiCommitted=await memberStatus(api,false);const webAfterCommit=await memberStatus(web,false);record('member-commit-control',{apiCommitted,webAfterCommit,apiHead:gitAt(api.checkoutPath,'rev-parse','HEAD'),webHead:gitAt(web.checkoutPath,'rev-parse','HEAD'),sourceHeadsAfter:Object.fromEntries(Object.entries(sourceByName).map(([k,p])=>[k,gitAt(p,'rev-parse','HEAD')]))})}
 await open(webPath);const webFinal=await observe('WEB_INDEX_MARKER');record('summary',{apiInitial,webInitial,webFinal,apiClean,webClean,apiDirty,webStillClean,apiDirtyAgain,files,diskStatus,sourceHeads,sourceHeadsUnchanged:Object.entries(sourceByName).every(([k,p])=>gitAt(p,'rev-parse','HEAD')===sourceHeads[k]),webHeadUnchanged:gitAt(web.checkoutPath,'rev-parse','HEAD')===initialHeads.web})
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
