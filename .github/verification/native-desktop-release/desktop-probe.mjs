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
 const created=await cli(['worktree','create','--repo','id:'+entry.id,'--name','native-desktop-probe','--branch','native-desktop-probe','--base-branch','main','--setup','skip','--no-parent','--json'])
 const gitList=git('worktree','list','--porcelain');record('git-worktree-list',gitList)
 const paths=gitList.split('\n').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9))
 const child=paths.find(p=>resolve(p)!==testRepo)
 if(!created||!child||!existsSync(join(child,'probe.txt'))){record('workspace-not-created','Expected real second Git worktree missing.');return}
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])
 // The UI is activated via a normal public CLI command, in a fully isolated CI display.
 await cli(['worktree','activate','--worktree','path:'+child,'--json'])

 const dismiss=page.getByRole('button',{name:'Dismiss update',exact:true})
 if(await dismiss.isVisible().catch(()=>false))await dismiss.click()
 const selector='path:'+child
 const handleOf=v=>findMatching(v,x=>typeof x.handle==='string'&&x.handle.startsWith('term_'))?.handle??null
 const send=async(handle,cmd)=>cli(['terminal','send','--terminal',handle,'--text',cmd,'--enter','--json'],child)
 const a=handleOf(await cli(['terminal','create','--worktree',selector,'--title','File link verification','--focus','--json'],child))
 if(!a){record('probe-skipped','Terminal not created');return}
 await waitFor(async()=>{const p=await cli(['terminal','read','--terminal',a,'--json'],child,true);return findMatching(p,x=>Array.isArray(x.tail))?.tail?.some(l=>l.trim().length>0)},20000)
 mkdirSync(join(child,'nested'),{recursive:true})
 writeFileSync(join(child,'probe.txt'),'ROOT_WORKTREE_MARKER\nroot second line\n')
 writeFileSync(join(child,'nested','probe.txt'),'NESTED_WORKTREE_MARKER\nnested second line\n')
 async function findVisibleRow(label){
   return page.evaluate(label=>{
     const terminals=[...document.querySelectorAll('.xterm')].filter(t=>t.getBoundingClientRect().width>0&&t.getBoundingClientRect().height>0)
     const info=[]
     for(const t of terminals){
       const screen=t.querySelector('.xterm-screen'), box=screen?.getBoundingClientRect()
       if(!box||!box.width||!box.height)continue;
       for(const type of ['.xterm-rows > div','.xterm-accessibility-tree > div']){
         const rows=[...t.querySelectorAll(type)]
         const texts=rows.map(r=>r.textContent?.trim()??'')
         const i=texts.findIndex(x=>x===label)
         info.push({type,count:rows.length,tail:texts.slice(-8),screen:{x:box.x,y:box.y,width:box.width,height:box.height}})
         if(i>=0){const r=rows[i].getBoundingClientRect();const y=r.height>0&&r.top>=box.top-2&&r.bottom<=box.bottom+2?r.top+r.height/2:box.y+(i+0.5)*box.height/rows.length
           if(y>=box.top&&y<=box.bottom)return {x:box.x+15,y,type,index:i,label,info}
         }
       }
     }
     return {info}
   },label)
 }
 async function clickFile(label,expected,expectedDirectory){
   const row=await waitFor(async()=>{const v=await findVisibleRow(label);return v.x!=null?v:null},20000)
   record('terminal-link-row-'+label,row??await findVisibleRow(label))
   if(!row){record('probe-skipped','Actual visible terminal row could not be located, no navigation result claimed');return null}
   await page.mouse.move(row.x,row.y)
   // Wait for hover's async file-existence lookup to complete naturally; no forced scheduling.
   const hover=await waitFor(async()=>page.evaluate(({x,y})=>{const hit=document.elementFromPoint(x,y);return hit?{cursor:getComputedStyle(hit).cursor,tag:hit.tagName,classes:hit.className?.toString()}:null},row),4000)
   record('terminal-link-hover-'+label,hover)
   await delay(750)
   await page.keyboard.down('Control')
   try{await page.mouse.click(row.x,row.y)}finally{await page.keyboard.up('Control')}
   const readEditor=async()=>page.evaluate(()=>{
      const editor=[...document.querySelectorAll('.monaco-editor,.cm-editor')].filter(e=>e.getBoundingClientRect().width&&e.getBoundingClientRect().height)
      const strings=editor.map(e=>({text:e.innerText,view:e.querySelector('.view-lines,.cm-content')?.textContent??'',aria:e.getAttribute('aria-label')}))
      const body=document.body.innerText
      const tabs=[...document.querySelectorAll('[role=tab], [data-editor-tab-id], [data-tab-id], [title]')].filter(e=>e.getBoundingClientRect().width&&e.getBoundingClientRect().height).map(e=>({title:e.getAttribute('title'),role:e.getAttribute('role'),selected:e.getAttribute('aria-selected'),text:e.innerText?.slice(0,160)})).filter(e=>e.title?.includes('probe.txt')||e.text?.includes('probe.txt'))
      return {strings,body:body.slice(-4000),tabs}
   })
   const editor=await waitFor(async()=>{const v=await readEditor();return JSON.stringify(v.strings).includes(expected)||v.body.includes(expectedDirectory+'/\nprobe.txt')?v:null},18000)??await readEditor()
   await delay(1000)
   const settled=await readEditor()
   const result={expected,expectedDirectory,editor,settled,body:(await page.locator('body').innerText()).slice(-4000)}
   record('terminal-link-result-'+label,result)
   return result
 }
 await send(a,"printf '%s:%s\\n' probe.txt 1")
 const control=await clickFile('probe.txt:1','ROOT_WORKTREE_MARKER',child)
 if(!control||!JSON.stringify(control.settled.strings).includes('ROOT_WORKTREE_MARKER')&&!control.settled.body.includes(child+'/\nprobe.txt')){record('probe-skipped','Root control did not verify file navigation');return}
 // Reactivate the same actual shell. Normal cd and prompt output, no fabricated OSC or state mutation.
 await cli(['terminal','switch','--terminal',a,'--json'],child)
 await send(a,"cd nested; pwd")
 const pwd=await waitFor(async()=>{const p=await cli(['terminal','read','--terminal',a,'--json'],child,true);const lines=findMatching(p,x=>Array.isArray(x.tail))?.tail??[];return lines.some(l=>l.trim()===join(child,'nested'))?lines:null},15000)
 record('actual-shell-cwd',pwd)
 if(!pwd){record('probe-skipped','Normal cd was not confirmed via actual shell pwd');return}
 await send(a,"printf '%s:%s\\n' probe.txt 2")
 const nested=await clickFile('probe.txt:2','NESTED_WORKTREE_MARKER',join(child,'nested'))
 if(nested&&(JSON.stringify(nested.settled.strings).includes('NESTED_WORKTREE_MARKER')||nested.settled.body.includes(join(child,'nested')+'/\nprobe.txt')))record('terminal-file-link-result','Nested relative-file navigation correct')
 else if(nested)record('potential-relative-cwd-navigation','Link click did not display expected nested content; inspect editor route, root control, and main source before issue.')

}
try{await main()}catch(e){record('failure',String(e.stack??e));process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
