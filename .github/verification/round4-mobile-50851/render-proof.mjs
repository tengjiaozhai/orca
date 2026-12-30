import { createRequire } from 'node:module'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join, dirname, basename } from 'node:path'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const proof=process.cwd()
const repo=process.env.ORCA_REPO || join(dirname(proof),'orca-round4-i18n')
const old=process.env.ORCA_MOBILE_DEPS || join(dirname(proof),'orca-full-check','mobile')
const deps=createRequire(join(old,'package.json'))
const rootDeps=createRequire(join(repo,'package.json'))
const { chromium }=rootDeps('playwright-core')
const { PNG }=rootDeps('pngjs')
const esbuild=deps('esbuild')
const { transform }=rootDeps('oxc-transform-react')
const {mobileWebAppBuildOptions}=await import(pathToFileURL(join(repo,'config/scripts/build/mobile-web-app/build-mobile-web-app-bundle.mjs')).href)
const packageSource=join(repo,'config/scripts/build/mobile-web-app/one-package-build-plugin.mjs')
const packageCopy=join(proof,'package-build-proof.mjs')
const depsPath=join(old,'node_modules')
const packageCode=(await readFile(packageSource,'utf8'))
 .replaceAll('import.meta.url',JSON.stringify(pathToFileURL(packageSource).href))
 .replace(/const mobileDir = [^\n]+/, 'const mobileDir = '+JSON.stringify(old))
 .replace("'@noble/hashes/esm/sha256.js'",JSON.stringify(join(depsPath,'@noble/hashes/esm/sha256.js')))
 .replace("'@noble/hashes/esm/utils.js'",JSON.stringify(join(depsPath,'@noble/hashes/esm/utils.js')))
await writeFile(packageCopy,packageCode)
const {packageBuildPlugin}=await import(pathToFileURL(packageCopy).href)
const phase=process.argv[2]||'before'
const after=phase==='after'
const fixture=`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {View} from 'react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {MobileHomeAgentsTab} from './mobile/src/home/tabs/MobileHomeAgentsTab';
import {MobileAgentListRow} from './mobile/src/agents/MobileAgentListRows';
import {buildAgentList,agentListRowsIn,DEFAULT_AGENT_LIST_VIEW} from './mobile/src/agents/agent-list-model';
import {useMobileColors} from './mobile/src/theme/use-mobile-color-scheme';
import {homeAgentEntries} from './mobile/src/worktree/catalog/home-worktree-info';
import {publishPageStorage} from './mobile/src/mobile-web-shell/bridge/page-storage/page-async-storage';
const now=Date.now();
const workspace=(repo,name,title,id)=>({
  worktreeId:id,repo,displayName:name,branch:'main',agents:[{
    paneKey:'pane-'+id,parentPaneKey:null,state:'working',agentType:'claude',prompt:title,
    taskTitle:null,displayName:null,lastAssistantMessage:null,toolName:null,toolInput:null,
    interrupted:false,stateStartedAt:now-60000,updatedAt:now-60000,
    activity:{listed:true,status:'working',unread:false,clearable:false,sortAt:now-60000,title}
  }]
});
const group=new URLSearchParams(location.search).get('group');
const literal=group==='literal';
const ws=[
  workspace(literal?'api':'billing-api','main',literal?'**Fix** checkout retry':'Fix checkout retry','billing::/repos/billing'),
  workspace(literal?'_api_':'shipping-api','main',literal?'**Fix** checkout retry':'Fix checkout retry','shipping::/repos/shipping'),
  workspace('notes','notes',literal?'Read **project** notes':'Read project notes','notes::/repos/notes')
];
const entries=homeAgentEntries(ws);
const host={id:'example',name:'Example computer',personalName:'Example computer',endpoint:'ws://127.0.0.1:6001',lastConnected:now};
const otherHost={id:'second',name:'Second computer',personalName:'Second computer',endpoint:'ws://127.0.0.1:6002',lastConnected:now};
const worktreeInfo={example:{hostId:'example',totalWorktrees:2,activeCount:2,agents:entries.slice(0,2)},second:{hostId:'second',totalWorktrees:1,activeCount:1,agents:entries.slice(2)}};
const hostStates={example:'connected',second:'connected'};
const data={sortedHosts:[host,otherHost],hostStates,worktreeInfo,unreachableHosts:new Set(),hostCatalogLoaded:true,allClients:[],agentList:{hosts:[host,otherHost],hostStates,worktreeInfo,now},refreshAgents:async()=>{},homeFocused:true};
const handlers={onOpen:(row)=>{window.opened.push(row.entry.repo)},onLongPress:()=>{},onSetRead:()=>{},onClear:()=>{}};
window.opened=[];
publishPageStorage({'orca:agentListView':JSON.stringify({groupBy:new URLSearchParams(location.search).get('group')||'status',showWorkers:true,unreadOnly:false})},()=>true,'','/');
function Fixture(){
 const [segment,setSegment]=useState('sessions');
 const colors=useMobileColors();
 if(group==='feed') {
  const rows=agentListRowsIn(buildAgentList(data.agentList,{view:DEFAULT_AGENT_LIST_VIEW,hostFilter:null,query:''}).sections);
  return <View style={{flex:1,backgroundColor:colors.groupedPage,width:'100%',height:'100%'}}>{rows.map(row=><MobileAgentListRow key={row.key} row={row} handlers={handlers} host={row.hostId==='example'?host:otherHost} footer="workspace" nameDesktop simple onToggleWorkers={()=>{}} feedLead={row.entry.repo==='billing-api'?'chat':'workspace'}/>)}</View>;
 }
 return <View style={{flex:1,backgroundColor:colors.groupedPage,width:'100%',height:'100%'}}><MobileHomeAgentsTab data={data} handlers={handlers} active segment={segment} onSegmentChange={setSegment} onBarHeightChange={()=>{}}/></View>;
}
const initialMetrics={frame:{x:0,y:0,width:window.innerWidth,height:window.innerHeight},insets:{top:0,right:0,bottom:0,left:0}};
createRoot(document.getElementById('root')).render(<SafeAreaProvider initialMetrics={initialMetrics} style={{flex:1}}><Fixture/></SafeAreaProvider>);
`
const base=mobileWebAppBuildOptions([])
const mobileNode=join(old,'node_modules')
const patched=new Set(['MobileAgentSimpleRowContent.tsx'])
const overlay={
 name:'isolated-source-overlay',
 setup(b){
  b.onLoad({filter:/(?:MobileAgent(?:SectionList|ListRows|SimpleRowContent)\.tsx|agent-list-model\.ts)$/},async args=>{
   if(!after||!patched.has(basename(args.path)))return
   const src=await readFile(join(proof,basename(args.path)),'utf8')
   if(process.env.ORCA_REACT_COMPILER==='0')return{contents:src,loader:args.path.endsWith('.tsx')?'tsx':'ts',resolveDir:dirname(args.path)}
   const result=await transform(args.path,src,{lang:args.path.endsWith('.tsx')?'tsx':'ts',sourceType:'module',jsx:'preserve',reactCompiler:{target:'19'}})
   if(result.fatal||result.errors.some(e=>e.severity==='Error'))return{errors:result.errors.map(e=>({text:e.message}))}
   return {contents:result.code,loader:args.path.endsWith('.tsx')?'jsx':'js',resolveDir:dirname(args.path)}
  })
 }
}
const outDir=join(proof,phase+'-render')
await mkdir(outDir,{recursive:true})
if (!process.env.ORCA_RENDER_ONLY) await esbuild.build({
 ...base,
 entryPoints:[],
 stdin:{contents:fixture,resolveDir:repo,loader:'tsx',sourcefile:'sessions-proof-entry.tsx'},
 outdir:outDir,format:'iife',splitting:false,write:true,metafile:false,minify:false,
 logLevel:'warning',publicPath:'/',
 entryNames:'entry',
 nodePaths:[mobileNode,join(repo,'node_modules')],
 alias:{
  ...base.alias,
  'react-native':join(mobileNode,'react-native-web'),
  'react':join(mobileNode,'react'),
  'react-dom':join(mobileNode,'react-dom'),
  zod:join(mobileNode,'zod'),
  '@tiptap/core':join(mobileNode,'@tiptap/core'),
  '@tiptap/pm':join(mobileNode,'@tiptap/pm')
 },
 plugins:[overlay,...base.plugins.map(p=>p.name==='orca-one-package-build'?packageBuildPlugin:p).filter(p=>p.name!=='orca-route-manifest')]
})
if(process.env.ORCA_BUILD_ONLY){console.log('BUNDLE BUILT',phase,outDir);process.exit(0)}
const css=await readFile(join(outDir,'entry.css'),'utf8').catch(()=>null)
const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;height:100%;min-height:0;display:flex;flex-direction:column}</style><div id="root"></div>'+(css?'<link rel="stylesheet" href="/entry.css">':'')+'<script src="/entry.js"></script>'
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://local').pathname
 if(path==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);return}
 try{const body=await readFile(join(outDir,path));const ext=path.slice(path.lastIndexOf('.'));const types={'.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.webp':'image/webp'};res.writeHead(200,{'Content-Type':types[ext]||'application/octet-stream'}).end(body)}catch{res.writeHead(404).end()}
})
await once(server.listen(Number(process.env.PORT)||0,'0.0.0.0'),'listening')
if(process.env.ORCA_SERVE_ONLY){console.log('PROOF SERVER',phase,server.address());await new Promise(()=>{})}
const browser=await chromium.launch({...(process.env.ORCA_BROWSER_EXECUTABLE?{executablePath:process.env.ORCA_BROWSER_EXECUTABLE}:{}),args:['--no-sandbox','--disable-dev-shm-usage']})
const failures=[];
try{
 for(const group of ['literal','status','workspace','project','agent','desktop','feed']){
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1,colorScheme:'light',locale:'en-US'})
  const errors=[]; page.on('requestfailed', request=>console.error('REQUEST_FAILED',request.url(),request.failure()?.errorText));
  page.on('response',r=>{if(r.status()>=400&&!r.url().endsWith('/favicon.ico'))console.error('HTTP',r.status(),r.url())});
  page.on('pageerror',e=>{errors.push(String(e));console.error('PAGEERROR',e)})
  try{
   await page.goto('http://127.0.0.1:'+server.address().port+'/?group='+group)
   if(group!=='feed'){
    const heading=page.getByTestId('sessions-segment-sessions').first();await heading.waitFor({timeout:25000});
    await page.getByText('Read project notes',{exact:true}).first().waitFor({timeout:25000});
   }else await page.getByText('main · billing-api',{exact:true}).waitFor({timeout:25000});
   // Wait on the persisted grouping rather than accidentally screenshot initial default Status.
   if(group==='workspace')await page.getByText('main · billing-api',{exact:true}).first().waitFor()
   if(group==='project')await page.getByText('billing-api',{exact:true}).waitFor()
   if(group==='agent')await page.getByRole('button',{name:/Claude/i}).first().waitFor()
   if(group==='desktop')await page.getByText('Example computer',{exact:true}).first().waitFor()
   const body=await page.locator('body').innerText()
   console.log('ROW TEXT',group,body)
   const shot=await page.screenshot({path:join(proof,phase+'-'+group+'.png')})
   const pixels=PNG.sync.read(shot);const colors=new Set();let dark=0;
   for(let i=0;i<pixels.data.length;i+=4){const r=pixels.data[i],g=pixels.data[i+1],b=pixels.data[i+2];colors.add((r>>4)*256+(g>>4)*16+(b>>4));if(r+g+b<300)dark++}
   assert(colors.size>=12,'screenshot must contain meaningful color variation');assert(dark>100,'screenshot must include dark text pixels');
   console.log('SCREENSHOT PIXEL PROOF',group,pixels.width,pixels.height,colors.size,dark)
   if(group==='literal'){
    const details=await page.getByText(/Fix checkout retry/).allTextContents();console.log('LITERAL DETAILS',details);
    assert.equal(await page.getByText('api · Fix checkout retry',{exact:true}).count(),after?1:2);
    assert.equal(await page.getByText('_api_ · Fix checkout retry',{exact:true}).count(),after?1:0);
    const plain=page.getByRole('button',{name:/\bapi · main/});const underscored=page.getByRole('button',{name:/_api_ · main/});
    await plain.click();await underscored.click();assert.deepEqual(await page.evaluate(()=>window.opened),['api','_api_']);
   }else if(group==='feed'){
    assert(body.includes('main · billing-api'));assert(body.includes('shipping-api'));assert(body.includes('notes'));
   }else if(group==='status'||group==='agent'||group==='desktop'){
    const details=await page.getByText(/Fix checkout retry/).allTextContents();console.log('DETAILS',details)
    {
     assert(details.some(s=>s.includes('billing-api')),'billing repository in visible details')
     assert(details.some(s=>s.includes('shipping-api')),'shipping repository in visible details')
     const bill=page.getByRole('button',{name:/Fix checkout retry.*billing-api/})
     const ship=page.getByRole('button',{name:/Fix checkout retry.*shipping-api/})
     await bill.click(); await ship.click()
     assert.deepEqual(await page.evaluate(()=>window.opened),['billing-api','shipping-api'])
    }
   }else if(group==='workspace'){
    assert(body.includes('main · billing-api'))
    assert(body.includes('main · shipping-api'))
   }else{
    assert(body.includes('billing-api')&&body.includes('shipping-api'))
    // Project group heading is present; row subtitle is not repeated project identity.
    assert.equal(await page.getByText('Fix checkout retry',{exact:true}).count(),2)
    assert(!body.includes('billing-api · Fix checkout retry'))
   }
   if(group!=='feed')assert.equal(await page.getByText('Read project notes',{exact:true}).count(),1,'folder with project = name does not repeat project')
   assert.deepEqual(errors,[],'no browser errors')
   console.log('PASS',phase,group)
  }catch(e){console.error('FAIL',phase,group,await page.locator('body').innerText());console.error('BUTTONS',await page.getByRole('button').evaluateAll(els=>els.map(el=>el.getAttribute('aria-label'))));await page.screenshot({path:join(proof,phase+'-'+group+'-failure.png')});failures.push({group,error:String(e)})}finally{await page.close()}
 }
} finally {await browser.close();server.close()}
assert.deepEqual(failures,[],'every group must pass')
