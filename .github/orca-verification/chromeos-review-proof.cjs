const {chromium}=require('playwright-core')
const esbuild=require('esbuild')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const http=require('node:http')
const [stage,out]=process.argv.slice(2)
const bundle=esbuild.buildSync({stdin:{contents:"export * from './src/renderer/src/web/preload-api/keybindings/web-keybindings-api'",resolveDir:process.cwd()},write:false,bundle:true,platform:'browser',format:'iife',globalName:'orca'}).outputFiles[0].text
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><body style="font:18px monospace;padding:25px"><h1>Orca ChromeOS migration proof</h1><p>Synthetic persisted shortcut profile; actual Chromium localStorage and Orca keybinding API.</p><pre id="result"></pre></body></html>')})
const rows=[]
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const url='http://127.0.0.1:'+server.address().port
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BINARY,args:['--disable-dev-shm-usage']})
 try{
  for(const [kind,ua] of [['ChromeOS','X11; CrOS x86_64'],['Linux','X11; Linux x86_64'],['Mac','Macintosh; Intel Mac OS X 10_15_7']]){
   const ctx=await browser.newContext({userAgent:'Mozilla/5.0 ('+ua+') AppleWebKit/537.36 Chrome/133.0.0.0 Safari/537.36',viewport:{width:1150,height:780}})
   try{
    const page=await ctx.newPage()
    await page.goto(url);await page.addScriptTag({content:bundle})
    const result=await page.evaluate(async kind=>{
     const d='orca.web.searchKeybindingSeed.v1',l='orca.web.nonMacSearchKeybindingSeed.v1',k='orca.web.keybindings.v1',m='orca.web.chromeOSKeybindingMigration.v1'
     const mkDoc=()=>({version:1,keybindings:{'terminal.clear':['Alt+F8']},platforms:{darwin:{'worktree.quickOpen':['Alt+F9'],'worktree.palette':['Alt+F10']},linux:{'worktree.palette':['Alt+F11']},win32:{}}})
     const r=[]; const check=(name,actual,expected)=>r.push({name,actual,expected,pass:JSON.stringify(actual)===JSON.stringify(expected)})
     const fill=(data)=>{localStorage.clear();for(const [key,value] of Object.entries(data))localStorage.setItem(key,value)}
     const get=()=>window.orca.createWebKeybindingsApi()
     if(kind==='ChromeOS'){
      fill({[d]:'done',[k]:JSON.stringify(mkDoc())});let api=get(),s=await api.get()
      const stored=JSON.parse(localStorage.getItem(k))
      check('Darwin quick-open preserved',s.overrides['worktree.quickOpen']??null,['Alt+F9'])
      check('Linux override wins',s.overrides['worktree.palette']??null,['Alt+F11'])
      check('Shared shortcut preserved',s.overrides['terminal.clear']??null,['Alt+F8'])
      check('Original Darwin overrides retained',stored.platforms.darwin,mkDoc().platforms.darwin)
      check('Existing done cohort preserved',[localStorage.getItem(l),s.defaultOverrides],['done',{}])
      await api.setAction({actionId:'worktree.quickOpen',bindings:null});s=await get().get()
      check('Reset does not resurrect migrated shortcut',Boolean(s.platformOverrides.linux['worktree.quickOpen']),false)
      const disabled=mkDoc();disabled.platforms.darwin['worktree.quickOpen']=[]
      fill({[d]:'done',[k]:JSON.stringify(disabled)});s=await get().get()
      check('Disabled Darwin shortcut preserved',s.platformOverrides.linux['worktree.quickOpen']??null,[])
      fill({[d]:'legacy',[k]:JSON.stringify(mkDoc())});s=await get().get()
      check('Legacy cohort preserved',[localStorage.getItem(l),s.defaultOverrides['worktree.palette']],['legacy',['Mod+Shift+J']])
      fill({[d]:'legacy',[l]:'done',[k]:JSON.stringify(mkDoc())});s=await get().get()
      check('Existing non-Mac cohort wins',[localStorage.getItem(l),s.defaultOverrides],['done',{}])
      fill({});s=await get().get()
      check('Fresh profile remains fresh',[localStorage.getItem(l),localStorage.getItem(k)],['done',null])
     }else{
      fill({[d]:'done',[k]:JSON.stringify(mkDoc())})
      const s=await get().get()
      check(kind+' control untouched',[s.platform,s.overrides['worktree.quickOpen']??null,localStorage.getItem(m),localStorage.getItem(k)],kind==='Mac'?['darwin',['Alt+F9'],null,JSON.stringify(mkDoc())]:['linux',null,null,JSON.stringify(mkDoc())])
     }
     document.querySelector('#result').textContent=r.map(x=>x.name+': '+(x.pass?'PASS':'FAIL')+' | '+JSON.stringify(x.actual)).join('\n')
     return r
    },kind)
    rows.push(...result)
    if(kind==='ChromeOS') await page.screenshot({path:path.join(out,stage+'.png')})
   }finally{await ctx.close()}
  }
 }finally{await browser.close()}
 fs.writeFileSync(path.join(out,stage+'.json'),JSON.stringify(rows,null,2));console.log(JSON.stringify({stage,rows},null,2))
 assert.equal(rows.length,12);assert.deepEqual(rows.filter(x=>!x.pass).map(x=>x.name),stage==='before'?['Darwin quick-open preserved','Existing done cohort preserved','Disabled Darwin shortcut preserved']:[])
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close())
