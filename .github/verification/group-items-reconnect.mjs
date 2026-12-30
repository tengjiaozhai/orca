import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const repo=resolve(process.env.ORCA_REPO||'orca-dec30-mobile-flow-triage')
const deps=createRequire(join(repo,'mobile/package.json'))
const rootDeps=createRequire(join(repo,'package.json'))
const esbuild=deps('esbuild')
const { WebSocketServer, WebSocket }=deps('ws')
const { chromium }=rootDeps('playwright-core')
const nacl=deps('tweetnacl')
globalThis.WebSocket=WebSocket
const proof=resolve(process.env.ORCA_PROOF_DIR||'orca-group-items-94310-proof')
const phase=process.argv[2]||'before'
const bundleDir=join(proof,phase+'-bundle')
const manifest=JSON.parse(await readFile(join(bundleDir,'manifest.json'),'utf8'))
const code=await esbuild.build({
  stdin:{contents:`
    export { DirectRpcClient } from './mobile/src/transport/rpc/direct-rpc-client'
    export { createBridgeHost } from './mobile/src/mobile-web-shell/host-bridge/bridge-host'
    export { handleRequest, resetMockHostState } from './mobile/scripts/mock-server-rpc-handlers'
    export { handleMockGroupRoomRequest } from './mobile/scripts/mock-server-group-room-scenario'
    export { DesktopMobileE2EEV2Session } from './src/main/runtime/rpc/mobile/e2ee/mobile-e2ee-v2-desktop-session'
    export { BOTS_ITEMS_RUNTIME_CAPABILITY } from './src/shared/bot-runtime-capabilities'
    export { MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD } from './mobile/src/transport/connection/mobile-runtime-client-capabilities'
  `,resolveDir:repo},
  bundle:true,write:false,format:'cjs',platform:'node',tsconfigRaw:{compilerOptions:{}},
  nodePaths:[join(repo,'mobile/node_modules'),join(repo,'node_modules')],
  plugins:[{name:'native-os-edge',setup(b){
    b.onResolve({filter:/^expo-crypto$/},()=>({path:'crypto',namespace:'native'}))
    b.onResolve({filter:/^@react-native-async-storage\/async-storage$/},()=>({path:'store',namespace:'native'}))
    b.onLoad({filter:/.*/,namespace:'native'},({path})=>({contents:path==='crypto'?'exports.getRandomValues=(array)=>globalThis.crypto.getRandomValues(array); exports.randomUUID=()=>globalThis.crypto.randomUUID()':'const state=new Map();exports.default={getItem:async key=>state.get(key)??null,setItem:async (key,value)=>{state.set(key,value)}}'}))
  }}]
})
const compiled={exports:{}}
new Function('require','module','exports',code.outputFiles[0].text)(deps,compiled,compiled.exports)
const {DirectRpcClient,createBridgeHost,handleRequest,resetMockHostState,handleMockGroupRoomRequest,DesktopMobileE2EEV2Session,BOTS_ITEMS_RUNTIME_CAPABILITY,MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD}=compiled.exports
const trace=[]
const faults=[]
let currentPage=null
const log=(...a)=>{trace.push(a);console.log(...a)}
const success=(id,result,streaming)=>({id,ok:true,result,...(streaming?{streaming:true}:{}),_meta:{runtimeId:'mock-runtime'}})
let group, status
handleMockGroupRoomRequest({method:'bots.groups.read',id:'probe'},r=>group=r.result.group,success,true)
handleMockGroupRoomRequest({method:'status.get',id:'probe'},r=>status=r.result,success,true)
assert(group?.id==='release-room')
status={...status,capabilities:[...status.capabilities,BOTS_ITEMS_RUNTIME_CAPABILITY],appVersion:manifest.desktopVersion}
const key=nacl.box.keyPair()
let blocked=false, holdList=false
const calls=[]
const stamp=Date.now()
const seed=(uid,number,title,itemStatus,question)=>({
  uid,number,owner:{botId:'bot-atlas',name:'Example release helper'},title,description:null,doneMeans:null,status:itemStatus,
  chat:{id:'chat-atlas',kind:'chat',title:'Release planning'},madeBy:null,question,closeNote:null,wait:null,links:[],version:1,lastEventId:'e1',othersLastEventId:'e1',snoozedUntil:null,lastActivityAt:stamp,createdAt:stamp,updatedAt:stamp,closedAt:null
})
const items=[seed('demo-working',7,'Publish release notes','working',null),seed('demo-ask',8,'Approve release checklist','needs_you',{eventId:'e2',text:'Review the checklist?'})]
const wss=new WebSocketServer({host:'127.0.0.1',port:0})
await once(wss,'listening')
const endpoint='ws://127.0.0.1:'+wss.address().port
wss.on('connection',ws=>{
  if(blocked){ws.terminate();return}
  let session=null,auth=false
  ws.on('message',(data,binary)=>{
    assert.equal(binary,false,'this seeded group room uses text RPC only')
    const raw=data.toString()
    if(!session){
      session=DesktopMobileE2EEV2Session.create({hello:JSON.parse(raw),serverSecretKey:key.secretKey,expectedContext:{transport:'direct'}})
      assert(session,'production desktop v2 hello accepted')
      ws.send(JSON.stringify(session.ready));return
    }
    const req=JSON.parse(session.openText(raw))
    const send=response=>{if(ws.readyState===ws.OPEN)ws.send(session.sealText(JSON.stringify(response)))}
    if(!auth){
      assert.equal(req.deviceToken,'isolated-test-token')
      assert.equal(req.transcriptHashB64,session.transcriptHashB64)
      auth=true;send({type:'e2ee_authenticated',v:2,transcriptHashB64:session.transcriptHashB64});return
    }
    calls.push(req.method)
    const reply=(result,streaming)=>send(success(req.id,result,streaming))
    if(req.method===MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD){reply({});return}
    if(req.method==='status.get'){reply(status);return}
    if(req.method==='bots.groups.list'){if(!holdList)reply({groups:[group]});return}
    if(req.method==='bots.items.owner.list'){if(!holdList)reply({items,counts:{working:1,needs_you:1},seenEventId:'e0'});return}
    if(req.method==='bots.items.owner.show'){reply({item:items.find(i=>i.uid===req.params?.uid)||items[0],events:[]});return}
    if(req.method==='bots.items.owner.opened'){reply({seenEventId:'e1'});return}
    if(req.method==='bots.chatTree'){reply({chats:[],workspaceChats:{}});return}
    if(req.method==='bots.activity'){reply({activity:{workers:[],inProgress:[],completed:[],automations:[],waits:[]}});return}
    handleRequest(req,send,ws,{groupRoom:true})
  })
  ws.on('error',()=>{})
})
const server=createServer(async(req,res)=>{
  const p=new URL(req.url,'http://localhost').pathname
  const asset=p==='/'?manifest.assets.find(a=>a.path===manifest.entrypoint):manifest.assets.find(a=>'/'+a.path===p)
  if(!asset){res.writeHead(404).end();return}
  res.writeHead(200,{'content-type':asset.contentType}).end(await readFile(join(bundleDir,asset.path)))
})
await once(server.listen(0,'127.0.0.1'),'listening')
const origin='http://127.0.0.1:'+server.address().port
const browser=await chromium.launch({...(process.env.ORCA_BROWSER_EXECUTABLE?{executablePath:process.env.ORCA_BROWSER_EXECUTABLE}:{}),args:['--no-sandbox','--disable-dev-shm-usage']})
const pause=ms=>new Promise(r=>setTimeout(r,ms))
async function waitFor(predicate,label,timeout=14000){const deadline=Date.now()+timeout;while(Date.now()<deadline){if(await predicate())return;await pause(60)}throw Error('Timed out: '+label)}
const drop=()=>{blocked=true;for(const ws of wss.clients)ws.terminate();log('SERVER LINK CUT: terminated actual WebSocket; new connections refused')}
const resume=()=>{blocked=false;holdList=false;log('SERVER LINK RESTORED')}
async function openRoom(name){
  resetMockHostState()
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  const page=await context.newPage()
  currentPage=page
  page.setDefaultTimeout(12000)
  await page.route(url=>url.origin!==origin,r=>r.abort())
  page.on('pageerror',e=>{faults.push(String(e));log('PAGE ERROR',String(e))})
  page.on('console',m=>{if(m.type()==='error')log('PAGE CONSOLE',m.text())})
  const states=[]
  const client=new DirectRpcClient(endpoint,'isolated-test-token',Buffer.from(key.publicKey).toString('base64'),{onStateChange:s=>{states.push(s);log('ACTUAL CLIENT STATE',s)}})
  await waitFor(()=>client.getState()==='connected','native transport handshake')
  const store=new Map()
  const route=manifest.routes.find(r=>r.pathname==='/h/[hostId]/group/[groupId]')
  const host=createBridgeHost({
    client,buildId:manifest.buildId,sessionId:'isolated-'+name,
    route:{pathname:'/h/mock-host/group/release-room'},pageRoutes:manifest.routes.map(r=>r.pathname),
    routeGrants:[...route.grants,...(route.optionalGrants||[])],
    sessionEstablished:false,ownsHostArea:true,uiLocale:'en',host:{id:'mock-host',name:'Test computer',endpoint,lastConnected:Date.now()},
    readHostStatus:()=>status,readClientIdentity:()=>null,readStorage:()=>({storage:{},storageOversize:[]}),onStorageWrite:()=>{},
    post:async data=>{const frame=JSON.parse(data);if(frame.type==='state')log('PRODUCTION BRIDGE STATE',frame.connection.state);await page.evaluate(data=>globalThis.orcaBridge.onmessage({data}),data)},
    onNavigate:(...a)=>log('NAVIGATE',...a),
    serveNativeVerb:async (verb,params)=>{
      if(verb==='native.store.rows'){
        const table=params.table??'cache'
        if(params.action==='read')return {values:params.keys.map(k=>store.get(table+':'+k)??null),deferred:[]}
        if(params.action==='write'){for(const op of params.ops){if(op.value===null)store.delete(table+':'+op.key);else store.set(table+':'+op.key,op.value)}return {written:true}}
      }
      if(verb==='native.storage.read')return {value:null}
      if(verb==='native.pairings.installations')return {installationIds:[]}
      if(verb==='native.clipboard.write')return {ok:true}
      if(verb==='native.a11y.announce')return {ok:true}
      if(verb==='native.speech.act')return {status:'unsupported'}
      if(verb==='native.clipboard.read')return {text:''}
      throw Error('Unimplemented device verb '+verb)
    },
    onExternalLink:()=>{},onHaptic:()=>{},onNavigateBack:()=> 'popped',
    onPageFault:e=>{faults.push(JSON.stringify(e));log('PAGE FAULT',e)},onPageReady:()=>{},onPagePainted:()=>{},onPageBackClaim:()=>{},onPageLocation:()=>{},onRouteParamClear:()=>{},onRouteRefused:e=>{throw Error(e)},onDiagnostic:d=>{if(d.kind==='refused'||d.kind==='route-refused')log('BRIDGE DIAGNOSTIC',d)}
  })
  await page.exposeBinding('shellReceive',(_s,data)=>host.receive(data))
  await page.addInitScript(()=>{globalThis.orcaBridge={postMessage:data=>globalThis.shellReceive(data),onmessage:null}})
  await page.goto(origin)
  await page.getByText('Plan the release, please.',{exact:true}).waitFor()
  return {context,page,client,host,states,async close(){host.dispose();client.close();await context.close()}}
}
const screen=(page,label)=>page.screenshot({path:join(proof,phase+'-'+label+'.png')})
try{
  const first=await openRoom('loaded')
  const {page,client}=first
  await page.getByRole('button',{name:'Items',exact:true}).click()
  const row=page.getByRole('button',{name:/Publish release notes/})
  const needsRow=page.getByRole('button',{name:/Approve release checklist/})
  await row.waitFor();await needsRow.waitFor()
  assert.equal(await row.isEnabled(),true)
  assert.equal(await needsRow.isEnabled(),true)
  await screen(page,'connected')
  const readsBefore=calls.filter(m=>m==='bots.items.owner.list').length
  const itemCalls=calls.filter(m=>m==='bots.items.owner.show').length
  drop()
  await waitFor(()=>client.getState()!=='connected','actual disconnect')
  if(phase==='before'){
    await page.getByText('Waiting for Test computer',{exact:true}).waitFor()
    assert.equal(await row.count(),0)
  }else{
    await waitFor(async()=>await row.isVisible()&&!(await row.isEnabled()),'cached row stays disabled')
    assert.equal(await needsRow.isEnabled(),false)
    assert.equal(await page.getByText('Waiting for Test computer',{exact:true}).count(),0)
    for(const target of [row,needsRow]){
      await target.scrollIntoViewIfNeeded()
      const box=await target.boundingBox();assert(box)
      await page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2)
    }
    await pause(200)
    assert.equal(calls.filter(m=>m==='bots.items.owner.show').length,itemCalls)
    assert.equal(await row.isVisible(),true)
  }
  await pause(1800)
  assert.notEqual(client.getState(),'connected')
  await screen(page,'disconnected')
  resume()
  await waitFor(()=>client.getState()==='connected','real reconnect',20000)
  await row.waitFor();await waitFor(()=>row.isEnabled(),'row enabled after reconnect')
  assert.equal(await needsRow.isEnabled(),true)
  await waitFor(()=>calls.filter(m=>m==='bots.items.owner.list').length>readsBefore,'real data refresh')
  await screen(page,'reconnected')
  assert.equal(calls.filter(m=>m==='bots.items.owner.show').length,itemCalls,'offline taps did not queue a host item open')
  await row.click()
  await waitFor(()=>calls.filter(m=>m==='bots.items.owner.show').length>itemCalls,'enabled item opens through host')
  log('PASS loaded rows, loss, reconnect and enabled item navigation',phase)
  await first.close()
  const second=await openRoom('never-read')
  holdList=true
  await second.page.getByRole('button',{name:'Items',exact:true}).click()
  await second.page.getByText('Loading items…',{exact:true}).waitFor()
  drop()
  await second.page.getByText('Waiting for Test computer',{exact:true}).waitFor()
  assert.equal(await second.page.getByRole('button',{name:/Publish release notes/}).count(),0)
  await screen(second.page,'initial-offline')
  resume()
  await waitFor(()=>second.client.getState()==='connected','first-read reconnect',20000)
  await second.page.getByRole('button',{name:/Publish release notes/}).waitFor()
  log('PASS initial no-row offline and recovery',phase)
  await second.close()
  assert.equal(faults.length,0,'no page or bridge fault')
}catch(error){
  log('VERIFICATION FAILED',String(error))
  if(currentPage&&!currentPage.isClosed()){
    await currentPage.screenshot({path:join(proof,phase+'-failure.png')}).catch(()=>{})
    log('CURRENT PAGE TEXT',await currentPage.locator('body').innerText().catch(()=>''))
  }
  throw error
}finally{
  await writeFile(join(proof,phase+'-transport-trace.json'),JSON.stringify({trace,calls},null,2))
  await browser.close();for(const ws of wss.clients)ws.terminate();wss.close();server.close()
}
