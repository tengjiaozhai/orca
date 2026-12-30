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
writeFileSync(join(testRepo,'probe.txt'),'baseline line\n')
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
 assert.ok(status,'Packaged CLI cannot reach isolated runtime');assert.ok(status.result?.runtime?.runtimeId);assert.equal(status.result?.runtime?.appVersion,process.env.PROBE_VERSION)
 record('runtime-status',status)
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 assert.ok(entry,'No exact seeded project returned')
 await snapshot('03-project-added')


 const patchedCli=resolve(process.env.PROBE_PATCHED_CLI)
 async function candidate(args,cwd=testRepo,raw=false){
   const {stdout}=await run(process.execPath,[patchedCli,...args],{cwd,env,timeout:30000,maxBuffer:1000000})
   return raw?stdout:JSON.parse(stdout)
 }
 const patchedStatus=await candidate(['status','--json'])
 record('patched-client-runtime',{actualVersion:patchedStatus.result?.runtime?.appVersion,runtimeId:patchedStatus.result?.runtime?.runtimeId,baseRuntimeId:status.result?.runtime?.runtimeId})
 assert.equal(patchedStatus.result?.runtime?.runtimeId,status.result?.runtime?.runtimeId,'Both clients must use the same real packaged native runtime.')
 function worktree(result){return result?.result?.worktree??null}
 function branchPath(branch){const rows=git('worktree','list','--porcelain').split(/\n\n/);return rows.find(row=>row.split('\n').includes('branch refs/heads/'+branch))?.split('\n')[0]?.slice(9)??null}
 const parentBranch='feature/parent-review'
 const parent=worktree(await cli(['worktree','create','--repo','id:'+entry.id,'--name','Parent review','--branch',parentBranch,'--base-branch','main','--setup','skip','--no-parent','--json']))
 const parentPath=branchPath(parentBranch)
 assert.ok(parent?.instanceId&&parentPath)
 const childBranch='feature/child-review'
 const child=worktree(await cli(['worktree','create','--name','Child review','--branch',childBranch,'--setup','skip','--json'],join(parentPath,'src')))
 const childPath=branchPath(childBranch)
 assert.ok(child?.instanceId&&childPath)
 const selector='path:'+childPath
 const showArgs=['worktree','show','--worktree',selector,'--json']
 const beforeLive=worktree(await cli(showArgs))
 const afterLive=worktree(await candidate(showArgs))
 assert.equal(beforeLive?.workspaceLineage?.parentInstanceId,parent.instanceId)
 assert.deepEqual(afterLive?.parent,beforeLive?.parent)
 assert.equal(afterLive.parent.state,'known');assert.ok(afterLive.parent.address)
 const lookedUp=worktree(await candidate(['worktree','show','--environment',afterLive.parent.address.environment,'--worktree',afterLive.parent.address.worktree,'--json']))
 assert.equal(lookedUp?.instanceId,parent.instanceId)
 record('live-parent-control',{before:beforeLive.parent,after:afterLive.parent,resolvedInstance:lookedUp.instanceId})
 const removed=await cli(['worktree','rm','--worktree','path:'+parentPath,'--delete-branch','--json'])
 assert.equal(removed?.result?.removed,true);assert.equal(existsSync(parentPath),false);assert.equal(existsSync(childPath),true)
 async function compareHistorical(label){
   const before=worktree(await cli(showArgs))
   const after=worktree(await candidate(showArgs))
   assert.equal(before?.parentWorktreeId,null);assert.equal(after?.parentWorktreeId,null)
   assert.equal(before.workspaceLineage.parentInstanceId,parent.instanceId)
   assert.deepEqual(after.workspaceLineage,before.workspaceLineage,'Do not erase historical provenance')
   assert.equal(before.parent.state,'known');assert.ok(before.parent.address)
   assert.equal(after.parent,null,'Historical worktree must not advertise a live parent')
   const text=await candidate(['worktree','show','--worktree',selector],testRepo,true)
   const {stdout:beforeText}=await run('orca-ide',['worktree','show','--worktree',selector],{cwd:testRepo,env,timeout:20000,maxBuffer:1000000});assert.match(beforeText,/^parent:/m);assert.doesNotMatch(text,/^(?:parent:|former parent:)/m)
   record(label,{before:before.parent,after:after.parent,originalParentInstance:parent.instanceId,historicalParentInstance:after.workspaceLineage.parentInstanceId,textLine:null})
   const listedBefore=await cli(['worktree','ps','--json'])
   const listedAfter=await candidate(['worktree','ps','--json'])
   const bRow=listedBefore.result.worktrees.find(w=>w.path===childPath)
   const aRow=listedAfter.result.worktrees.find(w=>w.path===childPath)
   assert.ok(bRow&&aRow)
   record(label+'-ps-control',{beforeParent:bRow.parent,afterParent:aRow.parent,beforeLineage:bRow.workspaceLineage??null,afterLineage:aRow.workspaceLineage??null})
   assert.deepEqual(aRow.parent,bRow.parent,'Ordinary ps summary should not gain or lose a live parent route');assert.deepEqual(aRow.workspaceLineage,bRow.workspaceLineage)
   assert.equal(aRow.parent,null,'Packaged runtime omits historical worktree lineage from ps summaries')
   return before.parent.address
 }
 const removedAddress=await compareHistorical('removed-parent-before-after');assert.equal(worktree(await cli(['worktree','show','--environment',removedAddress.environment,'--worktree',removedAddress.worktree,'--json'],testRepo,true)),null,'Released stale route cannot resolve until path reuse')
 const recreated=worktree(await cli(['worktree','create','--repo','id:'+entry.id,'--name','Parent review','--branch',parentBranch,'--base-branch','main','--setup','skip','--no-parent','--json']))
 assert.equal(branchPath(parentBranch),parentPath);assert.notEqual(recreated.instanceId,parent.instanceId)
 const staleAddress=await compareHistorical('reused-parent-path-before-after')
 const siblingBranch='feature/sibling-review'
 const sibling=worktree(await cli(['worktree','create','--repo','id:'+entry.id,'--name','Sibling review','--branch',siblingBranch,'--setup','skip','--parent-worktree',staleAddress.worktree,'--json']))
 assert.equal(sibling.workspaceLineage.parentInstanceId,recreated.instanceId)
 record('reused-path-impact',{oldInstance:parent.instanceId,newInstance:recreated.instanceId,beforeAdvertisedAddress:staleAddress,beforeFollowAttachedTo:sibling.workspaceLineage.parentInstanceId,afterAdvertisedAddress:null,note:'The patched view no longer offers that address; arbitrary user-supplied path selectors still work by design.'})
 await cli(['worktree','rm','--worktree','path:'+branchPath(siblingBranch),'--delete-branch','--json'])
 await cli(['worktree','rm','--worktree','path:'+parentPath,'--delete-branch','--json'])
 await cli(['worktree','rm','--worktree',selector,'--delete-branch','--json'])
 // Create a normal plain-folder workspace through the packaged desktop's real preload handler,
 // then use the public CLI to attach a Git child. No mock, no state seeding, no agent launch.
 const folderPath=join(root,'plain-folder-parent');mkdirSync(folderPath,{recursive:true})
 const folder=await page.evaluate(async(path)=>{
   const group=await window.api.projectGroups.create({name:'Folder ancestry control'})
   const reply=await window.api.folderWorkspaces.create({projectGroupId:group.id,name:'Folder parent',folderPath:path})
   return {group,folder:reply.folderWorkspace}
 },folderPath)
 assert.ok(folder.folder?.id)
 const folderSelector='folder:'+folder.folder.id
 const folderChildBranch='feature/folder-child'
 const folderChild=worktree(await cli(['worktree','create','--repo','id:'+entry.id,'--name','Folder child control','--branch',folderChildBranch,'--base-branch','main','--setup','skip','--parent-worktree',folderSelector,'--json']))
 const folderChildPath=branchPath(folderChildBranch)
 assert.ok(folderChild?.instanceId&&folderChildPath)
 const fArgs=['worktree','show','--worktree','path:'+folderChildPath,'--json']
 const folderBefore=worktree(await cli(fArgs));const folderAfter=worktree(await candidate(fArgs))
 assert.deepEqual(folderAfter.parent,folderBefore.parent);assert.equal(folderAfter.parent.state,'known');assert.equal(folderAfter.parent.address.worktree,folderSelector)
 const folderViaAddress=worktree(await candidate(['worktree','show','--worktree',folderAfter.parent.address.worktree,'--json']))
 assert.equal(folderViaAddress?.id,folderSelector)
 record('actual-folder-parent-control',{before:folderBefore.parent,after:folderAfter.parent,resolvedId:folderViaAddress.id})
 await cli(['worktree','rm','--worktree','path:'+folderChildPath,'--delete-branch','--json'])
 // Supplemental deterministic control of unchanged cross-store projection using the compiled production module.
 // There is no live paired host here; these are representative contract shapes, not a remote end-to-end claim.
 const requireCompiled=createRequire(patchedCli)
 const {annotateWorkspaces,addressableOfPsRow}=requireCompiled(join(patchedCli,'..','workspaces','workspace-address.js'))
 const historicalKey=beforeLive.workspaceLineage.parentWorkspaceKey;assert.ok(historicalKey.startsWith('worktree:'));const [oldPs]=annotateWorkspaces([addressableOfPsRow({worktreeId:'repo::/child',hostId:'local',parentWorktreeId:null,workspaceLineage:{parentWorkspaceKey:historicalKey}})],{environment:{id:'local',name:'local'}});assert.equal(oldPs.parent,null);record('older-ps-historical-control',{parent:oldPs.parent,kind:'compiled projection control; no live older host'});const crossRow={id:'repo::/child',hostId:'local',parentFolderKey:historicalKey,crossStoreParent:{installationId:'own-store',workspaceKey:'folder:remote-parent'}}
 const [known]=annotateWorkspaces([crossRow],{environment:{id:'remote',name:'Remote'},localInstallationId:'own-store'})
 const [unknown]=annotateWorkspaces([crossRow],{environment:{id:'remote',name:'Remote'},localInstallationId:'other-store'})
 assert.equal(known.parent.state,'known');assert.equal(known.parent.address.environment,'local');assert.equal(known.parent.address.worktree,'folder:remote-parent')
 assert.equal(unknown.parent.state,'unknown-environment');assert.equal(unknown.parent.address,null)
 record('cross-store-projection-control',{known:known.parent,unknown:unknown.parent,kind:'compiled projection control; no live paired host'})
 record('summary',{liveParentControl:true,removedParentBeforeAfter:true,reusedParentBeforeAfter:true,folderParentControl:true,crossStoreProjectionControl:true})
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
