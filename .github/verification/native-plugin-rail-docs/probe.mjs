import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { openSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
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
let app,browser,page
async function snapshot(name){
 const text=await page.locator('body').innerText({timeout:5000}).catch(e=>String(e))
 const controls=await page.locator('button:visible, [role=button]:visible, [role=option]:visible, input:visible').evaluateAll(els=>els.slice(0,150).map(e=>({text:(e.innerText??'').trim().slice(0,140),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder')}))).catch(()=>[])
 writeFileSync(join(out,name+'.json'),JSON.stringify({url:page.url(),text,controls},null,2))
 // Actual native screenshots follow the interaction.
 record(name,{url:page.url(),text:text.slice(0,2500),controls:controls.slice(0,25)})
}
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
 // Wait for the normal onboarding screen to finish mounting, then use its visible dismissal.
 const overlay=page.locator('[data-onboarding-overlay="true"]');
 await overlay.waitFor({state:'visible',timeout:30000});
 const setUpLater=page.getByRole('button',{name:'Set up later',exact:true});
 await setUpLater.waitFor({state:'visible',timeout:15000});
 await setUpLater.click();
 await overlay.waitFor({state:'hidden',timeout:20000});
 record('ordinary-onboarding-dismissal',{button:'Set up later',overlayHidden:true});
 await snapshot('02-onboarding-state')

 const shot=async(name)=>{
   const session=await browser.contexts()[0].newCDPSession(page);
   try{
     const r=await Promise.race([session.send('Page.captureScreenshot',{format:'png',fromSurface:false,captureBeyondViewport:false}),delay(10000).then(()=>{throw Error('native screenshot timeout')})]);
     const bytes=Buffer.from(r.data,'base64');writeFileSync(join(out,name+'.png'),bytes);
     record('native-screenshot',{name,bytes:bytes.length,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)});
     if(bytes.length<5000)throw Error('native screenshot suspiciously small')
   }finally{await session.detach().catch(()=>{})}
 }
 async function menuItems(name){
   const items=await page.locator('[role=menuitem]:visible, [role=menuitemradio]:visible, [role=menuitemcheckbox]:visible, [role=menu]:visible').evaluateAll(els=>els.map(e=>({role:e.getAttribute('role'),text:(e.innerText??'').trim(),checked:e.getAttribute('aria-checked')})));
   record(name,items);return items
 }

 // Observe only local UI menu controls, without opening any plugin page or installing anything.
 const rail=page.locator('[data-app-rail-item="plugins"]:visible');
 const railAny=page.locator('[data-app-rail-item="workspaces"]:visible');
 await railAny.waitFor({state:'visible',timeout:20000});
 const pluginCount=await rail.count();
 if(pluginCount!==1)throw Error('Expected visible Plugins rail button in this fresh profile, found '+pluginCount);
 const railLabel=await rail.getAttribute('aria-label');
 if(railLabel!=='Plugins')throw Error('Unexpected Plugins rail aria-label: '+railLabel);
 await rail.hover();await delay(600);
 await shot('03-plugins-app-rail-visible');
 record('app-rail-control',{label:railLabel,count:pluginCount});
 const statusbar=page.locator('[data-orca-status-bar]:visible');
 await statusbar.waitFor({state:'visible',timeout:15000});
 const bb=await statusbar.boundingBox();
 if(!bb||bb.width<400||bb.height<5)throw Error('Status bar is not ready');
 await statusbar.click({button:'right',position:{x:Math.round(bb.width*0.5),y:Math.round(bb.height/2)}});
 const menu=page.getByRole('menu').filter({has:page.locator('[role=menuitemcheckbox]')}).first();
 await menu.waitFor({state:'visible',timeout:10000});
 const items=await menuItems('status-menu-with-app-rail');
 const pluginsInMenu=items.filter(x=>x.text.startsWith('Plugins')&&x.role==='menuitem');
 const checkboxCount=items.filter(x=>x.role==='menuitemcheckbox').length;
 if(checkboxCount<3||pluginsInMenu.length!==0)throw Error('Wrong context menu or Plugins still present: '+JSON.stringify(items));
 await shot('04-status-bar-menu-no-plugins');
 await page.keyboard.press('Escape');
 record('confirmed',{appRailPluginsVisible:pluginCount===1,ariaLabel:railLabel,statusBarPluginsAvailable:false,statusBarMenuCheckboxCount:checkboxCount,platform:process.platform,noPluginPageOpened:true,noSettingsChanged:true});

}
try{await main()}catch(e){record('failure',String(e.stack??e));if(page)await snapshot('99-final-observation').catch(()=>{});process.exitCode=1}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill('SIGTERM');await delay(1000);if(app.exitCode===null)app.kill('SIGKILL')}}
