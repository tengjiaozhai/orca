import React from 'react'
import ReactDOM from 'react-dom/client'
import '../orca-round4-i18n/src/renderer/src/assets/main.css'
import { getDefaultSettings } from '../orca-round4-i18n/src/shared/orca-profiles/constants'
import { useAppStore } from '../orca-round4-i18n/src/renderer/src/store/index'
import { installWebPreloadApi } from '../orca-round4-i18n/src/renderer/src/web/web-preload-api'
import { setRendererUiLanguage } from '../orca-round4-i18n/src/renderer/src/i18n/i18n'
import { ComponentFixtureFrame } from '../orca-round4-i18n/src/renderer/src/component-fixtures/ComponentFixtureFrame'
import { applyDocumentTheme } from '../orca-round4-i18n/src/renderer/src/app-shell/appearance/document-theme'
import { installBodyOverlayAttributes } from '../orca-round4-i18n/src/renderer/src/lib/overlay-interaction/body-overlay-attributes'
import Fixed from '../orca-round4-i18n/src/renderer/src/components/agent-cli-update/AgentCliUpdateFailedDialog'
import Original from './OriginalDialog'
import samples from './ui-data.json'
const params = new URLSearchParams(location.search)
const version = params.get('version') ?? 'after'
const locale = params.get('locale')==='en'?'en':'zh-Hant'
const result = version==='before'||version==='legacy'?samples.before:samples.after
const host={updates:[{agent:'kilo',installedVersion:'7.8.0',latestVersion:'7.9.0',command:'kilo upgrade',runnable:true}],runs:{kilo:{phase:'failed',...result,finishedAt:Date.UTC(2026,11,30,8,45)}}}
installWebPreloadApi()
Reflect.deleteProperty(window,'__ORCA_WEB_CLIENT__')
useAppStore.setState({settings:{...getDefaultSettings('/home/fixture'),theme:'dark',uiLanguage:locale},agentCliUpdates:new Map([['',host]]) as any,activeModal:'agent-cli-update-failed',modalData:{hostKey:'',agent:'kilo',tryAgain:()=>{}}})
applyDocumentTheme('dark',{disableTransitions:false})
installBodyOverlayAttributes()
await setRendererUiLanguage(locale)
const Dialog=version==='before'?Original:Fixed
ReactDOM.createRoot(document.getElementById('root')!).render(<ComponentFixtureFrame fixture={{render:()=>null,width:960}}><Dialog /></ComponentFixtureFrame>)
