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

 const local=join(root,'local-agent')
 const locate=(base,name)=>execFileSync('find',[base,'-type','f','-name',name,'-perm','-u+x'],{encoding:'utf8'}).trim().split('\n').filter(Boolean)
 const opBins=locate(join(local,'opencode'),'opencode'),llBins=locate(join(local,'llama'),'llama-server')
 assert.equal(opBins.length,1);assert.equal(llBins.length,1)
 const op=opBins[0],ll=llBins[0];env.PATH=op.slice(0,op.lastIndexOf('/'))+':'+env.PATH
 Object.assign(env,{OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_DEFAULT_PLUGINS:'1',OPENCODE_DISABLE_LSP_DOWNLOAD:'1',OPENCODE_DISABLE_PROJECT_CONFIG:'1'})
 const configDir=join(env.XDG_CONFIG_HOME,'opencode');mkdirSync(configDir,{recursive:true})
 const config={enabled_providers:['local'],model:'local/qwen-local',small_model:'local/qwen-local',autoupdate:false,provider:{local:{npm:'@ai-sdk/openai-compatible',name:'Local only',options:{baseURL:'http://127.0.0.1:11434/v1'},models:{'qwen-local':{name:'Qwen Local',limit:{context:16384,output:256},tool_call:true}}}},permission:{'*':'deny'}}
 writeFileSync(join(configDir,'opencode.json'),JSON.stringify(config));env.OPENCODE_CONFIG=join(configDir,'opencode.json')
 let localModel
 async function localWarmup(){
  const fd=openSync(join(out,'llama-server.log'),'w');localModel=spawn(ll,['-m',join(local,'model.gguf'),'--alias','qwen-local','--host','127.0.0.1','--port','11434','-c','16384','-t','4','-ngl','0','--parallel','1','--jinja'],{cwd:root,env,stdio:['ignore',fd,fd]})
  assert(await waitFor(async()=>{const r=await fetch('http://127.0.0.1:11434/health',{signal:AbortSignal.timeout(1000)});return r.ok},90000),'actual model server not ready')
  const v=execFileSync(op,['--version'],{env,encoding:'utf8'}).trim();assert(v.includes('1.18.31'));record('opencode-version',v)
  const models=execFileSync(op,['models'],{env,encoding:'utf8',timeout:60000}).trim();record('local-model-only',models);assert(models.split(/\r?\n/).some(x=>x.trim()==='local/qwen-local'));assert(!models.split(/\r?\n/).some(x=>/^[^\s/]+\/[^\s]+$/.test(x.trim())&&!x.trim().startsWith('local/')))
  const warm=await run(op,['run','--model','local/qwen-local','Reply LOCAL_WARMUP_739 only. Do not use tools.'],{cwd:testRepo,env,timeout:120000,maxBuffer:1000000});record('real-warmup',warm.stdout);assert(warm.stdout.includes('LOCAL_WARMUP_739'),'actual local model did not answer')
 }
async function main(){
 await localWarmup()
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

 const botName='Verification Local Scheduler'
 const vis=async loc=>await loc.isVisible().catch(()=>false)
 const newDialog=page.getByRole('dialog',{name:'New bot',exact:true})
 const emptyNew=page.getByRole('button',{name:'New bot',exact:true})
 if(await vis(emptyNew))await emptyNew.click();else{
  const newMenu=page.locator('[data-bot-new-menu]:visible').first()
  if(!await vis(newMenu)){record('unsupported-no-bot-create','No actual visible New bot menu; stop');await snapshot('03-bot-controls');return}
  await newMenu.click();const item=page.getByRole('menuitem',{name:'New bot',exact:true});assert(await waitFor(()=>vis(item),10000));await item.click()
 }
 assert(await waitFor(()=>vis(newDialog),15000),'No actual New bot dialog');await newDialog.locator('input[data-bot-dialog-name]').fill(botName)
 const group=newDialog.getByRole('group',{name:'Agent',exact:true});const picker=group.locator('[data-agent-launch-picker-trigger=true]')
 assert(await waitFor(()=>vis(picker),30000),'No ready agent picker');await picker.click()
 const ocTab=page.getByRole('tab',{name:'OpenCode',exact:true});assert(await waitFor(()=>vis(ocTab),20000),'No visible OpenCode agent tab');await ocTab.click()
 const localRow=page.locator('[data-agent-launch-setup] [cmdk-item][data-value="local/qwen-local"]:visible');assert(await waitFor(()=>vis(localRow),30000),'No actual local model row; stop without install')
 await snapshot('04-visible-local-model');await localRow.click()
 if(await vis(page.locator('[data-agent-launch-picker=true]:visible')))await page.keyboard.press('Escape')
 assert((await group.innerText()).includes('Qwen')||((await picker.getAttribute('aria-label'))??'').includes('Qwen'),'Actual picked local model not visible');await snapshot('05-local-model-selected')
 const make=newDialog.getByRole('button',{name:'Create',exact:true});assert(await vis(make));await make.click()
 assert(await waitFor(async()=>!(await vis(newDialog)),30000),'Actual bot create failed')
 const bot=await waitFor(async()=>findMatching(await cli(['bot','list','--json'],testRepo,true),x=>x.name===botName&&x.agent==='opencode'&&typeof x.id==='string'),30000);assert(bot&&!bot.paused);record('actual-native-local-bot',bot)
 const val=x=>x?.result??x
 const list=async()=>{const x=val(await cli(['automations','list','--json'],testRepo,true));assert(Array.isArray(x?.automations));return x.automations}
 const runs=async id=>{const x=val(await cli(['automations','runs','--id',id,'--json'],testRepo,true));return x?.runs??[]}
 const chats=async()=>{const x=val(await cli(['bot','chats','--bot',botName,'--all','--json'],testRepo,true));return x?.chats??[]}
 const markChat=async(marker,after)=> (await chats()).find(c=>c.lastActivityAt>=after&&c.lastAsked?.includes(marker)&&c.lastSaid?.includes(marker))
 const create=async(name,marker,args)=>{const r=val(await cli(['automations','create','--bot',botName,'--name',name,'--runs-in','new','--results-to','none','--agent','opencode','--model','local/qwen-local','--prompt','Reply '+marker+' only. Do not use tools.',...args,'--json']));assert(r?.automation?.id&&r.automation.name===name,'Actual automation not created');return r.automation}
 const convert=async(id,when)=>{const r=val(await cli(['automations','edit',id,'--trigger','none','--once','--by',new Date(when).toISOString(),'--json']));assert(r?.automation?.id===id);assert.equal(r.automation.once?.by,when);return r.automation}
 const now=Date.now(),minute=new Date(now+120000).getUTCMinutes()
 const repeat=await create('Repeat','REPEAT_NATIVE_731',['--trigger',minute+' * * * *','--timezone','UTC'])
 const prior=await waitFor(async()=> (await runs(repeat.id)).find(r=>r.trigger==='scheduled'&&r.status==='completed'),260000);assert(prior,'No successful real scheduled repeat')
 const priorChat=await waitFor(()=>markChat('REPEAT_NATIVE_731',now),45000);assert(priorChat,'No actual response marker from scheduled repeat');record('real-completed-repeat',{run:prior,chat:priorChat})
 assert(!(await runs(repeat.id)).some(r=>['pending','dispatching','dispatched'].includes(r.status)),'Another repeat still running')
 const t=Date.now(),due=t+180000,freshDue=due+60000,neverDue=due+120000
 const fresh=await create('FreshOnce','FRESH_NATIVE_732',['--once','--by',new Date(freshDue).toISOString()])
 const future=new Date(t+12*3600000).toISOString().slice(11,16)
 const never=await create('NeverRun','NEVER_NATIVE_733',['--trigger','daily','--time',future,'--timezone','UTC']);assert(!(await runs(never.id)).length);await convert(never.id,neverDue);await convert(repeat.id,due)
 const observations=[];let premature=false
 while(Date.now()<due-1000){const at=Date.now(),aa=await list();const ids=aa.map(x=>x.id);observations.push({at,repeat:ids.includes(repeat.id),fresh:ids.includes(fresh.id),never:ids.includes(never.id)});if(!ids.includes(repeat.id)){premature=true;assert(ids.includes(fresh.id)&&ids.includes(never.id),'Fresh/never controls also absent');break}await delay(3000)}
 record('before-deadline',{due,freshDue,neverDue,premature,observations})
 const newRepeat=await waitFor(async()=>{const chat=await markChat('REPEAT_NATIVE_731',due-1000);return chat&&chat.id!==priorChat.id?chat:null},Math.max(1000,due+90000-Date.now()))
 const newFresh=await waitFor(()=>markChat('FRESH_NATIVE_732',freshDue-1000),Math.max(1000,freshDue+90000-Date.now()))
 const newNever=await waitFor(()=>markChat('NEVER_NATIVE_733',neverDue-1000),Math.max(1000,neverDue+90000-Date.now()))
 record('real-wait-outcomes',{premature,newRepeat,newFresh,newNever,at:Date.now(),remaining:await list()});await snapshot('06-wait-outcomes')
 assert(newFresh&&newNever,'Normal genuine local controls failed, no defect claim')
 record('verified-native-outcome',premature&&!newRepeat?'EARLY_DELETION_REPRODUCED':!premature&&newRepeat?'NORMAL_CONVERTED_RUN':'INCONCLUSIVE')
}

try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}localModel?.kill('SIGTERM')}
