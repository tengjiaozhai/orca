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
const env={...safeEnvironment, PATH:join(root,'py','bin')+':'+safeEnvironment.PATH, HOME:join(root,'home'),XDG_CONFIG_HOME:join(root,'home','.config'),XDG_CACHE_HOME:join(root,'home','.cache'),XDG_DATA_HOME:join(root,'home','.local','share'),ORCA_USER_DATA_PATH:join(root,'profile'),ORCA_BACKGROUND_LAUNCH:'1'}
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
mkdirSync(join(testRepo,'src','clip'),{recursive:true})
mkdirSync(join(testRepo,'tests'),{recursive:true})
writeFileSync(join(testRepo,'src','clip','__init__.py'),'')
writeFileSync(join(testRepo,'src','clip','_native.pyi'),'# STUB_ORCA_TARGET\ndef encode(data: bytes) -> bytes: ...\n')
writeFileSync(join(testRepo,'src','clip','impl.py'),'# IMPLEMENTATION_ORCA_CONTROL\ndef encode(data):\n    return data\n')
writeFileSync(join(testRepo,'renamed.py'),'from clip._native import encode as pack\nencoded = pack(b"Hi")\n')
writeFileSync(join(testRepo,'normal.py'),'from clip.impl import encode as pack\nencoded = pack(b"Hi")\n')
writeFileSync(join(testRepo,'tests','reference.py'),'# UNRELATED_ORCA_FALLBACK\ndef pack(p):\n    return str(p)\n')
record('fixture',{stub:'src/clip/_native.pyi',control:'src/clip/impl.py',sameNamedUnrelated:'tests/reference.py'})
git('add','-A');git('commit','-qm','seed test repository')
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 // Startup screenshots are diagnostic only; the actual notebook control and zero-state screenshots are required.
 const png=await page.screenshot({path:join(out,name+'.png'),timeout:18000}).catch(e=>{record('screenshot-error',{name,error:String(e)});return null})
 if(!/^0[123]-/.test(name)&&(!png||png.length<5000||png.readUInt32BE(16)<800||png.readUInt32BE(20)<600))throw new Error('Editor evidence screenshot missing/undersized: '+name)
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
 if(!status)throw new Error('Actual packaged desktop CLI did not connect')
 record('runtime-status',status)
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry)throw new Error('No exact seeded repo returned by actual CLI')
 await snapshot('03-project-added')
 const created=await cli(['worktree','create','--repo','id:'+entry.id,'--name','native-desktop-probe','--branch','native-desktop-probe','--base-branch','main','--setup','skip','--no-parent','--json'])
 const gitList=git('worktree','list','--porcelain');record('git-worktree-list',gitList)
 const paths=gitList.split('\n').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9))
 const child=paths.find(p=>resolve(p)!==testRepo)
 if(!created?.ok||!child||!existsSync(join(child,'normal.py'))||!existsSync(join(child,'renamed.py')))throw new Error('Expected real second Git worktree missing')
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])

 const activated=await cli(['worktree','activate','--worktree','path:'+child,'--json'])
 if(!activated?.ok)throw new Error('Normal workspace activation failed')

 async function findDefinition(file,target,caseName) {
   const opened=await cli(['file','open',file,'--worktree','path:'+child,'--focus','--json'],child)
   if(!opened?.ok)throw new Error('Actual editor open failed: '+file)
   const editor=page.locator('.monaco-editor:visible').last()
   const lines=editor.locator('.view-line')
   const readLines=async()=>((await lines.allTextContents()).join('\n')).replace(/\u00a0/g,' ')
   if(!await waitFor(async()=>await editor.count()===1&&(await readLines()).includes('encoded = pack'),30000))throw new Error('Actual Python editor did not show aliased call: '+file)
   const match=lines.filter({hasText:/encoded\s*=\s*pack/})
   await match.click()
   await page.keyboard.press('Home')
   for(let i=0;i<11;i++)await page.keyboard.press('ArrowRight')
   await snapshot(caseName+'-before')
   await page.keyboard.press('F12')
   const found=await waitFor(async()=>{
     const content=await readLines()
     if(content.includes('IMPLEMENTATION_ORCA_CONTROL'))return 'implementation'
     if(content.includes('STUB_ORCA_TARGET'))return 'stub'
     if(content.includes('UNRELATED_ORCA_FALLBACK'))return 'unrelated'
     return null
   },20000)
   const body=await page.locator('body').innerText().catch(()=>''), view=await readLines().catch(()=> '')
   record(caseName+'-definition',{result:found,view:view.slice(0,500),body:body.slice(0,1500)})
   await snapshot(caseName+'-after')
   if(found!==target)throw new Error('Unexpected actual definition for '+caseName+': '+found+' expected '+target)
 }
 await findDefinition('normal.py','implementation','04-normal-python-import')
 await findDefinition('renamed.py',process.env.PROBE_EXPECT_STUB==='1'?'stub':'unrelated','05-stub-alias')
 record('native-python-stub-result',{ok:true,expected:process.env.PROBE_EXPECT_STUB==='1'?'stub':'unrelated',normalControl:true})
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
