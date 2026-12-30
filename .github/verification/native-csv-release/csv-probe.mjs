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
const seedCsv='id,name,note\n3,Charlie,"original, note"\n1,Alice,"line one\nline two"\n2,Bob,"He said ""hi"""\n4,Dave,control\n'
writeFileSync(join(testRepo,'table.csv'),seedCsv)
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


 const csv=join(child,'table.csv')
 const disk=()=>readFileSync(csv,'utf8')
 const explorer=page.getByRole('button',{name:/Explorer/i}).first()
 const row=page.locator('[data-file-explorer-row]').filter({has:page.getByText('table.csv',{exact:true})}).first()
 if(!await row.isVisible().catch(()=>false)){
   if(!await explorer.isVisible().catch(()=>false))throw new Error('No visible Explorer activity')
   await explorer.click()
 }
 if(!await waitFor(async()=>await row.isVisible(),25000))throw new Error('No visible table.csv row')
 await row.dblclick()
 const cell=(r,c)=>page.locator('[data-csv-row="'+r+'"][data-csv-column="'+c+'"]:visible')
 const value=(r,c)=>cell(r,c).getAttribute('title',{timeout:3000}).catch(()=>null)
 async function matrix(n=5,m=3){return Promise.all(Array.from({length:n},(_,i)=>Promise.all(Array.from({length:m},(_,j)=>value(i,j)))))}
 const matches=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
 async function matchMatrix(expected){return !!await waitFor(async()=>matches(await matrix(expected.length,expected[0].length),expected),15000)}
 const first=[['id','name','note'],['3','Charlie','original, note'],['1','Alice','line one\nline two'],['2','Bob','He said "hi"'],['4','Dave','control']]
 if(!await matchMatrix(first)){record('grid-not-ready',{grid:await matrix(),disk:disk()});await snapshot('04-grid-not-ready');return}
 record('loaded-real-csv',{ok:disk()===seedCsv,matrix:await matrix(),disk:disk()})
 await snapshot('04-csv-original')
 async function paste(r,c,text){
   // Ordinary system clipboard, populated by native xclip inside the isolated display.
   execFileSync('xclip',['-selection','clipboard','-i'],{input:text,env,stdio:['pipe','ignore','ignore'],timeout:5000})
   const observed=execFileSync('xclip',['-selection','clipboard','-o'],{env,encoding:'utf8',timeout:5000})
   if(observed!==text)throw new Error('Native clipboard seeding failed')
   await cell(r,c).click()
   const button=page.getByRole('button',{name:'Paste',exact:true})
   await button.click({timeout:5000})
 }
 async function menu(button,label){
   await page.getByRole('button',{name:button,exact:true}).click()
   await page.getByRole('menuitem',{name:label}).click()
 }
 const pasted=[['id','name','note'],['3','Carla','fresh, "quote"'],['1','Alicia','new line 1\nnew line 2'],['2','Bob','He said "hi"'],['4','Dave','control']]
 await paste(1,1,'Carla\t"fresh, ""quote"""\nAlicia\t"new line 1\nnew line 2"')
 const pasteOK=await matchMatrix(pasted)
 record('multi-cell-native-paste',{ok:pasteOK,matrix:await matrix(),disk:disk()})
 await snapshot('05-multi-cell-paste')
 if(!pasteOK)return
 // Sort is explicitly inspection-only. Edit the real visible ID 1 row, then restore original order.
 await cell(1,0).click()
 await menu('Sort','Sort selected column ascending')
 const sorted=[pasted[0],pasted[2],pasted[3],pasted[1],pasted[4]]
 if(!await matchMatrix(sorted)){record('sort-result',{ok:false,matrix:await matrix()});await snapshot('06-sort-failed');return}
 record('sort-inspection',{ok:true,matrix:await matrix(),diskUnchanged:disk()===seedCsv})
 await cell(1,1).dblclick()
 const editor=cell(1,1).getByRole('textbox')
 if(await editor.inputValue({timeout:5000})!=='Alicia')throw new Error('Unexpected sorted row editing target')
 await editor.fill('Alicia edited');await editor.press('Enter')
 sorted[1]=['1','Alicia edited','new line 1\nnew line 2']
 if(!await matchMatrix(sorted)){record('sorted-edit-result',{ok:false,matrix:await matrix()});await snapshot('07-sort-edit-failed');return}
 await menu('Sort','Original row order')
 const edited=[pasted[0],pasted[1],sorted[1],pasted[3],pasted[4]]
 const editOK=await matchMatrix(edited)
 record('sorted-edit-original-order',{ok:editOK,matrix:await matrix()})
 if(!editOK)return
 await cell(3,0).click()
 await menu('Rows','Insert row below')
 const withBlank=[...edited.slice(0,4),['','',''],edited[4]]
 if(!await matchMatrix(withBlank)){record('row-insert-result',{ok:false,matrix:await matrix(6)});await snapshot('08-insert-failed');return}
 await paste(4,0,'5\tEve\t"extra, row"')
 const finalRows=[...edited.slice(0,4),['5','Eve','extra, row'],edited[4]]
 const insertOK=await matchMatrix(finalRows)
 record('row-insert-and-paste',{ok:insertOK,matrix:await matrix(6)})
 await snapshot('09-final-grid')
 if(!insertOK)return
 // Validate CSV semantics with the independent Python csv standard library, not Orca's own parser.
 const decode=()=>JSON.parse(execFileSync('python3',['-c','import csv,json,sys; print(json.dumps(list(csv.reader(open(sys.argv[1],newline="",encoding="utf-8-sig")))))',csv],{env,encoding:'utf8'}))
 await page.getByRole('button',{name:'Save',exact:true}).click({timeout:5000})
 const saveOK=!!await waitFor(async()=>matches(decode(),finalRows),15000)
 record('saved-actual-disk',{ok:saveOK,rows:decode(),disk:disk(),baseUnchanged:readFileSync(join(testRepo,'table.csv'),'utf8')===seedCsv})
 await snapshot('10-saved')
 if(!saveOK)return
 const tab=page.locator('[data-tab-id]').filter({has:page.getByText('table.csv',{exact:true})}).first()
 if(!await tab.isVisible()){record('reopen-not-run','No visible matching editor tab');return}
 await tab.hover();await tab.getByRole('button',{name:'Close tab',exact:true}).click()
 if(!await waitFor(async()=>!await cell(0,0).isVisible(),12000)){record('reopen-not-run','Grid remained mounted after close');return}
 await row.dblclick()
 const reopenOK=await matchMatrix(finalRows)
 record('reopen-actual-grid',{ok:reopenOK,matrix:await matrix(6),disk:disk()})
 await snapshot('11-reopened')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

