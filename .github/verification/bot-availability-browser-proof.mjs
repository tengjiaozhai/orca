import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const repo=resolve(process.env.ORCA_REPO||process.cwd())
const deps=createRequire(join(repo,'mobile/package.json'))
const rootDeps=createRequire(join(repo,'package.json'))
const esbuild=deps('esbuild')
const { WebSocket }=deps('ws')
const { chromium }=rootDeps('playwright-core')
globalThis.WebSocket=WebSocket
const proof=resolve(process.env.ORCA_PROOF_DIR)
const phase='baseline'
const bundleDir=join(proof,phase+'-bundle')
const manifest=JSON.parse(await readFile(join(bundleDir,'manifest.json'),'utf8'))
const code=await esbuild.build({
  stdin:{contents:`
    export { DirectRpcClient } from './mobile/src/transport/rpc/direct-rpc-client'
    export { createBridgeHost } from './mobile/src/mobile-web-shell/host-bridge/bridge-host'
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
const {DirectRpcClient,createBridgeHost}=compiled.exports

// The only mock is native OS backing for the real mobile-web bridge (no host RPC response fixtures).
// All page RPCs are answered over the actual OrcaRuntimeRpcServer encrypted pairing.
export async function verifyBotAvailability({ pairing, worktreeId, disableAgent, readFreshChoices, readCurrentBot }) {
  const trace=[]
  const log=(...a)=>{trace.push(a);console.log(...a)}
  const pause=ms=>new Promise(r=>setTimeout(r,ms))
  async function waitFor(predicate,label,timeout=20000){const deadline=Date.now()+timeout;while(Date.now()<deadline){if(await predicate())return;await pause(80)}throw Error('Timed out: '+label)}
  const server=createServer(async(req,res)=>{
    const p=new URL(req.url,'http://localhost').pathname
    const asset=p==='/'?manifest.assets.find(a=>a.path===manifest.entrypoint):manifest.assets.find(a=>'/'+a.path===p)
    if(!asset){res.writeHead(404).end();return}
    res.writeHead(200,{'content-type':asset.contentType}).end(await readFile(join(bundleDir,asset.path)))
  })
  await once(server.listen(0,'127.0.0.1'),'listening')
  const origin='http://127.0.0.1:'+server.address().port
  const browser=await chromium.launch({...(process.env.ORCA_BROWSER_EXECUTABLE?{executablePath:process.env.ORCA_BROWSER_EXECUTABLE}:{}),args:['--no-sandbox','--disable-dev-shm-usage']})
  const context=await browser.newContext({viewport:{width:1440,height:900},isMobile:true,hasTouch:true,reducedMotion:'reduce',locale:'zh-TW'})
  const page=await context.newPage()
  let host,client
  try {
    page.setDefaultTimeout(25000)
    await page.route(url=>url.origin!==origin,r=>r.abort())
    page.on('pageerror', e=>log('PAGE ERROR',String(e)))
    client=new DirectRpcClient(pairing.endpoint,pairing.deviceToken,pairing.publicKeyB64,{onStateChange:s=>log('ACTUAL CLIENT STATE',s)})
    await waitFor(()=>client.getState()==='connected','real host pairing encryption')
    const reply=await client.sendRequest('status.get',null)
    assert(reply.ok,'real host status')
    const status={...reply.result,appVersion:manifest.desktopVersion}
    const observed=await client.sendRequest('bots.agentChoices',{})
    assert(observed.ok && observed.result.agents.includes('codex'),'available Codex over real paired connection')
    log('REAL PAIRED CHOICES',observed.result.agents)
    const original=client.sendRequest.bind(client)
    let updateResponse
    client.sendRequest=async (...args)=>{
      const response=await original(...args)
      if(args[0]==='bots.update'){
        updateResponse=response
        log('REAL MOBILE UPDATE',JSON.stringify({ok:response.ok,error:response.ok?null:response.error}))
      }
      return response
    }
    const store=new Map()
    const route=manifest.routes.find(r=>r.pathname==='/h/[hostId]/session/[worktreeId]')
    assert(route)
    host=createBridgeHost({
      client,buildId:manifest.buildId,sessionId:'availability-baseline',
      route:{pathname:'/h/test-host/session/'+encodeURIComponent(worktreeId)},pageRoutes:manifest.routes.map(r=>r.pathname),
      routeGrants:[...route.grants,...(route.optionalGrants||[])],sessionEstablished:false,ownsHostArea:false,uiLocale:'zh-Hant',
      host:{id:'test-host',name:'Test computer',endpoint:pairing.endpoint,lastConnected:Date.now()},
      readHostStatus:()=>status,readClientIdentity:()=>null,readStorage:()=>({storage:{},storageOversize:[]}),onStorageWrite:()=>{},
      post:async data=>page.evaluate(data=>globalThis.orcaBridge.onmessage({data}),data),
      onNavigate:(...a)=>log('NAVIGATION',...a),
      serveNativeVerb:async(verb,params)=>{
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
        throw Error('Unimplemented native verb '+verb)
      },
      onExternalLink:()=>{},onHaptic:()=>{},onNavigateBack:()=> 'popped',
      onPageFault:e=>log('PAGE FAULT',JSON.stringify(e)),onPageReady:()=>{},onPagePainted:()=>{},onPageBackClaim:()=>{},onPageLocation:()=>{},onRouteParamClear:()=>{},onRouteRefused:e=>{throw Error(e)},onDiagnostic:d=>{if(d.kind==='refused'||d.kind==='route-refused')log('BRIDGE DIAGNOSTIC',d)}
    })
    await page.exposeBinding('shellReceive',(_s,data)=>host.receive(data))
    await page.addInitScript(()=>{globalThis.orcaBridge={postMessage:data=>globalThis.shellReceive(data),onmessage:null}})
    await page.goto(origin)
    // Same mobile session screen in a supported wide/tablet layout: Items docks without a native push.
    await page.getByRole('button',{name:'項目',exact:true}).first().waitFor()
    await page.getByRole('button',{name:'項目',exact:true}).first().click()
    await page.getByRole('button',{name:'設定',exact:true}).last().waitFor()
    await page.getByRole('button',{name:'設定',exact:true}).last().click()
    await page.getByText('代理程式和模型',{exact:true}).first().waitFor()
    await page.getByText('代理程式和模型',{exact:true}).first().click()
    const codex=page.getByText('Codex',{exact:true}).last()
    await codex.waitFor()
    await page.screenshot({path:join(proof,'available-choice.png')})
    await codex.click()
    const confirm=page.getByText('切換到 Codex',{exact:true})
    await confirm.waitFor()
    await page.screenshot({path:join(proof,'confirmation-before-host-change.png')})
    // Human-duration pause at the real confirmation screen; not an intercepted or paused request.
    await pause(3000)
    await disableAgent()
    const fresh=await readFreshChoices()
    assert.equal(fresh.unavailable.codex,'off')
    assert(!fresh.agents.includes('codex'))
    log('ACTUAL HOST SETTING TRANSITION: Codex turned off; fresh host choices exclude it')
    await pause(2000)
    assert(await confirm.isVisible(),'same paired mobile confirmation still open')
    assert(!updateResponse,'no request sent during the host setting transition')
    await confirm.click()
    const refusal=page.getByText(/Bot agent "codex" is turned off in Agent settings on this host/)
    await refusal.waitFor({timeout:25000})
    assert(updateResponse && !updateResponse.ok && updateResponse.error.code==='invalid_argument')
    assert(updateResponse.error.message.includes('is turned off in Agent settings'))
    assert.equal((await readCurrentBot()).agent,'claude')
    await page.screenshot({path:join(proof,'baseline-untranslated-refusal.png')})
    log('PASS: real zh-Hant mobile settings shown; actual host setting change and existing RPC rejection render English; bot unchanged')
  } catch(error) {
    await page.screenshot({path:join(proof,'failure.png')}).catch(()=>{})
    log('FAILED',String(error))
    log('PAGE TEXT',await page.locator('body').innerText().catch(()=>''))
    throw error
  } finally {
    await writeFile(join(proof,'trace.json'),JSON.stringify(trace,null,2))
    host?.dispose();client?.close();await context.close();await browser.close();await new Promise(r=>server.close(r))
  }
}
