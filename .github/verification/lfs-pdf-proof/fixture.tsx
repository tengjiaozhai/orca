import { defineFixture } from '../../../../component-fixtures/component-fixture'
import ImageDiffViewer from './ImageDiffViewer'
import data from './LfsPdfProof.data.json'
type Result={originalContent:string;modifiedContent:string;mimeType?:string}
const render = (result:Result) => <div style={{height:700}}><ImageDiffViewer originalContent={result.originalContent} modifiedContent={result.modifiedContent} filePath="report.pdf" mimeType={result.mimeType} sideBySide/></div>
const waitRendered = async (frame:HTMLElement,expectOriginal:boolean) => {
  const until=Date.now()+30_000
  while(Date.now()<until){
    const text=frame.textContent??''
    const canvases=Array.from(frame.querySelectorAll('canvas')).filter(c=>c.width>0&&c.height>0)
    const old=text.includes('revision old, page 1')
    const modified=text.includes('revision new, page 1')
    const missing=text.includes('No preview')
    if(modified&&old===expectOriginal&&missing===!expectOriginal&&canvases.length>=(expectOriginal?2:1))return
    await new Promise(r=>setTimeout(r,150))
  }
  throw new Error('PDF renderer did not produce expected first-page text / No preview: '+frame.textContent?.slice(0,300))
}
export const lfsBefore=defineFixture({width:1200,render:()=>render(data.before.lfs),interact:frame=>waitRendered(frame,false)})
export const lfsAfter=defineFixture({width:1200,render:()=>render(data.after.lfs),interact:frame=>waitRendered(frame,true)})
export const plainBefore=defineFixture({width:1200,render:()=>render(data.before.plain),interact:frame=>waitRendered(frame,true)})
export const plainAfter=defineFixture({width:1200,render:()=>render(data.after.plain),interact:frame=>waitRendered(frame,true)})
