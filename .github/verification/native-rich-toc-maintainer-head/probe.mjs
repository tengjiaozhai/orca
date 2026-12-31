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
const env={...safeEnvironment, HOME:join(root,'home'),XDG_CONFIG_HOME:join(root,'home','.config'),XDG_CACHE_HOME:join(root,'home','.cache'),XDG_DATA_HOME:join(root,'home','.local','share'),ORCA_USER_DATA_PATH:join(root,'profile'),ORCA_DEV_USER_DATA_PATH:join(root,'profile'),ORCA_BACKGROUND_LAUNCH:'1'}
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
const gap=Array.from({length:28},(_,i)=>'Paragraph '+(i+1)+' of ordinary documentation with enough reading space.').join('\n\n')
const baseGuide='# Navigation guide\n\n## Plain control\n\n'+gap+'\n\n## ++Underline destination++\n\n'+gap+'\n\n## ++Mixed frame **bold**++\n\n'+gap+'\n\n## `++Mixed frame ++++bold++`\n\n'+gap+'\n\n## ++a++![](x.svg)++b++\n\n'+gap+'\n\n## `++ab++`\n\n'+gap+'\n\n## ++left++![picture](x.svg)++right++\n\n'+gap+'\n\n## Edge whitespace starter\n\n'+gap+'\n\n## C++ reference\n\n'+gap+'\n\n## C reference\n\n'+gap+'\n'
writeFileSync(join(testRepo,'guide.md'),baseGuide)
writeFileSync(join(testRepo,'x.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="30" height="22" viewBox="0 0 30 22"><rect width="30" height="22" rx="3" fill="#2c78b8"/></svg>\n')
git('add','-A');git('commit','-qm','seed test repository')
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))

 record(name,{url:page.url(),text:text.slice(0,2500),controls:controls.slice(0,25)})
}

async function captureActual(name){
 const cdp=await page.context().newCDPSession(page)
 try{
  const result=await Promise.race([cdp.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(8000).then(()=>{throw Error('CDP screenshot unavailable')})])
  const png=Buffer.from(result.data,'base64')
  if(png.length<5000)throw Error('Screenshot too small')
  writeFileSync(join(out,name+'.png'),png)
  record('native-cdp-screenshot',{name,bytes:png.length,width:png.readUInt32BE(16),height:png.readUInt32BE(20)})
 }catch(e){record('screenshot-error',{name,error:String(e)})}finally{await cdp.detach().catch(()=>{})}
}

async function cli(args,cwd=testRepo,quiet=false){
 try{const {stdout,stderr}=await run(process.execPath,[process.env.PROBE_CLI,...args],{cwd,env,timeout:20000,maxBuffer:1000000});const value=JSON.parse(stdout);if(!quiet)record('cli '+args.join(' '),value);return value}
 catch(e){if(!quiet)record('cli failure '+args.join(' '),{message:String(e.message).slice(0,500),stdout:String(e.stdout??'').slice(0,1200),stderr:String(e.stderr??'').slice(0,1200)});return null}
}
function findMatching(o,predicate){if(!o||typeof o!=='object')return null;if(predicate(o))return o;for(const v of Object.values(o)){const x=findMatching(v,predicate);if(x)return x}return null}
async function waitFor(fn,ms=30000){const end=Date.now()+ms;while(Date.now()<end){const x=await fn().catch(()=>null);if(x)return x;await delay(750)}return null}
async function main(){
 const fd=openSync(join(out,'app.log'),'w')
 app=spawn(process.env.PROBE_APP,[process.env.PROBE_APP_ROOT,'--remote-debugging-port=9222','--remote-debugging-address=127.0.0.1',`--user-data-dir=${env.ORCA_USER_DATA_PATH}`,'--ozone-platform=x11'],{env,cwd:process.env.PROBE_APP_ROOT,stdio:['ignore',fd,fd]})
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
 if(!status)throw Error('Runtime not ready')
 record('runtime-status',status)
 const added=await cli(['repo','add','--path',testRepo,'--json'])
 const list=await cli(['repo','list','--json'])
 const entry=findMatching(added??list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)||findMatching(list,x=>typeof x.id==='string'&&typeof x.path==='string'&&resolve(x.path)===testRepo)
 if(!entry)throw Error('Seeded repo missing')
 await snapshot('03-project-added')
 const created=await cli(['worktree','create','--repo','id:'+entry.id,'--name','native-desktop-probe','--branch','native-desktop-probe','--base-branch','main','--setup','skip','--no-parent','--json'])
 const gitList=git('worktree','list','--porcelain');record('git-worktree-list',gitList)
 const paths=gitList.split('\n').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9))
 const child=paths.find(p=>resolve(p)!==testRepo)
 if(!created||!child||!existsSync(join(child,'guide.md')))throw Error('Worktree missing')
 await cli(['worktree','list','--repo','id:'+entry.id,'--json'])

 await cli(['worktree','activate','--worktree','path:'+child,'--json'])



 const read=(dir,name)=>readFileSync(join(dir,name),'utf8')
 const opened=await cli(['file','open','guide.md','--worktree','path:'+child,'--focus','--json'],child)
 if(!opened?.ok)throw new Error('Actual Markdown file open failed')
 const rich=page.locator('[aria-label="Rich Editor"]:visible')
 if(!await waitFor(async()=>await rich.count()===1,15000))throw new Error('Actual rich editor switch unavailable')
 const onboarding=page.locator('[data-onboarding-overlay="true"]')
 if(await onboarding.isVisible().catch(()=>false)){const later=onboarding.getByRole('button',{name:'Set up later',exact:true});if(await later.isVisible().catch(()=>false)){await later.click();const skip=page.getByRole('dialog',{name:'Skip onboarding?'}).getByRole('button',{name:'Skip',exact:true});if(await skip.isVisible().catch(()=>false))await skip.click();await onboarding.waitFor({state:'hidden',timeout:12000})}}
 if(await rich.getAttribute('aria-checked')!=='true')await rich.click()
 const editor=page.locator('.tiptap.ProseMirror[contenteditable="true"]:visible')
 if(!await waitFor(async()=>await editor.count()===1&&(await editor.innerText()).includes('Underline destination'),15000))throw new Error('Actual rich edit surface not established')

 const heading=editor.getByRole('heading',{name:'Underline destination',exact:true})

 const decorated=await waitFor(async()=>await heading.locator('u').innerText({timeout:500}).then(t=>t==='Underline destination'),10000)
 const stored=read(child,'guide.md').includes('## ++Underline destination++')
 record('actual-underlined-heading-render',{ok:!!decorated,heading:await heading.evaluate(e=>e.outerHTML),stored,sourceHeading:read(child,'guide.md').split('\n').find(l=>l.includes('Underline destination'))})
 if(!decorated||!stored){await snapshot('04-format-observation');throw Error('Orcа rich rendering did not establish the underlined heading')}
 const tog=page.getByRole('button',{name:'Table of Contents',exact:true})
 await tog.click()
 const panel=page.locator('.markdown-toc-panel:visible')
 await panel.waitFor({state:'visible',timeout:10000})
 const buttons=panel.locator('.markdown-toc-title-button')
 record('outline-labels',await buttons.allTextContents())
 const getTop=async(h)=>h.evaluate(e=>({top:e.getBoundingClientRect().top,bottom:e.getBoundingClientRect().bottom,viewport:window.innerHeight}))
 const visible=(p)=>p.top>=0&&p.bottom<=p.viewport
 const plain=editor.getByRole('heading',{name:'Plain control',exact:true})
 const cpp=editor.getByRole('heading',{name:'C++ reference',exact:true})
 await buttons.filter({hasText:'Plain control'}).click()
 const control=await waitFor(async()=>visible(await getTop(plain)),8000)
 if(!control)throw Error('Plain control did not navigate; harness or wider behavior')
 const positionBefore=await getTop(heading)
 if(visible(positionBefore))throw Error('Target is already visible; fixture lacks enough spacing')
 await snapshot('05-plain-heading-control')
 const target=buttons.filter({hasText:'Underline destination'})
 await target.click()
 await delay(1250)
 const positionAfter=await getTop(heading)
 const moved=visible(positionAfter)
 record('underlined-heading-navigation',{before:positionBefore,after:positionAfter,ok:moved,label:await target.innerText()})

 // Basic underline fixed by the original PR must remain working on both builds.
 if(!moved)throw Error('Simple underline navigation regressed')
 const mixed=editor.getByRole('heading',{name:'Mixed frame bold',exact:true})
 const literal=editor.getByRole('heading',{name:'++Mixed frame ++++bold++',exact:true})
 record('mixed-heading-dom',await mixed.evaluate(e=>e.outerHTML))
 record('literal-heading-dom',await literal.evaluate(e=>e.outerHTML))
 const mixedLabel=buttons.filter({hasText:/^\+\+Mixed frame bold\+\+$/})
 const literalLabel=buttons.filter({hasText:/^\+\+Mixed frame \+\+\+\+bold\+\+$/})
 await buttons.filter({hasText:'Plain control'}).click()
 await waitFor(async()=>visible(await getTop(plain)),5000)
 const mixedBefore=await getTop(mixed)
 if(visible(mixedBefore))throw Error('Mixed target is already in view')
 await mixedLabel.click()
 await delay(800)
 const mixedAfter=await getTop(mixed)
 const mixedOk=visible(mixedAfter)
 record('mixed-navigation',{before:mixedBefore,after:mixedAfter,ok:mixedOk})
 await captureActual('08-review-mixed-navigation')
 await buttons.filter({hasText:'Plain control'}).click()
 await waitFor(async()=>visible(await getTop(plain)),5000)
 await literalLabel.click()
 await delay(800)
 const literalPosition=await getTop(literal)
 const mixedPosition=await getTop(mixed)
 const literalOk=visible(literalPosition)&&!visible(mixedPosition)
 record('literal-navigation',{literal:literalPosition,mixed:mixedPosition,ok:literalOk})
 await captureActual('09-review-literal-navigation')
 await buttons.filter({hasText:'C++ reference'}).click()
 const cppControl=await waitFor(async()=>visible(await getTop(cpp)),8000)
 const expected=process.env.PROBE_EXPECT_FIXED==='1'
 // Two underlined runs separated by an explicitly unmarked local picture with empty alt.
 const emptyImageHeading=editor.locator('h2').filter({has:page.locator('u').filter({hasText:/^a$/})})
 const imageLiteral=editor.getByRole('heading',{name:'++ab++',exact:true})
 const nonemptyImageHeading=editor.locator('h2').filter({has:page.locator('u').filter({hasText:/^left$/})})
 const domEvidence=await Promise.all([emptyImageHeading.evaluate(e=>e.outerHTML),imageLiteral.evaluate(e=>e.outerHTML),nonemptyImageHeading.evaluate(e=>e.outerHTML)])
 record('actual-image-heading-dom',domEvidence)
 if(!/<u>a<\/u>/.test(domEvidence[0])||!/<img[^>]*alt=""/.test(domEvidence[0])||!/<u>b<\/u>/.test(domEvidence[0])||!domEvidence[2].includes('alt="picture"'))throw Error('Actual rich local image heading fixture not rendered as expected')
 const imageLabel=buttons.filter({hasText:/^\+\+a\+\+\+\+b\+\+$/})
 const imageLiteralLabel=buttons.filter({hasText:/^\+\+ab\+\+$/})
 const nonemptyImageLabel=buttons.filter({hasText:/^\+\+left\+\+picture\+\+right\+\+$/})
 async function navigateFromPlain(label,h){
  if(await label.count()!==1)throw Error('Outline label did not resolve uniquely: '+(await buttons.allTextContents()).join(' / '))
  await buttons.filter({hasText:'Plain control'}).click()
  if(!await waitFor(async()=>visible(await getTop(plain)),5000))throw Error('Plain control did not navigate before target')
  const before=await getTop(h)
  if(visible(before))throw Error('Spacing insufficient: target already visible')
  await label.click()
  await delay(800)
  const after=await getTop(h)
  return {before,after,ok:visible(after)}
 }
 const plainC=editor.getByRole('heading',{name:'C reference',exact:true})
 const plainCNav=await navigateFromPlain(buttons.filter({hasText:/^C reference$/}),plainC)
 const plainCWrongCppVisible=visible(await getTop(cpp))
 const cppAgain=await navigateFromPlain(buttons.filter({hasText:/^C\+\+ reference$/}),cpp)
 const cppWrongPlainVisible=visible(await getTop(plainC))
 const cLiteralControls=plainCNav.ok&&!plainCWrongCppVisible&&cppAgain.ok&&!cppWrongPlainVisible
 record('literal-C-and-C++-collision-controls',{plainC:plainCNav,cppAgain,plainCWrongCppVisible,cppWrongPlainVisible,ok:cLiteralControls})
 const emptyImage=await navigateFromPlain(imageLabel,emptyImageHeading)
 record('empty-alt-image-navigation',emptyImage)
 await captureActual('10-empty-alt-image-navigation')
 const imageLiteralResult=await navigateFromPlain(imageLiteralLabel,imageLiteral)
 const imageWrongTargetVisible=visible(await getTop(emptyImageHeading))
 const imageLiteralOk=imageLiteralResult.ok&&!imageWrongTargetVisible
 record('image-literal-navigation',{...imageLiteralResult,imageWrongTargetVisible,ok:imageLiteralOk})
 const nonemptyImage=await navigateFromPlain(nonemptyImageLabel,nonemptyImageHeading)
 record('nonempty-alt-image-control',nonemptyImage)

 // Real native X11 clipboard: paste ordinary styled HTML into the selected heading.
 const edgeInitial=editor.getByRole('heading',{name:'Edge whitespace starter',exact:true})
 await buttons.filter({hasText:'Edge whitespace starter'}).click()
 await waitFor(async()=>visible(await getTop(edgeInitial)),5000)
 await edgeInitial.click()
 await page.keyboard.press('Home')
 await page.keyboard.press('Shift+End')
 const selected=await page.evaluate(()=>String(window.getSelection()))
 record('edge-whitespace-before-paste',{selected,html:await edgeInitial.evaluate(e=>e.outerHTML)})
 if(selected!=='Edge whitespace starter')throw Error('Actual heading text not selected before clipboard paste')
 const clipboard=spawn('xclip',['-selection','clipboard','-t','text/html','-i'],{env,stdio:['pipe','ignore','ignore']})
 clipboard.stdin.end('<u>EdgeBoundary </u>restword')
 await delay(300)
 await page.keyboard.press('Control+v')
 await delay(2000)
 const edge=editor.locator('h2').filter({hasText:/^EdgeBoundary restword$/})
 if(await edge.count()!==1)throw Error('Actual HTML clipboard paste did not render expected heading: '+(await editor.locator('h2').allTextContents()).join(' / '))
 const edgeDom=await edge.evaluate(e=>e.outerHTML)
 record('edge-whitespace-after-paste',{html:edgeDom,outline:await buttons.allTextContents()})
 if(!edgeDom.includes('<u>EdgeBoundary </u>restword'))throw Error('Clipboard paste did not retain trailing whitespace underlining in actual editor')
 const edgeLabel=buttons.filter({hasText:/^\+\+EdgeBoundary\+\+ restword$/})
 const edgeNav=await navigateFromPlain(edgeLabel,edge)
 record('edge-whitespace-navigation',edgeNav)
 await captureActual('11-edge-whitespace-navigation')
 await page.keyboard.press('Control+s')
 await delay(600)
 record('edge-whitespace-persisted-source',{line:read(child,'guide.md').split('\n').find(l=>l.includes('EdgeBoundary'))})
 const baseUnchanged=read(testRepo,'guide.md')===baseGuide
 record('review-regression-controls',{plain:!!control,simple:moved,mixed:mixedOk,literal:literalOk,cpp:!!cppControl,cLiteralControls,baseUnchanged,nonemptyImage:nonemptyImage.ok,emptyImage:emptyImage.ok,imageLiteral:imageLiteralOk,edge:edgeNav.ok,expectedFixed:expected})
 if(!control||!moved||!cppControl||!cLiteralControls||!baseUnchanged||!mixedOk||!literalOk||!nonemptyImage.ok||emptyImage.ok!==expected||imageLiteralOk!==expected||edgeNav.ok!==expected)process.exitCode=1

}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
