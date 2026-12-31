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

const fixtures={
 'src/app.ts':'const endpoint = "production"\n',
 'src/app.test.ts':'const endpoint = "test"\n',
 'src/other.ts':'const endpointName = "other"\n// endpoint is a setting\n',
 'src/case.ts':'const Endpoint = "case"\n',
 'docs/guide.md':'endpoint = sample\n'
}
for(const [name,value] of Object.entries(fixtures)){const path=join(testRepo,name);mkdirSync(resolve(path,'..'),{recursive:true});writeFileSync(path,value)}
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



 const opened=await cli(['file','open','probe.txt','--worktree','path:'+child,'--focus','--json'],child)
 if(!opened?.ok)throw new Error('Actual editor open failed')

 const folder=page.locator('[data-file-explorer-row]').filter({has:page.getByText('src',{exact:true})}).first()
 if(!await waitFor(async()=>await folder.isVisible().catch(()=>false),15000))throw new Error('Actual Explorer folder unavailable')
 await folder.click({button:'right',timeout:5000})
 const menu=page.getByRole('menuitem',{name:/^Find in Folder/}).first()
 if(!await waitFor(async()=>await menu.isVisible().catch(()=>false),8000))throw new Error('Actual Find in Folder menu unavailable')
 await menu.click()
 const input=page.locator('[data-file-search-input]:visible').first()
 if(!await waitFor(async()=>await input.isVisible(),10000))throw new Error('Actual file search field not established')
 await input.fill('endpoint')
 const include=page.getByPlaceholder('e.g. *.ts, src/**'),exclude=page.getByPlaceholder('e.g. *.min.js, dist/**')
 if(!await include.isVisible().catch(()=>false)){
 const toggle=page.getByRole('button',{name:/^Toggle search details/}).first()
 if(!await toggle.isVisible().catch(()=>false))throw new Error('Actual search filter toggle unavailable')
 await toggle.click()
 }
 if(!await waitFor(async()=>await include.isVisible()&&await exclude.isVisible(),8000))throw new Error('Actual filter inputs unavailable')
 await include.fill('*.ts')
 await exclude.fill('*.test.ts')
 const regex=page.getByRole('button',{name:'Use Regular Expression',exact:true}),caseButton=page.getByRole('button',{name:'Match Case',exact:true})
 if(await regex.getAttribute('aria-pressed')!=='true')await regex.click()
 if(await caseButton.getAttribute('aria-pressed')!=='true')await caseButton.click()
 await input.fill('endpoint(?=\\s*=)')
 const searchText=page.locator('[data-combined-search-search-text]:visible')
 async function executeSearch(){if(await waitFor(async()=>await searchText.isVisible(),3000))await searchText.click();else await input.press('Control+Enter')}
 await executeSearch()
 const options=page.locator('[role=option]:visible')
 const titled=async()=>await options.evaluateAll(xs=>xs.map(x=>({title:x.getAttribute('title'),aria:x.getAttribute('aria-label'),text:x.innerText})))
 const fileTitle=(p)=>page.locator('[role=option][title="'+p+'"]:visible')
 if(!await waitFor(async()=>await fileTitle('src/app.ts').count()===1,25000)){await snapshot('04-regex-search-observation');throw new Error('Actual regex result not observed; inspect UI evidence')}
 const result=await titled();record('actual-include-exclude-regex-results',result)
 if(result.some(x=>x.title?.startsWith('src/app.test.ts')||x.title?.startsWith('src/case.ts')||x.title?.startsWith('src/other.ts')||x.title?.startsWith('docs/')))throw new Error('Actual regex filters returned unintended results')
 await snapshot('04-regex-and-filters-result')
 await exclude.fill('')
 await input.click()
 await executeSearch()
 if(!await waitFor(async()=>await fileTitle('src/app.test.ts').count()===1&&await fileTitle('src/app.ts').count()===1,25000)){await snapshot('05-exclude-cleared-observation');throw new Error('Clearing exclude filter did not produce expected test result')}
 const cleared=await titled();record('actual-cleared-exclusion-results',cleared)
 if(cleared.some(x=>x.title?.startsWith('src/case.ts')||x.title?.startsWith('src/other.ts')||x.title?.startsWith('docs/')))throw new Error('Unexpected results after clearing exclude')
 await snapshot('05-removed-exclude-control')
 for(const [name,value] of Object.entries(fixtures))if(readFileSync(join(child,name),'utf8')!==value||readFileSync(join(testRepo,name),'utf8')!==value)throw new Error('Unexpected fixture mutation')
 record('native-text-search-regex-filters',{ok:true,lookahead:true,caseSensitive:true,includeType:true,excludeTests:true,clearExclude:true,fixturesUnchanged:true})

}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

