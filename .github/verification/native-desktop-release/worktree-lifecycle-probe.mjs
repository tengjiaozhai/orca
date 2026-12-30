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
 if(!status){record('runtime-not-ready','The actual packaged desktop CLI could not connect to the isolated desktop runtime.');return}
 record('runtime-status',status)
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry){record('project-not-created','No exact seeded repo returned by actual CLI.');return}
 await snapshot('03-project-added')

 // Normal lifecycle: create parent from a registered Git project, infer its child from nested cwd,
 // set metadata, detach and reconnect lineage, then remove a clean parent and protect a dirty child.
 const baseSha=git('rev-parse','HEAD')
 git('tag','-a','v1.0.0','-m','Release 1.0')
 writeFileSync(join(testRepo,'after-release.txt'),'a later main commit\n')
 git('add','after-release.txt');git('commit','-qm','main moves past the release')
 const mainSha=git('rev-parse','HEAD')
 record('fixture-commits',{baseSha,mainSha})
 function branchWorktree(branch){
   const rows=git('worktree','list','--porcelain').split(/\n\n/)
   const match=rows.find(row=>row.split('\n').includes('branch refs/heads/'+branch))
   return match?.split('\n')[0]?.slice(9)??null
 }
 function worktree(reply){return reply?.result?.worktree??null}
 function verifyGitPath(path){if(!path||!existsSync(join(path,'probe.txt')))throw Error('Actual Git worktree path missing: '+path);return path}
 const parentBranch='feature/parent-review'
 const parentReply=await cli(['worktree','create','--repo','id:'+entry.id,'--name','Parent review','--branch',parentBranch,'--base-branch','main','--setup','skip','--no-parent','--json'])
 if(!parentReply)throw Error('Parent workspace create failed')
 const parentPath=verifyGitPath(branchWorktree(parentBranch))
 const parentShow=worktree(await cli(['worktree','show','--worktree','path:'+parentPath,'--json']))
 if(!parentShow)throw Error('Parent workspace missing from Orca')
 const nestedCurrent=worktree(await cli(['worktree','current','--json'],join(parentPath,'src')))
 record('parent-current-control',{expectedId:parentShow.id,expectedPath:parentPath,actualId:nestedCurrent?.id,actualPath:nestedCurrent?.path,match:nestedCurrent?.id===parentShow.id})
 const childBranch='feature/child-review'
 const childReply=await cli(['worktree','create','--name','Child review','--branch',childBranch,'--setup','skip','--json'],join(parentPath,'src'))
 if(!childReply)throw Error('Normal nested-cwd worktree create failed')
 const childPath=verifyGitPath(branchWorktree(childBranch))
 const childSelector='path:'+childPath
 const childShow=worktree(await cli(['worktree','show','--worktree',childSelector,'--json']))
 record('initial-child-lineage',{parentId:parentShow.id,parentPath,childPath,child:childShow})
 const liveParentAddress=childShow?.parent?.address
 const liveParentViaAddress=liveParentAddress?worktree(await cli(['worktree','show','--environment',liveParentAddress.environment,'--worktree',liveParentAddress.worktree,'--json'])):null
 record('live-parent-address-control',{address:liveParentAddress,expectedParentInstance:parentShow.instanceId,actualParentInstance:liveParentViaAddress?.instanceId,match:liveParentViaAddress?.instanceId===parentShow.instanceId})

 await cli(['worktree','set','--worktree','path:'+parentPath,'--display-name','Parent review renamed','--comment','ready for review','--workspace-status','in-review','--unread','--json'])
 const renamed=worktree(await cli(['worktree','show','--worktree','path:'+parentPath,'--json']))
 record('parent-metadata-control',{renamed})
 await cli(['worktree','set','--worktree',childSelector,'--no-parent','--json'])
 const detached=worktree(await cli(['worktree','show','--worktree',childSelector,'--json']))
 record('detached-lineage',{detached})
 await cli(['worktree','set','--worktree',childSelector,'--parent-worktree','path:'+parentPath,'--json'])
 const reattached=worktree(await cli(['worktree','show','--worktree',childSelector,'--json']))
 record('reattached-lineage',{reattached})
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])
 await snapshot('03-lifecycle-parent-and-child')
 // Clean parent deletion from the independent main checkout. Child is its own Git worktree.
 const removedParent=await cli(['worktree','rm','--worktree','path:'+parentPath,'--delete-branch','--json'])
 const childAfterParentRemoval=worktree(await cli(['worktree','show','--worktree',childSelector,'--json']))
 record('after-parent-removal',{removedParent,parentStillExists:existsSync(parentPath),childStillExists:existsSync(childPath),child:childAfterParentRemoval,git:git('worktree','list','--porcelain')})
 // Read the historical parent route that the live child's actual JSON offers.
 const historicAddress=childAfterParentRemoval?.parent?.address
 const lookupAfterDelete=historicAddress?worktree(await cli(['worktree','show','--environment',historicAddress.environment,'--worktree',historicAddress.worktree,'--json'])):null
 record('historical-parent-route',{address:historicAddress,lookupAfterDelete:lookupAfterDelete?.instanceId??null,originalParent:parentShow.instanceId,childParentInstance:childAfterParentRemoval?.workspaceLineage?.parentInstanceId})
 // A normal next review workspace may reuse the same descriptive task name and branch after the old one was removed.
 const recreatedReply=await cli(['worktree','create','--repo','id:'+entry.id,'--name','Parent review','--branch',parentBranch,'--base-branch','main','--setup','skip','--no-parent','--json'])
 const recreatedPath=branchWorktree(parentBranch)
 const recreated=worktree(recreatedReply)
 const childAfterReuse=worktree(await cli(['worktree','show','--worktree',childSelector,'--json']))
 const reuseAddress=childAfterReuse?.parent?.address
 const lookupAfterReuse=reuseAddress?worktree(await cli(['worktree','show','--environment',reuseAddress.environment,'--worktree',reuseAddress.worktree,'--json'])):null
 record('parent-name-reuse',{samePath:recreatedPath===parentPath,oldInstance:parentShow.instanceId,newInstance:recreated?.instanceId,childHistoricalParent:childAfterReuse?.workspaceLineage?.parentInstanceId,childLiveParentId:childAfterReuse?.parentWorktreeId,advertisedAddress:reuseAddress,lookupInstance:lookupAfterReuse?.instanceId??null})
 // Start a sibling using the copyable parent route Orca reports for the existing child.
 // This is a disposable worktree and no agent is launched. Compare recorded instance with original lineage.
 if(recreated&&recreatedPath===parentPath&&recreated.instanceId!==parentShow.instanceId&&reuseAddress){
   const siblingBranch='feature/sibling-review'
   const siblingReply=await cli(['worktree','create','--repo','id:'+entry.id,'--name','Sibling review','--branch',siblingBranch,'--setup','skip','--parent-worktree',reuseAddress.worktree,'--json'])
   const siblingPath=branchWorktree(siblingBranch)
   const sibling=worktree(siblingReply)
   record('follow-advertised-parent-as-sibling',{advertisedAddress:reuseAddress,originalParentInstance:parentShow.instanceId,newParentInstance:recreated.instanceId,childHistoricalParentInstance:childAfterReuse?.workspaceLineage?.parentInstanceId,siblingParentInstance:sibling?.workspaceLineage?.parentInstanceId,created:!!sibling,attachedToRecreated:sibling?.workspaceLineage?.parentInstanceId===recreated.instanceId})
   if(siblingPath)await cli(['worktree','rm','--worktree','path:'+siblingPath,'--delete-branch','--json'])
 }
 if(recreatedPath)await cli(['worktree','rm','--worktree','path:'+recreatedPath,'--delete-branch','--json'])

 // Dirty child must not be deleted by a normal non-force remove.
 const protectedText='local unsaved-to-git work\n'
 writeFileSync(join(childPath,'probe.txt'),protectedText)
 const dirtyBefore=readFileSync(join(childPath,'probe.txt'),'utf8')
 const dirtyRemove=await cli(['worktree','rm','--worktree',childSelector,'--delete-branch','--json'])
 const dirtyAfter=existsSync(join(childPath,'probe.txt'))?readFileSync(join(childPath,'probe.txt'),'utf8'):null
 record('dirty-removal-control',{dirtyRemove,childExists:existsSync(childPath),contentPreserved:dirtyAfter===dirtyBefore,git:git('worktree','list','--porcelain')})
 if(!existsSync(childPath))throw Error('Normal dirty remove unexpectedly removed the child checkout')
 writeFileSync(join(childPath,'probe.txt'),'baseline line\n')
 const cleanRemove=await cli(['worktree','rm','--worktree',childSelector,'--delete-branch','--json'])
 record('clean-removal-control',{cleanRemove,childExists:existsSync(childPath),git:git('worktree','list','--porcelain')})
 // Normal release-maintenance workflow: store an existing annotated release tag as project default,
 // create the hotfix without specifying a base, and compare the checkout to the actual tag commit.
 const defaultReply=await cli(['repo','set-base-ref','--repo','id:'+entry.id,'--ref','refs/tags/v1.0.0','--json'])
 const hotfixBranch='hotfix/release-1'
 const hotfixReply=await cli(['worktree','create','--repo','id:'+entry.id,'--name','Release hotfix','--branch',hotfixBranch,'--setup','skip','--no-parent','--json'])
 const hotfixPath=branchWorktree(hotfixBranch)
 const hotfixSha=hotfixPath?execFileSync('git',['rev-parse','HEAD'],{cwd:hotfixPath,env,encoding:'utf8'}).trim():null
 record('release-tag-default-base',{defaultReply,hotfixReply,hotfixPath,expectedTagCommit:baseSha,actualHead:hotfixSha,mainCommit:mainSha,tagBaseCorrect:hotfixSha===baseSha,containsPostReleaseFile:hotfixPath?existsSync(join(hotfixPath,'after-release.txt')):null})
 if(hotfixPath)await cli(['worktree','rm','--worktree','path:'+hotfixPath,'--delete-branch','--json'])
 await snapshot('04-lifecycle-finished')
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
