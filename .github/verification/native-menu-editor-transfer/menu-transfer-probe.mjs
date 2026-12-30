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

 const view=page.getByRole('radio',{name:/Workspaces.*Agents grouped by git worktree/i});if(await view.isVisible().catch(()=>false)){await view.click();const done=page.getByRole('button',{name:'Done',exact:true});if(await done.isVisible().catch(()=>false))await done.click()}
 const make=async(name,branch)=>(await page.evaluate(args=>window.api.worktrees.create(args),{repoId:entry.id,name,displayName:name,displayNameKind:'user',baseBranch:'main',branchNameOverride:branch,branchIntent:'create-new',setupDecision:'skip'}))?.worktree
 const source=await make('Move Source','feature/move-source');const target=await make('Move Target','feature/move-target');assert.ok(source?.id&&target?.id&&source.path!==target.path)
 const gitAt=(p,...args)=>execFileSync('git',args,{cwd:p,env,encoding:'utf8'}).trim();for(const [label,w] of [['SOURCE',source],['TARGET',target]]){for(const [name,tag] of [['clean.txt','CLEAN'],['same.txt','SAME_INITIAL'],['anchor.txt','ANCHOR']])writeFileSync(join(w.path,name),label+'_'+tag+'\n');gitAt(w.path,'add','clean.txt','same.txt','anchor.txt');gitAt(w.path,'commit','-qm','Seed '+label+' clean files')}
 const strip=w=>page.locator('[data-tab-group-strip-id][data-worktree-id='+JSON.stringify(w.id)+']:visible').first();const labels=async w=>strip(w).locator('[data-tab-id]:visible').evaluateAll(es=>es.map(e=>({id:e.getAttribute('data-tab-id'),text:(e.textContent||'').trim(),title:e.getAttribute('title'),active:e.getAttribute('data-active')}))).catch(()=>[]);const tab=(w,name)=>strip(w).locator('[data-tab-id]:visible').filter({hasText:name}).first();const tabId=(w,id)=>strip(w).locator('[data-tab-id='+JSON.stringify(id)+']:visible').first();const row=w=>page.locator('[data-worktree-sidebar] [role=option][data-worktree-id='+JSON.stringify(w.id)+']:visible').first();const norm=x=>x.replaceAll('\u00a0',' ');const editorText=async()=>norm((await page.locator('.monaco-editor:visible .view-lines,.cm-content:visible').allTextContents()).join('\n'))
 const observe=async(w,marker)=>{const visible=await waitFor(async()=>{const value=await editorText();return value.includes(marker)?value:null},18000);return{visible,labels:await labels(w),editorNow:await editorText(),activeWorkspace:await row(w).getAttribute('aria-current',{timeout:1500}).catch(()=>null)}}
 const open=async(w,name)=>cli(['file','open',name,'--worktree','path:'+w.path,'--line','1','--column','1','--focus','--json'])
 async function moveActual(name,dest,src=source){const selected=tab(src,name);if(!await selected.isVisible().catch(()=>false)){record('harness-blocked','Source tab not visible: '+name);return false}const originalId=await selected.getAttribute('data-tab-id');await selected.click({button:'right'});const menu=page.getByRole('menuitem',{name:/^Move to Workspace/});if(!await waitFor(async()=>await menu.isVisible().catch(()=>false),5000)){record('harness-blocked','Actual Move to Workspace menu not present');await snapshot('unavailable-menu-'+name);return false}await menu.click();const dialog=page.getByRole('dialog',{name:'Move Tab to Workspace'});await dialog.getByPlaceholder('Search workspaces...').fill('Move Target',{timeout:5000});const option=dialog.getByRole('option').filter({hasText:'Move Target'});if(!await waitFor(async()=>await option.first().isVisible().catch(()=>false),5000)||await option.count()!==1){record('harness-blocked','Target option not uniquely visible');await snapshot('unavailable-target-'+name);return false}record('selected-move-option',{name,originalId,option:await option.innerText()});await option.click();return true}
 await open(target,'same.txt');const initialTarget=await observe(target,'TARGET_SAME_INITIAL');const targetOriginal=initialTarget.labels.find(x=>x.text.includes('same.txt'))?.id;record('target-before',initialTarget);if(!initialTarget.visible||!targetOriginal){record('harness-blocked','Destination original not shown');return}
 await open(source,'anchor.txt');await open(source,'clean.txt');const cleanBefore=await observe(source,'SOURCE_CLEAN');if(!cleanBefore.visible){record('harness-blocked','Clean source file not shown');return}if(!await moveActual('clean.txt',target))return;const cleanMoved=await observe(target,'SOURCE_CLEAN');record('clean-move-control',{cleanBefore,cleanMoved,sourceDisk:readFileSync(join(source.path,'clean.txt'),'utf8'),targetDisk:readFileSync(join(target.path,'clean.txt'),'utf8')});await snapshot('clean-move-control');if(!cleanMoved.visible||!cleanMoved.labels.some(x=>x.text.includes('clean.txt'))||!await row(source).isVisible().catch(()=>false)){record('unverified-move','Clean control did not prove actual destination workspace transfer; no dirty claim');return}await row(source).click();const sourceAfterClean=await observe(source,'SOURCE_ANCHOR');record('source-after-clean',{...sourceAfterClean,cleanStillPresent:sourceAfterClean.labels.some(x=>x.text.includes('clean.txt'))});if(sourceAfterClean.labels.some(x=>x.text.includes('clean.txt'))){record('unverified-move','Clean source tab still present; stop');return}
 await open(source,'same.txt');const dirtyBefore=await observe(source,'SOURCE_SAME_INITIAL');if(!dirtyBefore.visible){record('harness-blocked','Dirty source editor not shown');return}const line=page.locator('.monaco-editor:visible .view-lines .view-line').filter({hasText:'SOURCE_SAME_INITIAL'}).first();if(!await line.isVisible().catch(()=>false)){record('harness-blocked','Monaco source line unavailable');return}await line.click();const focused=await page.evaluate(()=>Boolean(document.activeElement?.closest('.monaco-editor')));if(!focused){record('harness-blocked','Editor focus not established');return}await page.keyboard.press('End');await page.keyboard.type(' DIRTY_MOVE_MARKER');const dirtyVisible=await waitFor(async()=>{const t=await editorText();return t.includes('SOURCE_SAME_INITIAL DIRTY_MOVE_MARKER')?t:null},8000);const stillUnwritten=readFileSync(join(source.path,'same.txt'),'utf8')==='SOURCE_SAME_INITIAL\n';record('dirty-before-move',{dirtyVisible,stillUnwritten,sourceTabs:await labels(source)});if(!dirtyVisible||!stillUnwritten){record('harness-blocked','No true unsaved editor buffer established');return}await snapshot('dirty-before-menu');if(!await moveActual('same.txt',target))return
 const movedDirty=await observe(target,'SOURCE_SAME_INITIAL DIRTY_MOVE_MARKER');const sameLabels=movedDirty.labels.filter(x=>x.text.includes('same.txt'));const movedId=sameLabels.find(x=>x.id!==targetOriginal)?.id;const unchangedBeforeSave=readFileSync(join(source.path,'same.txt'),'utf8')==='SOURCE_SAME_INITIAL\n';record('dirty-moved',{movedDirty,targetOriginal,movedId,sameLabels,unchangedBeforeSave,targetDisk:readFileSync(join(target.path,'same.txt'),'utf8')});await snapshot('dirty-moved-before-save');if(!movedDirty.visible||sameLabels.length!==2||!sameLabels.some(x=>x.id===targetOriginal)||!movedId||!unchangedBeforeSave){record('candidate-observation','Expected actual two distinct target tabs and original unsaved dirty text, observed difference; do not force save or delete');return}
 const movedLine=page.locator('.monaco-editor:visible .view-lines .view-line').filter({hasText:'DIRTY_MOVE_MARKER'}).first();if(!await movedLine.isVisible().catch(()=>false)){record('harness-blocked','Moved source marker line unavailable');return}await movedLine.click();if(!await page.evaluate(()=>Boolean(document.activeElement?.closest('.monaco-editor')))){record('harness-blocked','Moved editor keyboard focus not established');return}await page.keyboard.press('Control+S');const expected=await waitFor(async()=>readFileSync(join(source.path,'same.txt'),'utf8').includes('DIRTY_MOVE_MARKER')?true:null,12000);const sourceDisk=readFileSync(join(source.path,'same.txt'),'utf8'),targetDisk=readFileSync(join(target.path,'same.txt'),'utf8');record('save-moved-source',{expected,sourceDisk,targetDisk,sourceGit:gitAt(source.path,'status','--porcelain'),targetGit:gitAt(target.path,'status','--porcelain')});await snapshot('after-save')
 if(await tabId(target,targetOriginal).isVisible().catch(()=>false)){await tabId(target,targetOriginal).click()};const targetStillCorrect=await observe(target,'TARGET_SAME_INITIAL');await row(source).click();const sourceFinal=await observe(source,'SOURCE_ANCHOR');record('summary',{cleanMoved,sourceAfterClean,movedDirty,expected,sourceDisk,targetDisk,targetStillCorrect,sourceFinal,sourceTabGone:!sourceFinal.labels.some(x=>x.text.includes('same.txt')),targetUnchanged:targetDisk==='TARGET_SAME_INITIAL\n'})
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
