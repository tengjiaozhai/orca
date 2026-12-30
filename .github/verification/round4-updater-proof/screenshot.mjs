import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
const browser=await chromium.launch({...(process.env.ORCA_BROWSER_EXECUTABLE?{executablePath:process.env.ORCA_BROWSER_EXECUTABLE}:{}),headless:false,args:['--no-sandbox','--disable-dev-shm-usage','--window-size=1440,900']});
const result=[];
const pixels=async(page,buf)=>page.evaluate(async data=>{
  const im=new Image(); im.src='data:image/png;base64,'+data; await im.decode();
  const canvas=document.createElement('canvas'); canvas.width=im.width;canvas.height=im.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(im,0,0);
  const v=ctx.getImageData(0,0,im.width,im.height).data;const colors=new Map();
  let light=0,min=255,max=0;
  for(let i=0;i<v.length;i+=4){const key=v[i]+','+v[i+1]+','+v[i+2];colors.set(key,(colors.get(key)||0)+1);const l=Math.max(v[i],v[i+1],v[i+2]);if(l>130)light++;min=Math.min(min,l);max=Math.max(max,l);}
  return {width:im.width,height:im.height,colors:colors.size,light,min,max,top:[...colors.entries()].sort((a,b)=>b[1]-a[1]).slice(0,6)};
},buf.toString('base64'));
const diagnostic=async(page)=>page.evaluate(()=>{
 const pick=(el)=>{if(!el)return null;const c=getComputedStyle(el),r=el.getBoundingClientRect();return {name:el.tagName,slot:el.getAttribute('data-slot'),cls:el.className,rect:[r.x,r.y,r.width,r.height],color:c.color,bg:c.backgroundColor,opacity:c.opacity,visibility:c.visibility,display:c.display,z:c.zIndex,position:c.position,filter:c.filter,animation:c.animationName,transform:c.transform,pointerEvents:c.pointerEvents}};
 const el=document.querySelector('[data-slot="dialog-content"]');const r=el?.getBoundingClientRect();
 const pre=el?.querySelector('pre'); const textRange=document.createRange(); if(pre)textRange.selectNodeContents(pre);
 const textRect=textRange.getBoundingClientRect(); const ancestors=[];for(let p=el;p;p=p.parentElement)ancestors.push(pick(p));
 return {state:document.documentElement.dataset.fixtureState,error:document.documentElement.dataset.fixtureError,ancestors,overlay:pick(document.querySelector('[data-slot="dialog-overlay"]')),pre:pick(pre),textRect:[textRect.x,textRect.y,textRect.width,textRect.height],hit:r?document.elementsFromPoint(r.x+r.width/2,r.y+r.height/2).slice(0,8).map(pick):[],fonts:document.fonts.status,animations:document.getAnimations().map(a=>({playState:a.playState,timing:a.effect?.getComputedTiming()}))};
});
try {
 // Check that the actual headed compositor paints basic pixels before testing app.
 const smoke=await browser.newPage({viewport:{width:1200,height:760}});
 await smoke.setContent('<main style="background:white;color:black;padding:30px;font-size:40px">Chromium compositor check</main>');
 const smokeStats=await pixels(smoke,await smoke.screenshot());console.log('compositor smoke',JSON.stringify(smokeStats));assert.ok(smokeStats.colors>10&&smokeStats.light>10000);await smoke.close();
 for(const [version,locale] of [['before','zh-Hant'],['after','zh-Hant'],['after','en'],['legacy','zh-Hant']]){
  const context=await browser.newContext({viewport:{width:1280,height:800},deviceScaleFactor:1,locale:locale==='en'?'en-US':'zh-TW'});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const tag=version+'-'+locale;
  const fixtureName=version==='before'?'beforeZhHant':version==='legacy'?'legacyZhHant':locale==='en'?'afterEn':'afterZhHant';
  await page.goto('http://127.0.0.1:48729/fixtures.html?id=agent-cli-update/AgentCliUpdaterPromptProof:'+fixtureName+'&theme=dark',{timeout:100000,waitUntil:'domcontentloaded'});
  const expected=version==='before'||version==='legacy'||locale==='en'?"Stopped because the updater asked a question Orca can't answer.":'更新程式提出 Orca 無法回答的問題，因此已停止。';
  const dialog=page.getByRole('dialog').filter({has:page.locator('pre').filter({hasText:expected})});
  await dialog.waitFor({state:'visible',timeout:90000});
  await page.waitForFunction(()=>document.documentElement.dataset.fixtureState==='ready',null,{timeout:30000});
  await page.waitForFunction(expected=>document.documentElement.lang.toLowerCase()===expected.toLowerCase(),locale,{timeout:30000});
  await page.locator('pre').evaluate(el=>{el.scrollTop=el.scrollHeight});
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  await page.waitForTimeout(800); const body=await page.locator('body').innerText();
  assert.ok(body.includes(expected)); assert.ok(body.includes('Install anyways?'));assert.ok(body.includes('kilo upgrade'));assert.equal(errors.length,0,errors.join('\n'));
  const dom=await diagnostic(page); console.log(tag,'paint diagnostic',JSON.stringify(dom)); const [x,y,w,h]=dom.ancestors[0].rect;assert.equal(dom.ancestors[0].position,'fixed','Real production Tailwind utilities must compile');assert.ok(x>=0&&y>=0&&x+w<=1281&&y+h<=801,'Dialog must be inside viewport');assert.ok(dom.hit.length>0,'Dialog must participate in paint hit testing');
  const cdp=await context.newCDPSession(page);
  const full=await page.screenshot({path:tag+'-full.png',timeout:20000});const fullStats=await pixels(page,full);
  const clip=await dialog.boundingBox();assert.ok(clip&&clip.width>200&&clip.height>150);
  const candidates=[{method:'full-page',stats:fullStats}];
  const cropped=await page.screenshot({clip,timeout:20000});candidates.push({method:'clip',stats:await pixels(page,cropped)});
  const alternate=Buffer.from((await cdp.send('Page.captureScreenshot',{format:'png',fromSurface:false})).data,'base64');candidates.push({method:'cdp-window',stats:await pixels(page,alternate)});
  console.log(tag,'pixel checks',JSON.stringify(candidates));
  const valid=s=>s.colors>40&&s.light>500&&s.max-s.min>100;
  let selected=null;
  if(valid(candidates[1].stats))selected={method:'clip',buf:cropped,stats:candidates[1].stats};
  else if(valid(candidates[0].stats))selected={method:'full-page',buf:full,stats:candidates[0].stats};
  else if(valid(candidates[2].stats))selected={method:'cdp-window',buf:alternate,stats:candidates[2].stats};
  if(selected)writeFileSync(tag+'.png',selected.buf);
  result.push({version,locale,body,dom,candidates,selected:selected&&{method:selected.method,stats:selected.stats}});
  writeFileSync('render-proof.json',JSON.stringify(result,null,2));await context.close();
 }
 assert.equal(result.filter(r=>r.selected).length,4,'All four screenshots must contain visible contrasting pixels, not a flat screen');
 console.log('4 actual component render + contrasting pixel checks PASS');
} finally {await browser.close();}
