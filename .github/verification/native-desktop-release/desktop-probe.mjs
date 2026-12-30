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
 const created=await cli(['worktree','create','--repo','id:'+entry.id,'--name','native-desktop-probe','--branch','native-desktop-probe','--base-branch','main','--setup','skip','--no-parent','--json'])
 const gitList=git('worktree','list','--porcelain');record('git-worktree-list',gitList)
 const paths=gitList.split('\n').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9))
 const child=paths.find(p=>resolve(p)!==testRepo)
 if(!created||!child||!existsSync(join(child,'probe.txt'))){record('workspace-not-created','Expected real second Git worktree missing.');return}
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])
 // Genuine same-window file drag between two ordinary workspaces, with same relative filename but different contents.
 const childFile=join(child,'probe.txt'),baseFile=join(testRepo,'probe.txt')
 const childBefore=readFileSync(childFile,'utf8');writeFileSync(baseFile,'base project line\nbase second line\nbase third line\n')
 const baseBefore=readFileSync(baseFile,'utf8')
 const show=async path=>findMatching(await cli(['worktree','show','--worktree','path:'+path,'--json'],path),x=>typeof x.id==='string'&&x.path===path)
 const baseInfo=await show(testRepo),childInfo=await show(child)
 if(!baseInfo?.id||!childInfo?.id){record('move-not-ready','No IDs of actual worktrees');return}
 const rows=()=>page.locator('[data-worktree-row-key]:visible')
 const targetRow=page.locator('[data-worktree-row-key][data-worktree-id='+JSON.stringify(baseInfo.id)+']:visible').first()
 if(!await targetRow.isVisible().catch(()=>false)){
  const threadOptions=page.getByRole('button',{name:/^Thread options/}).first()
  if(!await threadOptions.isVisible().catch(()=>false)){
    const toggle=page.getByRole('button',{name:'Toggle sidebar',exact:true})
    if(await toggle.isVisible().catch(()=>false))await toggle.click()
  }
  if(await threadOptions.isVisible().catch(()=>false)){
    await threadOptions.click()
    const submenu=page.getByRole('menuitem',{name:/^Show\b/}).first()
    if(await submenu.isVisible().catch(()=>false)){
      await submenu.hover()
      const workspaceChoice=page.getByRole('menuitemradio',{name:'Workspaces',exact:true})
      if(await waitFor(async()=>workspaceChoice.isVisible(),5000)){await workspaceChoice.click();await page.keyboard.press('Escape');await page.keyboard.press('Escape')}
      else record('move-workspace-choice-not-ready',(await page.locator('body').innerText()).slice(-1500))
    }else record('move-show-menu-not-ready',(await page.locator('body').innerText()).slice(-1500))
  }
 }
 if(!await waitFor(async()=>targetRow.isVisible(),15000)){record('move-sidebar-not-ready',{visibleRows:await rows().allTextContents()});await snapshot('04-move-sidebar-missing');return}
 const lines=()=>page.locator('.monaco-editor:visible .view-lines .view-line')
 const normal=async()=>((await lines().allTextContents()).join('\n')).replace(/\u00a0/g,' ')
 const strip=id=>page.locator('[data-tab-group-strip-id][data-worktree-id='+JSON.stringify(id)+']:visible').first()
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'])
 await cli(['file','open','probe.txt','--worktree','path:'+testRepo,'--line','1','--column','1','--focus','--json'],testRepo)
 if(!await waitFor(async()=>((await normal()).includes('base second line')),15000)){record('move-base-file-not-ready',await normal());return}
 const baseTab=strip(baseInfo.id).locator('[data-tab-id]').filter({hasText:'probe.txt'}).first()
 const baseTabId=await baseTab.getAttribute('data-tab-id').catch(()=>null)
 if(!baseTabId){record('move-base-tab-not-ready','No actual same-name target tab');return}
 await cli(['worktree','activate','--worktree','path:'+child,'--json'])
 await cli(['file','open','probe.txt','--worktree','path:'+child,'--line','2','--column','1','--focus','--json'],child)
 const line=await waitFor(async()=>{const l=lines().filter({hasText:'second line'}).first();return await l.isVisible()?l:null},15000)
 if(!line){record('move-child-file-not-ready',await normal());return}
 await line.click()
 if(!await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor'))){record('move-focus-not-ready','Visible Monaco input not confirmed');return}
 await page.keyboard.press('End');const marker=' MOVEDRAFTMARKER';await page.keyboard.type(marker,{delay:90})
 const draft=await waitFor(async()=>((await normal()).includes('second line'+marker)),12000)
 record('move-before',{visible:!!draft,buffer:await normal(),childDisk:readFileSync(childFile,'utf8'),baseDisk:readFileSync(baseFile,'utf8'),baseTabId})
 if(!draft||readFileSync(childFile,'utf8')!==childBefore)return
 const sourceTab=strip(childInfo.id).locator('[data-tab-id]').filter({hasText:'probe.txt'}).first()
 const sourceId=await sourceTab.getAttribute('data-tab-id').catch(()=>null)
 const tabBox=await sourceTab.boundingBox().catch(()=>null),rowBox=await targetRow.boundingBox().catch(()=>null)
 record('move-geometry',{sourceId,baseTabId,tabBox,rowBox,sourceTitle:await sourceTab.getAttribute('title').catch(()=>null)})
 if(!sourceId||sourceId===baseTabId||!tabBox||!rowBox){record('move-geometry-incomplete','No two distinct actual visible file tabs/row');return}
 await snapshot('05-before-actual-drag')
 let pressed=false
 try{
  const sx=tabBox.x+tabBox.width/2,sy=tabBox.y+tabBox.height/2
  await page.mouse.move(sx,sy);await page.mouse.down();pressed=true
  await page.mouse.move(sx+Math.min(20,tabBox.width/4),sy,{steps:5})
  await page.mouse.move(rowBox.x+rowBox.width/2,rowBox.y+rowBox.height/2,{steps:20})
  const targetStrip=await waitFor(async()=>await strip(baseInfo.id).isVisible()?strip(baseInfo.id):null,8000)
  if(!targetStrip){record('move-hold-preview-not-ready','Target stripe never became visible');await page.keyboard.press('Escape');return}
  const targetBox=await targetStrip.boundingBox()
  const visibleBase=targetStrip.locator('[data-tab-id]').filter({hasText:'probe.txt'}).first()
  const baseBox=await visibleBase.boundingBox().catch(()=>null)
  record('move-target-preview',{targetBox,baseBox,body:(await page.locator('body').innerText()).slice(0,1000)})
  if(!targetBox||!baseBox){record('move-drop-not-ready','No actual tab strip/target existing tab');await page.keyboard.press('Escape');return}
  const x=Math.min(targetBox.x+targetBox.width-20,baseBox.x+baseBox.width+12),y=baseBox.y+baseBox.height/2
  await page.mouse.move(x,y,{steps:15});await page.mouse.up();pressed=false
 }finally{if(pressed)await page.mouse.up()}
 const dest=strip(baseInfo.id)
 const moved=await waitFor(async()=>{const e=dest.locator('[data-tab-id='+JSON.stringify(sourceId)+']:visible');return await e.count()===1?e:null},15000)
 await snapshot('06-after-actual-drop')
 const tabDetails=await dest.locator('[data-tab-id]').evaluateAll(es=>es.map(e=>({id:e.getAttribute('data-tab-id'),title:e.getAttribute('title'),text:(e.innerText??'').trim()}))).catch(()=>[])
 record('move-postdrop-tabs',{movedSourceIdPresent:!!moved,tabDetails,sourceId,baseTabId})
 if(!moved){record('move-not-established','No observed transferred tab ID; no defect claim');return}
 await moved.click()
 const returned=await waitFor(async()=>((await normal()).includes('second line'+marker)),15000)
 const observed=await normal();record('move-draft-after-drop',{retained:!!returned,buffer:observed,childDisk:readFileSync(childFile,'utf8'),baseDisk:readFileSync(baseFile,'utf8')})
 if(!returned){record('candidate-move-draft-loss',{observed,tabDetails,sourceId});return}
 const retainedLine=lines().filter({hasText:'second line'+marker}).first()
 await retainedLine.click()
 if(!await page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor'))){record('move-save-not-ready','Input focus not observed');return}
 await page.keyboard.press('Control+s')
 await waitFor(async()=>readFileSync(childFile,'utf8').includes(marker)||readFileSync(baseFile,'utf8').includes(marker),15000)
 record('move-draft-save',{child:readFileSync(childFile,'utf8'),base:readFileSync(baseFile,'utf8'),sourceFileSaved:readFileSync(childFile,'utf8')===childBefore.replace('second line','second line'+marker),baseUnchanged:readFileSync(baseFile,'utf8')===baseBefore})
 await snapshot('07-after-moved-file-save')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
