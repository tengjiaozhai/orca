import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {agentCliUpdateRun} from '../orca-round4-i18n/mobile/src/host-screen/identity/updates/agent-cli-update-operations'
import {agentCliUpdateRunAfter} from '../orca-round4-i18n/src/shared/agent-launch/installation/agent-cli-update-runs'
import {localizeAgentCliUpdateOutput} from '../orca-round4-i18n/src/shared/agent-launch/installation/agent-cli-update-localized-output'
import {HOST_COPY} from '../orca-round4-i18n/src/shared/host-copy/host-copy'
const samples=JSON.parse(readFileSync(new URL('./ui-data.json',import.meta.url),'utf8'))
const {before,after}=samples
const {stopReason,...legacy}=after
assert.deepEqual(before,legacy)
const english=HOST_COPY.agentCliUpdaterUnanswerablePrompt
const zh='更新程式提出 Orca 無法回答的問題，因此已停止。請使用原先安裝它的方式更新，或在終端機中執行該命令。'
const localized=localizeAgentCliUpdateOutput(before.output,stopReason,()=>zh)
assert.equal(before.output.slice(stopReason.offset,stopReason.offset+english.length),english)
assert.equal(localized,before.output.slice(0,stopReason.offset)+zh+before.output.slice(stopReason.offset+english.length))
for (const bad of [undefined,{...stopReason,code:'future'},...[-1,0.5,NaN,Infinity,stopReason.offset+1,before.output.length+1,Number.MAX_SAFE_INTEGER+1].map(offset=>({...stopReason,offset}))]) assert.equal(localizeAgentCliUpdateOutput(before.output,bad,()=> 'incorrect'),before.output)
assert.equal(localizeAgentCliUpdateOutput(before.output,stopReason,(_,english)=>english),before.output)
assert.equal(localizeAgentCliUpdateOutput(`${english}\n${before.output}`,{...stopReason,offset:stopReason.offset+english.length+1},()=>zh),`${english}\n${localized}`)
function decode(result:unknown) {return agentCliUpdateRun.interpret({id:'proof',ok:true,result,_meta:{runtimeId:'fixture'}})}
assert.deepEqual(decode(before),before)
assert.deepEqual(decode(after),after)
assert.deepEqual(decode({...after,stopReason:{code:'malformed',offset:'not-a-number'}}),before)
const row=agentCliUpdateRunAfter(decode(after),0)
assert.equal(row?.phase,'failed')
if(row?.phase!=='failed') throw Error('missing failed row')
assert.deepEqual(row.stopReason,after.stopReason)
assert.equal(row.output,before.output)
assert.equal(agentCliUpdateRunAfter({ok:true},0),null)
console.log('PASS exact output, UTF-16 span, duplicate CLI text, older and unknown hosts, malformed offsets, real mobile wire decoder, successful update row')

const fallback=agentCliUpdateRunAfter({ok:false,output:after.output,stopReason:after.stopReason},1,'7.9.0'); assert.equal(fallback?.phase,'failed'); if(fallback?.phase!=='failed') throw Error('missing fallback'); assert.equal(fallback.latestVersion,'7.9.0'); assert.deepEqual(fallback.stopReason,after.stopReason); console.log('PASS current offered-version fallback')
