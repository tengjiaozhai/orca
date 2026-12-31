import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
import { openSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
const root=resolve(process.env.PROBE_ROOT)
const out=join(root,'artifacts');mkdirSync(out,{recursive:true})
const require=createRequire(join(root,'playwright','package.json'))
const { chromium }=require('playwright-core')
const safeEnvironment=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|LANG|LC_[A-Z_]+|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP|USER|LOGNAME|SHELL|TERM|TMPDIR|CI|GDK_BACKEND)$/.test(key)))
const env={...safeEnvironment,HOME:join(root,'home'),XDG_CONFIG_HOME:join(root,'home','.config'),XDG_CACHE_HOME:join(root,'home','.cache'),XDG_DATA_HOME:join(root,'home','.local','share'),ORCA_USER_DATA_PATH:join(root,'profile'),ORCA_DEV_USER_DATA_PATH:join(root,'profile'),ORCA_BACKGROUND_LAUNCH:'1'}
for(const p of [env.HOME,env.XDG_CONFIG_HOME,env.XDG_CACHE_HOME,env.XDG_DATA_HOME,env.ORCA_USER_DATA_PATH])mkdirSync(p,{recursive:true})
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const records=[]
function record(name,value){const row={name,value};records.push(row);console.log(JSON.stringify(row));writeFileSync(join(out,'observations.json'),JSON.stringify(records,null,2))}
async function waitFor(fn,ms=30000){const end=Date.now()+ms;while(Date.now()<end){const x=await fn().catch(()=>null);if(x)return x;await delay(400)}return null}
let app,browser,page,session
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 record(name,{url:page.url(),text:text.slice(0,3500),controls:controls.slice(0,75)})
 try{const shot=await Promise.race([session.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(8000).then(()=>{throw Error('capture unavailable')})]);const data=Buffer.from(shot.data,'base64');if(data.length>1000){writeFileSync(join(out,name+'.png'),data);record('screenshot',{name,bytes:data.length,width:data.readUInt32BE(16),height:data.readUInt32BE(20)})}}catch(e){
 try{const shot=await Promise.race([session.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false}),delay(8000).then(()=>{throw Error('capture fallback unavailable')})]);const data=Buffer.from(shot.data,'base64');if(data.length>1000){writeFileSync(join(out,name+'.png'),data);record('screenshot',{name,bytes:data.length,width:data.readUInt32BE(16),height:data.readUInt32BE(20),fallback:true})}}catch(f){record('screenshot-unavailable',String(f))}
 }
}
function seedHistoricalFixture(){
 const repoPath=join(root,'fixture-repo')
 mkdirSync(repoPath,{recursive:true})
 writeFileSync(join(repoPath,'README.md'),'# Local QA fixture\n')
 for(const args of [['init','-b','main'],['add','README.md'],['-c','user.name=QA fixture','-c','user.email=qa@example.invalid','commit','-m','Create inert fixture']]){
   const result=spawnSync('git',args,{cwd:repoPath,env,encoding:'utf8'})
   if(result.status!==0)throw Error('Local Git fixture setup failed: '+result.stderr)
 }
 const now=Date.now(),day=86400000,repoId='repo-qa-local',projectId='project-qa-local',setupId='setup-qa-local',workspaceId=repoId+'::'+repoPath,automationId='automation-qa-number-search',name='Fixture daily report'
 const repo={id:repoId,path:repoPath,displayName:'Local QA fixture',badgeColor:'#737373',addedAt:now-3*day}
 const project={id:projectId,displayName:'Local QA fixture',badgeColor:'#737373',sourceRepoIds:[repoId],createdAt:now-3*day,updatedAt:now-3*day}
 const setup={id:setupId,projectId,hostId:'local',repoId,path:repoPath,displayName:'Local QA fixture',setupState:'ready',setupMethod:'imported-existing-folder',createdAt:now-3*day,updatedAt:now-3*day}
 const automation={id:automationId,name,prompt:'Inert historical QA fixture; never execute',precheck:null,agentId:'claude',projectId:repoId,executionTargetType:'local',executionTargetId:'local',schedulerOwner:'local_host_service',workspaceMode:'existing',workspaceId,baseBranch:null,reuseSession:false,timezone:'UTC',rrule:'FREQ=DAILY',dtstart:now-3*day,enabled:false,nextRunAt:now+day,lastRunAt:now-day,missedRunPolicy:'run_once_within_grace',missedRunGraceMinutes:5,createdAt:now-3*day,updatedAt:now}
 const automationRuns=[1,2].map(n=>{
   const at=now-(3-n)*day
   return {id:'qa-run-'+n,automationId,runNumber:n,title:name+' run '+n,scheduledFor:at,scheduledTimezone:'UTC',status:'completed',trigger:'manual',workspaceId,workspaceDisplayName:'Local QA fixture',sessionKind:'terminal',chatSessionId:null,terminalSessionId:'qa-fixture-terminal-'+n,terminalPaneKey:null,terminalPtyId:null,outputSnapshot:{format:'plain_text',content:'Inert seeded historical test output',capturedAt:at+1000,truncated:false},precheckResult:null,usage:null,error:null,startedAt:at,dispatchedAt:at,createdAt:at}
 })
 // Supported old-profile import path, following the repository's profile-state-cutover-fixture and actual createAutomationRun title/number.
 const state={schemaVersion:1,repos:[repo],projects:[project],projectHostSetups:[setup],projectGroups:[],folderWorkspaces:[],sparsePresetsByRepo:{},retiredWorktreeNamesByRepo:{},retiredWorktreeNamesByNamespace:{},worktreeMeta:{},worktreeLineageById:{},workspaceLineageByChildKey:{},settings:{showAutomationsButton:true},ui:{activeView:'terminal'},githubCache:{pr:{},issue:{}},workspaceSessionsByHostId:{},sshTargets:[],sshTargetGenerationCounter:0,deletedSshConfigAliases:[],sshRemotePtyLeases:[],sshPtyConsumerRecoveries:[],migrationUnsupportedPtyEntries:[],legacyPaneKeyAliasEntries:[],automations:[automation],automationRuns,featureInteractionTelemetryBuckets:{}}
 writeFileSync(join(env.ORCA_USER_DATA_PATH,'orca-data.json'),JSON.stringify(state,null,2))
 record('persisted-seed',{automation:{name,enabled:automation.enabled,nextRunAt:automation.nextRunAt},runs:automationRuns.map(r=>({runNumber:r.runNumber,title:r.title,status:r.status,scheduledFor:r.scheduledFor,createdAt:r.createdAt})),source:'profile-state-cutover-fixture / createAutomationRun equivalent inert historical records; not executed'})
}
const rows=()=>page.getByTestId('automation-runs-row')
const search=()=>page.getByRole('textbox',{name:'Search runs',exact:true})
async function dismissLatest(){
 const got=page.getByRole('button',{name:'Got it',exact:true})
 if(await got.count()===1&&await got.isVisible().catch(()=>false)){
   if((await page.locator('body').innerText()).includes('Get the latest models sooner'))await got.click()
 }
}
async function searchRows(query,expectedNumbers,tag){
 await search().fill(query)
 const ready=await waitFor(async()=>{
   const texts=await rows().allTextContents()
   if(texts.length!==expectedNumbers.length)return null
   if(!texts.length){return await page.getByText('No matches in loaded runs',{exact:true}).isVisible()?{texts}:null}
   return expectedNumbers.every(n=>texts.some(x=>x.includes('Run #'+n)))?{texts}:null
 },12000)
 const texts=await rows().allTextContents()
 record('search-result',{query,expectedNumbers,texts,empty:await page.getByText('No matches in loaded runs',{exact:true}).isVisible().catch(()=>false),matched:!!ready})
 if(!ready)throw Error('Unexpected native result for '+query)
 await dismissLatest()
 await snapshot(tag)
}
async function main(){
 seedHistoricalFixture()
 const fd=openSync(join(out,'app.log'),'w')
 const args=[...(process.env.PROBE_APP_ROOT?[process.env.PROBE_APP_ROOT]:[]),'--remote-debugging-port=9222','--remote-debugging-address=127.0.0.1','--user-data-dir='+env.ORCA_USER_DATA_PATH,'--ozone-platform=x11']
 app=spawn(process.env.PROBE_APP,args,{env,cwd:process.env.PROBE_APP_ROOT||root,stdio:['ignore',fd,fd]})
 record('launch',{pid:app.pid,version:process.env.PROBE_VERSION,platform:process.platform,arch:process.arch})
 const ready=await waitFor(async()=>{const response=await fetch('http://127.0.0.1:9222/json/list',{signal:AbortSignal.timeout(1500)});return response.ok&&(await response.json()).some(t=>t.type==='page')},65000)
 if(!ready)throw Error('No native renderer CDP')
 browser=await chromium.connectOverCDP('http://127.0.0.1:9222',{timeout:10000})
 page=await waitFor(async()=>{for(const ctx of browser.contexts())for(const candidate of ctx.pages()){if(/^(file:|app:|orca:)/.test(candidate.url())){const body=await candidate.locator('body').innerText({timeout:1500}).catch(()=>null);if(body&&body.trim())return candidate}}return null},60000)
 if(!page)throw Error('No application renderer')
 await page.setViewportSize({width:1280,height:900})
 session=await page.context().newCDPSession(page)
 await session.send('Accessibility.enable');await session.send('DOM.enable')
 // The initial renderer can load before onboarding arrives. Wait for the real dialog and use its normal dismiss control.
 await delay(5000)
 const modal=page.locator('[data-onboarding-overlay]')
 if(await modal.isVisible().catch(()=>false)){
   const later=page.getByRole('button',{name:'Set up later',exact:true})
   if(await later.isVisible().catch(()=>false))await later.click()
   else await page.keyboard.press('Escape')
   const skip=page.getByRole('button',{name:'Skip',exact:true})
   if(await waitFor(async()=>await skip.isVisible(),3500))await skip.click()
   if(!(await waitFor(async()=>!(await modal.isVisible()),12000)))throw Error('Onboarding did not dismiss')
 }
 const automations=page.getByRole('button',{name:'Automations',exact:true})
 await automations.first().waitFor({state:'visible',timeout:30000})
 await automations.first().click()
 const runs=page.locator('[data-contextual-tour-target="automations-runs"]')
 await runs.waitFor({state:'visible',timeout:30000})
 await runs.click()
 await search().waitFor({state:'visible',timeout:30000})
 const loaded=await waitFor(async()=>{const texts=await rows().allTextContents();return texts.length===2&&texts.some(x=>x.includes('Run #1'))&&texts.some(x=>x.includes('Run #2'))&&texts.every(x=>x.includes('Fixture daily report'))?texts:null},35000)
 record('native-history',{rows:await rows().allTextContents(),loaded:!!loaded,fixtureOnly:true})
 if(!loaded)throw Error('Ordinary UI did not load both persisted historical records')
 await dismissLatest()
 await snapshot('initial-loaded-history')
 const expected=process.env.PROBE_EXPECT_FIXED==='1'
 await searchRows('Run #2',expected?[2]:[],'visible-label-search')
 await searchRows('Run #1',expected?[1]:[],'other-visible-label-control')
 await searchRows('Run 2',[2],'stored-title-control')
 await searchRows('Fixture daily report',[1,2],'automation-name-control')
 await searchRows('',[1,2],'clear-search-control')
 record('summary',{expectedFixed:expected,confirmed:true})
}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page&&session)await snapshot('final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(800);if(app.exitCode===null)app.kill('SIGKILL')}}
