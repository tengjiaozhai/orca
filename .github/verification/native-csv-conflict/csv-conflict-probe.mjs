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
 const decode=()=>JSON.parse(execFileSync('python3',['-c','import csv,json,sys; print(json.dumps(list(csv.reader(open(sys.argv[1],newline="",encoding="utf-8-sig")))))',csv],{env,encoding:'utf8'}))
 const first=[['id','name','note'],['3','Charlie','original, note'],['1','Alice','line one\nline two'],['2','Bob','He said "hi"'],['4','Dave','control']]
 if(!await matchMatrix(first)){record('grid-not-ready',{grid:await matrix(),disk:disk()});await snapshot('04-grid-not-ready');return}
 record('initial-grid',{ok:matches(decode(),first),grid:await matrix()});await snapshot('04-csv-initial')
 async function edit(r,c,expectedOld,newValue){
   await cell(r,c).dblclick()
   const editor=cell(r,c).getByRole('textbox')
   if(await editor.inputValue({timeout:5000})!==expectedOld)throw new Error('Actual grid edit target differed')
   await editor.fill(newValue);await editor.press('Enter')
   return !!await waitFor(async()=>await value(r,c)===newValue,12000)
 }
 const save=()=>page.getByRole('button',{name:'Save',exact:true})
 const normal=first.map(r=>[...r]);normal[1][1]='Charlie normal save'
 const normalTyped=await edit(1,1,'Charlie',normal[1][1])
 if(!normalTyped||disk()!==seedCsv){record('normal-edit-harness-failure',{grid:await matrix(),disk:disk()});return}
 await save().click({timeout:5000})
 const normalOK=!!await waitFor(async()=>matches(decode(),normal),12000)
 const normalBytes=disk()
 record('normal-grid-save-control',{ok:normalOK,rows:decode(),bytes:normalBytes,baseUnchanged:readFileSync(join(testRepo,'table.csv'),'utf8')===seedCsv})
 await snapshot('05-normal-grid-save')
 if(!normalOK)return
 // Edit and commit one grid cell normally, but leave file unsaved. External change concerns another row.
 const dirty=normal.map(r=>[...r]);dirty[2][2]='LOCAL_DRAFT multiline\nsecond draft line'
 const dirtyTyped=await edit(2,2,normal[2][2],dirty[2][2])
 const dirtyOK=dirtyTyped&&await matchMatrix(dirty)&&disk()===normalBytes
 record('unsaved-grid-draft',{ok:dirtyOK,grid:await matrix(),diskRows:decode(),diskBytes:disk()})
 await snapshot('06-unsaved-grid-draft')
 if(!dirtyOK)return
 const expectedExternal=normal.map(r=>[...r]);expectedExternal[3][1]='Bob EXTERNAL_EDIT'
 writeFileSync(join(root,'csv-before-external-backup.csv'),normalBytes)
 // Ordinary independent shell editor changes exactly one other cell; no artificial delay or concurrent write.
 execFileSync('python3',['-c','from pathlib import Path; import sys; p=Path(sys.argv[1]); s=p.read_bytes(); assert s.count(b",Bob,")==1; p.write_bytes(s.replace(b",Bob,",b",Bob EXTERNAL_EDIT,"))',csv],{env})
 const externalBytes=disk()
 writeFileSync(join(root,'csv-external-backup.csv'),externalBytes)
 if(!matches(decode(),expectedExternal))throw new Error('External CSV file edit control failed')
 const banner=page.getByRole('alert').filter({hasText:/changed on disk/i})
 const appeared=!!await waitFor(async()=>await banner.isVisible(),15000)
 const immediately=await matrix()
 record('external-csv-before-save',{watcherAlert:appeared,draftRetained:matches(immediately,dirty),grid:immediately,externalRows:decode(),bytes:disk()})
 await snapshot('07-external-csv-write')
 if(!matches(immediately,dirty)){
   record('candidate-grid-draft-lost-before-save',{grid:immediately,expected:dirty,diskRows:decode()});return
 }
 const saveButton=save()
 const saveAvailable=await saveButton.isVisible().catch(()=>false)&&await saveButton.isEnabled().catch(()=>false)
 if(saveAvailable) await saveButton.click()
 const alertAfter=!!await waitFor(async()=>await banner.isVisible(),12000)
 const conflictModal=page.getByRole('dialog').filter({hasText:/changed|overwrite|conflict/i})
 const hasModal=await conflictModal.isVisible().catch(()=>false)
 const finalRows=decode(),finalGrid=await matrix()
 const diskSafe=disk()===externalBytes&&matches(finalRows,expectedExternal)
 const draftSafe=matches(finalGrid,dirty)
 record('csv-normal-save-conflict',{saveAvailable,diskSafe,draftSafe,alertAfter,hasModal,grid:finalGrid,diskRows:finalRows,diskBytes:disk(),baseUnchanged:readFileSync(join(testRepo,'table.csv'),'utf8')===seedCsv})
 await snapshot('08-csv-save-conflict')
 if(!diskSafe||!draftSafe){
   record('candidate-csv-conflict-loss',{diskSafe,draftSafe,expectedExternal,dirty,finalRows,finalGrid});return
 }
 if(hasModal){
   const cancel=conflictModal.getByRole('button',{name:'Cancel',exact:true})
   if(await cancel.isVisible().catch(()=>false))await cancel.click()
 }
 const compare=page.getByRole('button',{name:'Compare',exact:true})
 if(await compare.isVisible().catch(()=>false)){
   await compare.click()
   const modal=page.getByRole('dialog',{name:/File changed on disk/i})
   if(await waitFor(async()=>await modal.isVisible(),12000)){
     const comparison=async()=>((await modal.locator('.view-line').allTextContents()).join('\n')).replace(/\u00a0/g,' ')
     const both=!!await waitFor(async()=>{const x=await comparison();return x.includes('EXTERNAL_EDIT')&&x.includes('LOCAL_DRAFT')},12000)
     record('csv-conflict-compare',{both,text:await comparison(),diskPreserved:disk()===externalBytes})
     await snapshot('09-csv-compare')
     await page.keyboard.press('Escape')
     const closed=!!await waitFor(async()=>!await modal.isVisible(),7000)
     record('csv-compare-cancel',{closed,diskPreserved:disk()===externalBytes,draftPreserved:await matchMatrix(dirty)})
   }
 }
 record('final-csv-conflict-control',{diskPreserved:disk()===externalBytes,draftPreserved:await matchMatrix(dirty),diskRows:decode(),baseUnchanged:readFileSync(join(testRepo,'table.csv'),'utf8')===seedCsv})
 await snapshot('10-csv-final')
}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}

