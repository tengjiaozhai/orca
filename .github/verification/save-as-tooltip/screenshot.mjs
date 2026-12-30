import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {writeFileSync} from 'node:fs'
const executablePath=process.env.ORCA_BROWSER_EXECUTABLE || undefined
const browser=await chromium.launch({executablePath,headless:true})
const prefix='editor/panel/untitled-rename/SaveAsTooltipProof:'
const reason='Folder picker unavailable for remote files'
const output=process.env.PROOF_DIR
const results=[]
try {
  for(const name of ['remoteBefore','remoteAfter','localBefore','localAfter']) {
    const remote=name.startsWith('remote'), after=name.endsWith('After')
    const page=await browser.newPage({viewport:{width:1000,height:700},deviceScaleFactor:1})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',m=>{if(m.type()==='error') errors.push(m.text())})
    await page.goto('http://127.0.0.1:48729/fixtures.html?worker=1')
    await page.waitForFunction(()=>Boolean(window.__orcaComponentFixtureHost),undefined,{timeout:120000})
    await page.evaluate(([id,t])=>window.__orcaComponentFixtureHost.render(id,t),[prefix+name,'dark'])
    await page.waitForFunction(()=>['ready','error'].includes(document.documentElement.dataset.fixtureState),undefined,{timeout:120000})
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.fixtureState),'ready')
    const button=page.getByRole('button',{name:remote?reason:'Browse folders',exact:true})
    await button.waitFor({state:'visible'})
    assert.equal(await button.isDisabled(),remote)
    const box=await button.boundingBox()
    assert.ok(box)
    const x=box.x+box.width/2,y=box.y+box.height/2
    const hit=await page.evaluate(({x,y})=>{const e=document.elementFromPoint(x,y);return {tag:e?.tagName,slot:e?.getAttribute('data-slot'),pointer:e?getComputedStyle(e).pointerEvents:null}}, {x,y})
    await page.mouse.move(x,y)
    const tooltip=page.locator('[data-slot="tooltip-content"]').filter({hasText:reason})
    if(remote && after) {
      assert.equal(hit.slot,'tooltip-trigger')
      await tooltip.waitFor({state:'visible',timeout:5000})
    } else if(remote) {
      assert.notEqual(hit.slot,'tooltip-trigger')
      await page.waitForTimeout(1000)
      assert.equal(await tooltip.count(),0)
    }
    await page.screenshot({path:output+'/'+name+'.png',animations:'disabled'})
    if(remote) {
      await page.mouse.click(x,y)
      assert.equal(await page.evaluate(()=>window.__saveAsProof.picks),0)
      await page.getByLabel('Folder',{exact:true}).fill('/home/dev/workspaces/remote-project/docs')
      await page.getByRole('button',{name:'Save',exact:true}).click()
      assert.deepEqual(await page.evaluate(()=>window.__saveAsProof.saves),['docs/untitled-1.md'])
    } else {
      await button.click()
      await page.waitForFunction(()=>window.__saveAsProof.picks===1)
      assert.equal(await page.getByLabel('Folder',{exact:true}).inputValue(),'/home/dev/workspaces/remote-project/picked')
      await page.getByRole('button',{name:'Save',exact:true}).click()
      assert.deepEqual(await page.evaluate(()=>window.__saveAsProof.saves),['picked/untitled-1.md'])
    }
    assert.deepEqual(errors,[])
    results.push({name,hit,remote,after,picks:await page.evaluate(()=>window.__saveAsProof.picks),saved:await page.evaluate(()=>window.__saveAsProof.saves)})
    await page.close()
    console.log('PASS',name)
  }
  writeFileSync(output+'/proof.json',JSON.stringify(results,null,2))
} finally { await browser.close() }
