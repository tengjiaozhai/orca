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
const testRepo=join(root,'git-project');mkdirSync(testRepo,{recursive:true})
const markdownContent='# Market list\n\n|   |   |\n| --- | --- |\n| Apple | Green |\n|   |   |\n'
const markdownPath=join(testRepo,'market.md');
writeFileSync(markdownPath,markdownContent);
const git=(...args)=>execFileSync('git',args,{cwd:testRepo,env,encoding:'utf8'}).trim()
git('init','-qb','main');git('config','user.name','Desktop Test');git('config','user.email','desktop-test@example.invalid');
git('add','market.md');git('commit','-qm','seed ordinary markdown table');
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 record(name,{url:page.url(),text:text.slice(0,2500),controls:controls.slice(0,120)})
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

 const shot=async(name)=>{
    let session;
    try{
      session=await Promise.race([browser.contexts()[0].newCDPSession(page),delay(5000).then(()=>{throw Error('renderer capture session timeout')})]);
      const r=await Promise.race([session.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(5000).then(()=>{throw Error('renderer screenshot timeout')})]);
      const bytes=Buffer.from(r.data,'base64');
      if(bytes.length<5000)throw Error('renderer screenshot suspiciously small: '+bytes.length);
      writeFileSync(join(out,name+'.png'),bytes);
      record('native-screenshot',{name,bytes:bytes.length,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)});
    }catch(e){record('screenshot unavailable',{name,reason:String(e)})}
    finally{if(session)await Promise.race([session.detach().catch(()=>{}),delay(1000)])}
 }



 const status=await waitFor(async()=>cli(['status','--json'],testRepo,true),25000)
 if(!status)throw Error('Isolated desktop runtime not ready')
 const added=await cli(['repo','add','--path',testRepo,'--kind','git','--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry)throw Error('Disposable Git project not registered')
 await cli(['worktree','activate','--worktree','path:'+testRepo,'--json'])
 const later=page.getByRole('button',{name:'Set up later',exact:true})
 if(await waitFor(async()=>await later.isVisible(),18000)){
   await later.click()
   await page.locator('[data-onboarding-overlay]').waitFor({state:'hidden',timeout:15000})
   record('onboarding','Set up later selected')
 }
 const opened=await cli(['file','open','market.md','--worktree','path:'+testRepo,'--focus','--json'])
 if(!opened?.ok)throw Error('Normal Markdown file open failed')
 const editor=page.locator('.ProseMirror[contenteditable="true"]:visible').filter({has:page.locator('table')});
 await editor.waitFor({state:'visible',timeout:20000})
 const table=editor.locator('table');
 const rows=table.locator('tr');
 const initial=await rows.evaluateAll(rs=>rs.map(r=>[...r.cells].map(c=>({tag:c.tagName,text:c.textContent.trim()}))));
 record('rich-editor initial rows',initial)
 if(initial.length!==3||initial[0].length!==2||!initial[0].every(c=>c.tag==='TH'&&c.text==='')||initial[1][0].text!=='Apple'||!initial[2].every(c=>c.text===''))throw Error('Expected ordinary valid GFM table did not open in rich editor')
 await snapshot('03-before')
 await shot('03-before')
 const header=rows.nth(0).locator('th').first();
 await header.click();await page.keyboard.press('Home');
 const headerCaret=await header.evaluate(cell=>{const s=window.getSelection();return !!s&&s.isCollapsed&&cell.contains(s.anchorNode)&&s.anchorOffset===0});
 record('header caret positioned at start',headerCaret);
 if(!headerCaret)throw Error('Native caret not at empty header cell start');
 await page.keyboard.press('Backspace');
 await delay(300);
 const retained=await rows.evaluateAll(rs=>rs.map(r=>[...r.cells].map(c=>({tag:c.tagName,text:c.textContent.trim()}))));
 record('after empty header Backspace',retained)
 const headerPreserved=JSON.stringify(retained)===JSON.stringify(initial)
 await snapshot('04-header-after-backspace');await shot('04-header-after-backspace')
 if(!headerPreserved)throw Error('Header behavior differs from documented candidate')
 const last=rows.last().locator('td').first();
 await last.click();await page.keyboard.press('Home');
 const bodyCaret=await last.evaluate(cell=>{const s=window.getSelection();return !!s&&s.isCollapsed&&cell.contains(s.anchorNode)&&s.anchorOffset===0});
 record('empty body caret at start',bodyCaret);
 if(!bodyCaret)throw Error('Native caret not at empty body cell start');
 await page.keyboard.press('Backspace');
 await delay(300)
 const changed=await rows.evaluateAll(rs=>rs.map(r=>[...r.cells].map(c=>({tag:c.tagName,text:c.textContent.trim()}))));
 record('after empty body Backspace',changed)
 const bodyDeleted=JSON.stringify(changed)===JSON.stringify(initial.slice(0,2))
 await page.keyboard.press('Control+s')
 const saved=await waitFor(async()=>{const md=readFileSync(markdownPath,'utf8');const rowCount=md.split('\n').filter(x=>x.trim().startsWith('|')).length;return rowCount===3&&md.includes('Apple')&&md.includes('Green')?md:null},8000);
 record('saved markdown result',saved);
 if(saved)writeFileSync(join(out,'saved-market.md'),saved)
 await snapshot('05-body-after-backspace');await shot('05-body-after-backspace')
 const result={richEditor:true,headerPreserved,bodyDeleted,savedValidBody:Boolean(saved)}
 record('actual-controls',result);
 if(!Object.values(result).every(Boolean))throw Error('Native proof incomplete');

}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
