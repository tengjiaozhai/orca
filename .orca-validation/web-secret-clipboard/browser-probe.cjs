const { chromium }=require('playwright-core')
const http=require('node:http')
const fs=require('node:fs')
const path=require('node:path')
const assert=require('node:assert/strict')
const [stage,bundle,out]=process.argv.slice(2)
const server=http.createServer((req,res)=>{
 if(req.url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');res.end(fs.readFileSync(bundle))}
 else {res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><head><title>Orca Web clipboard proof (synthetic key)</title></head><body style="font:18px monospace;background:white;color:black;padding:30px"><h1>Orca Web clipboard proof</h1><p>Actual browser clipboard; synthetic webhook key only</p><pre id="result"></pre><script src="/bundle.js"></script></body></html>')}
})
async function main(){
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 const origin='http://127.0.0.1:'+server.address().port
 const browser=await chromium.launch({headless:true})
 try{
  const context=await browser.newContext({viewport:{width:1150,height:780},permissions:['clipboard-read','clipboard-write']})
  const page=await context.newPage()
  await page.goto(origin)
  const results=await page.evaluate(async stage=>{
   const {writeWebSecretClipboardText:secret,writeWebClipboardText:ordinary}=window.__secretProbe
   const cb=navigator.clipboard
   const readNative=cb.readText.bind(cb),writeNative=cb.writeText.bind(cb)
   // Only emulate time/return interleaving; the browser clipboard itself remains real.
   const sleep=window.setTimeout.bind(window)
   let now=0,id=0,holdRead=false,releaseRead,operations=[]
   const scheduled=new Map()
   window.setTimeout=(fn,ms=0)=>{if(ms!==60000)return sleep(fn,ms);const key=--id;scheduled.set(key,{at:now+ms,fn});return key}
   const clear=window.clearTimeout.bind(window)
   window.clearTimeout=key=>{if(scheduled.has(key))scheduled.delete(key);else clear(key)}
   Object.defineProperty(cb,'readText',{value:async()=>{
    const value=await readNative()
    if(holdRead){holdRead=false;return new Promise(resolve=>{releaseRead=()=>resolve(value)})}
    return value
   },configurable:true})
   Object.defineProperty(cb,'writeText',{value:text=>{const request=writeNative(text);operations.push(request);return request},configurable:true})
   const flush=async()=>{await new Promise(r=>sleep(r,150));await Promise.all(operations);operations=[]}
   const advance=async delta=>{const target=now+delta;for(;;){const next=[...scheduled.entries()].filter(([,x])=>x.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;const [key,item]=next;now=item.at;scheduled.delete(key);item.fn();await flush()}now=target;await flush()}
   const rows=[]
   const readCheck=async(name,expected)=>{await flush();const actual=await readNative();rows.push({name,time:now,expected,actual,pass:actual===expected})}
   try{
    await secret('SYNTHETIC-WEBHOOK-KEY');await advance(30000);await secret('SYNTHETIC-WEBHOOK-KEY');await advance(30000)
    await readCheck('Recopy remains at original deadline', 'SYNTHETIC-WEBHOOK-KEY')
    await advance(30000);await readCheck('Recopy clears at its new deadline','')
    await secret('SYNTHETIC-WEBHOOK-KEY');holdRead=true;await advance(60000);if(!releaseRead)throw Error('Read did not reach deferred boundary')
    await secret('SYNTHETIC-WEBHOOK-KEY');releaseRead();await readCheck('Old in-flight read preserves new copy','SYNTHETIC-WEBHOOK-KEY')
    await advance(60000);await readCheck('New copy eventually clears','')
    await secret('SYNTHETIC-WEBHOOK-KEY');await ordinary('ordinary text');await advance(60000);await readCheck('Ordinary overwrite remains','ordinary text')
    await secret('SYNTHETIC-SINGLE-KEY');await advance(60000);await readCheck('Single clear still works','')
    document.querySelector('#result').textContent=stage+'\n'+rows.map(r=>r.name+' | '+(r.pass?'PASS':'FAIL')+' | clipboard: '+JSON.stringify(r.actual)).join('\n')
    return rows
   }finally{await writeNative('')}
  },stage)
  fs.mkdirSync(out,{recursive:true})
  await page.screenshot({path:path.join(out,stage+'.png')})
  console.log(JSON.stringify({stage,results},null,2))
  assert.deepEqual(results.map(r=>r.pass),stage==='before'?[false,true,false,true,true,true]:[true,true,true,true,true,true])
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close())
