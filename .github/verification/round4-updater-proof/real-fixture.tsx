import { defineFixture } from '../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import Original from './AgentCliUpdateFailedDialog.round4-original'
import Fixed from './AgentCliUpdateFailedDialog'
import samples from './AgentCliUpdaterPromptProof.round4-data.json'
function failed(version: 'before' | 'after' | 'legacy', locale: 'en' | 'zh-Hant') {
 const result=version==='after'?samples.after:samples.before
 const host={updates:[{agent:'kilo',installedVersion:'7.8.0',latestVersion:'7.9.0',command:'kilo upgrade',runnable:true}],runs:{kilo:{phase:'failed',...result,finishedAt:Date.UTC(2026,11,30,8,45)}}}
 const Dialog=version==='before'?Original:Fixed
 return defineFixture({width:960,store:{
  settings:{...getDefaultSettings('/home/fixture'),theme:'dark',uiLanguage:locale},
  agentCliUpdates:new Map([['',host]]) as any,
  activeModal:'agent-cli-update-failed',modalData:{hostKey:'',agent:'kilo',tryAgain:()=>{}}
 },render:()=> <Dialog />})
}
export const beforeZhHant=failed('before','zh-Hant')
export const afterZhHant=failed('after','zh-Hant')
export const afterEn=failed('after','en')
export const legacyZhHant=failed('legacy','zh-Hant')
