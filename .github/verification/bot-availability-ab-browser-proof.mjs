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
const phase=process.env.ORCA_PROOF_PHASE||'before'
const bundleDir=join(proof,phase+'-bundle')
const manifest=JSON.parse(await readFile(join(bundleDir,'manifest.json'),'utf8'))
const code=await esbuild.build({
  stdin:{contents:`
    export { DirectRpcClient } from './mobile/src/transport/rpc/direct-rpc-client'
    export { createBridgeHost } from './mobile/src/mobile-web-shell/host-bridge/bridge-host'
    export { botSaveErrorMessage } from './mobile/src/bots/core/mobile-bot-sheet-copy'
    export { botFailureMessage } from './mobile/src/bots/core/bot-failure-message'
    export { RpcRefusedError } from './mobile/src/transport/rpc/rpc-refused-error'
    export { activateMobileUiLocale, getMobileUiLocale, translate } from './mobile/src/i18n/mobile-i18n'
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
const {DirectRpcClient,createBridgeHost,botSaveErrorMessage,RpcRefusedError,activateMobileUiLocale,getMobileUiLocale,translate,botFailureMessage}=compiled.exports

// Compatibility wire controls use the actual production resolver with intentionally synthetic
// old/unknown data; the UI reproduction itself never injects any RPC response.
export async function verifyCompatibilityCopy(){
  await activateMobileUiLocale('zh-Hant')
  const english='Bot agent "codex" is turned off in Agent settings on this host. Available agents on this host: claude.'
  const localized='這台主機的代理程式設定已關閉 bot 代理程式「codex」。這台主機可用的代理程式：claude。'
  const old=new RpcRefusedError('invalid_argument',english)
  const unknown=new RpcRefusedError('invalid_argument',english,{botFailure:{code:'futureBotCode',params:{agent:'codex'}}})
  const known=new RpcRefusedError('invalid_argument',english,{botFailure:{code:'agentDisabledWithAlternatives',params:{agent:'codex',agents:'claude'}}})
  assert.equal(botSaveErrorMessage(old,'Test computer',true),english)
  assert.equal(botSaveErrorMessage(unknown,'Test computer',true),english)
  console.log('RESOLVER_DIAGNOSTICS',getMobileUiLocale(),translate('bots.failures.agentDisabledWithAlternatives','fallback',{agent:'codex',agents:'claude'}),botFailureMessage(known))
  assert.equal(botSaveErrorMessage(known,'Test computer',true),localized)
  assert.equal(botSaveErrorMessage(known,'Test computer',false),english,'non-agent saves stay unchanged')
}

// The only mock is native OS backing for the real mobile-web bridge (no host RPC response fixtures).
// All page RPCs are answered over the actual OrcaRuntimeRpcServer encrypted pairing.
export async function verifyBotAvailability({ pairing, worktreeId, disableAgents, enableAgents, readFreshChoices, readCurrentBot }) {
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
      client,buildId:manifest.buildId,sessionId:'availability-'+phase,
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
    await page.screenshot({path:join(proof,phase+'-available-choice.png')})
    await codex.click()
    const confirm=page.getByText('切換到 Codex',{exact:true})
    await confirm.waitFor()
    await page.screenshot({path:join(proof,phase+'-confirmation-before-host-change.png')})
    // Human-duration pause at the real confirmation screen; not an intercepted or paused request.
    await pause(3000)
    await disableAgents(['codex'])
    const fresh=await readFreshChoices()
    assert.equal(fresh.unavailable.codex,'off')
    assert(!fresh.agents.includes('codex'))
    log('ACTUAL HOST SETTING TRANSITION: Codex turned off; fresh host choices exclude it')
    await pause(2000)
    assert(await confirm.isVisible(),'same paired mobile confirmation still open')
    assert(!updateResponse,'no request sent during the host setting transition')
    await confirm.click()
    const english='Bot agent "codex" is turned off in Agent settings on this host. Available agents on this host: claude.'
    const localized='這台主機的代理程式設定已關閉 bot 代理程式「codex」。這台主機可用的代理程式：claude。'
    const expected=phase==='before'?english:localized
    await page.getByText(expected,{exact:true}).waitFor({timeout:25000})
    assert(updateResponse && !updateResponse.ok && updateResponse.error.code==='invalid_argument')
    assert.equal(updateResponse.error.message,english,'unchanged wire English')
    if(phase==='after')assert.deepEqual(updateResponse.error.data.botFailure,{code:'agentDisabledWithAlternatives',params:{agent:'codex',agents:'claude'}})
    assert.equal((await readCurrentBot()).agent,'claude')
    await page.screenshot({path:join(proof,phase+'-refusal.png')})
    log('PASS actual paired mobile refusal with alternatives',phase)

    // Disable the remaining alternative as another ordinary host setting change while the picker
    // still holds its original choices. Assert the independent no-runnable wording.
    await page.getByText('Codex',{exact:true}).last().click()
    await confirm.waitFor()
    await disableAgents(['claude','codex'])
    const allDisabled=await readFreshChoices()
    assert.equal(allDisabled.unavailable.codex,'off')
    assert.equal(allDisabled.unavailable.claude,'off')
    updateResponse=undefined
    await pause(1500)
    await confirm.click()
    const noEnglish='Bot agent "codex" is turned off in Agent settings on this host. No runnable bot agents are currently available on this host.'
    const noLocalized='這台主機的代理程式設定已關閉 bot 代理程式「codex」。這台主機目前沒有可執行 bot 的代理程式。'
    await page.getByText(phase==='before'?noEnglish:noLocalized,{exact:true}).waitFor({timeout:25000})
    assert(updateResponse && !updateResponse.ok && updateResponse.error.code==='invalid_argument')
    assert.equal(updateResponse.error.message,noEnglish)
    if(phase==='after')assert.deepEqual(updateResponse.error.data.botFailure,{code:'agentDisabledNoAlternatives',params:{agent:'codex'}})
    assert.equal((await readCurrentBot()).agent,'claude')
    await page.screenshot({path:join(proof,phase+'-no-alternatives.png')})
    log('PASS actual paired mobile refusal without alternatives',phase)

    // Re-enable through the same settings controller, make a fresh normal availability read over
    // the actual paired socket, then perform the real mobile selection and save. No agent prompt.
    await enableAgents()
    const reoffered=await client.sendRequest('bots.agentChoices',{})
    assert(reoffered.ok && reoffered.result.agents.includes('codex') && !reoffered.result.unavailable?.codex)
    await page.getByText('Codex',{exact:true}).last().click()
    await confirm.waitFor()
    updateResponse=undefined
    await confirm.click()
    await waitFor(()=>updateResponse!==undefined,'actual successful bot switch reply')
    assert(updateResponse.ok,'ordinary available choice accepted')
    assert.equal((await readCurrentBot()).agent,'codex')
    await page.screenshot({path:join(proof,phase+'-normal-choice.png')})
    log('PASS real available selection saved',phase)

    if(phase==='after'){
      await verifyCompatibilityCopy()
      log('PASS exact mobile resolver: old/unknown fallback, known zh-Hant, unrelated save unchanged')
    }
    log('PASS all actual host-to-mobile assertions',phase)
  } catch(error) {
    await page.screenshot({path:join(proof,phase+'-failure.png')}).catch(()=>{})
    log('FAILED',String(error))
    log('PAGE TEXT',await page.locator('body').innerText().catch(()=>''))
    throw error
  } finally {
    await writeFile(join(proof,phase+'-trace.json'),JSON.stringify(trace,null,2))
    host?.dispose();client?.close();await context.close();await browser.close();await new Promise(r=>server.close(r))
  }
}
