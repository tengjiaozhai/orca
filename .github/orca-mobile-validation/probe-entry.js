import './src/i18n/plural-rules-polyfill'
import React, { useEffect, useState } from 'react'
import { AppState, Text, View } from 'react-native'
import { registerRootComponent } from 'expo'
import * as Notifications from 'expo-notifications'
import { savePairedHost, loadHostCatalog } from './src/host-catalog/host-store'
import { savePushNotificationsEnabled, saveRemotePushHostRegistrations } from './src/storage/preferences'
import { saveNotificationDeliveryPreferences } from './src/notifications/delivery-policy/notification-delivery-preferences'
import { setNotificationViewingWorkspace } from './src/notifications/delivery-policy/notification-viewing-policy'
import { attachPushRegistration, setNotificationDeliveryPreferences, startPushTokenSync } from './src/notifications/push-registration'
import { emitFixtureToken, getFixtureTokenReads } from './src/notifications/push-registration/push-token'
import { subscribeToDesktopNotifications } from './src/notifications/mobile-notifications'
import { foregroundNotificationBehavior } from './src/notifications/foreground-delivery/push-receive'
import { ensureDesktopNotificationChannel } from './src/notifications/foreground-delivery/desktop-notification-channel'
import { NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY as PUSH } from '../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'

const title = 'Orca CI fixture: Bot finished'
const controlTitle = 'Orca CI fixture: native control'
const recoveryTitle = 'Orca CI fixture: recovered registration'
const preferences = { onlyWhenDesktopAway: false, onlyWhenAgentNeedsInput: false, sound: false, suppressWhileViewing: true }
const hostId = 'android-ci-fixture'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const assertProbe = (condition, message) => { if (!condition) throw new Error(message) }
const count = async (t) => (await Notifications.getPresentedNotificationsAsync()).filter(n => n.request.content.title === t).length
const waitFor = async (read, message, milliseconds = 15000) => {
  const deadline = Date.now() + milliseconds
  while (Date.now() < deadline) { if (await read()) return; await delay(200) }
  throw new Error(message)
}
Notifications.setNotificationHandler({handleNotification: foregroundNotificationBehavior})

function event(seq, eventTitle) {
  return {type:'notification', source:'agent-task-complete', agentState:'done', notificationSeq:seq, notificationEpoch:'fixture-epoch', notificationId:`fixture-${seq}`, title:eventTitle, body:'Synthetic completion only', desktopAway:true, worktreeId:'fixture-workspace'}
}
async function probe() {
  await waitFor(() => AppState.currentState === 'active', 'app did not become active')
  await ensureDesktopNotificationChannel()
  assertProbe((await Notifications.getPermissionsAsync()).granted, 'OS permission missing')
  await Notifications.dismissAllNotificationsAsync()
  await savePushNotificationsEnabled(true)
  await saveRemotePushHostRegistrations({registeredHostIds:[],pendingUnregisterHostIds:[]})
  await saveNotificationDeliveryPreferences(preferences)
  setNotificationViewingWorkspace(null)
  await savePairedHost({id:hostId,name:'Synthetic host',endpoint:'ws://127.0.0.1:1',deviceToken:'synthetic-local-only',publicKeyB64:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',lastConnected:Date.now()})
  assertProbe((await loadHostCatalog()).some(host => host.id === hostId), 'fixture host missing')
  // Independent control: the emulator can present a real local notification, even for baseline.
  await Notifications.scheduleNotificationAsync({content:{title:controlTitle,body:'Native Android control',sound:false},trigger:{channelId:'orca-desktop-silent'}})
  await waitFor(async () => (await count(controlTitle)) === 1, 'native notification control failed')
  await Notifications.dismissAllNotificationsAsync()
  let registeredCalls = 0
  let recovered = false
  const pending = []
  let listen = null
  const client = {
    sendRequest: async (method) => {
      if (method === 'status.get') return {id:'status',ok:true,result:{capabilities:[PUSH]}}
      if (method === 'notifications.registerPush') { registeredCalls++; if (!recovered) return await new Promise(resolve => pending.push(resolve)); return {id:'register',ok:true,result:{registered:true,registrationId:'synthetic-route'}} }
      if (method === 'notifications.unregisterPush') return {id:'unregister',ok:true,result:{unregistered:true}}
      throw new Error(`Unexpected fixture RPC ${method}`)
    },
    subscribe: (method, _params, listener) => { assertProbe(method === 'notifications.subscribe','unexpected subscription'); listen = listener; return () => { listen = null } }
  }
  const stopToken = startPushTokenSync()
  const detach = attachPushRegistration(hostId, client)
  const stop = subscribeToDesktopNotifications(client,hostId)
  try {
    await waitFor(() => registeredCalls === 1 && pending.length === 1 && listen !== null, 'initial registration did not run')
    const beforeReads = getFixtureTokenReads()
    listen(event(1,title))
    await waitFor(() => getFixtureTokenReads() > beforeReads, 'event did not start fallback token lookup')
    await delay(250)
    emitFixtureToken({ platform: 'android', token: 'synthetic-token-refresh' })
    await delay(250)
    assertProbe(registeredCalls === 1, 'second registration must wait behind first')
    pending[0]({id:'register',ok:true,result:{registered:false,reason:'gateway_unreachable'}})
    await waitFor(() => registeredCalls === 2 && pending.length === 2, 'replacement registration did not run')
    assertProbe((await count(title)) === 0, 'presented while replacement pending')
    pending[1]({id:'register',ok:true,result:{registered:false,reason:'gateway_unreachable'}})
    await delay(7000)
    const initial = await count(title)
    recovered = true
    await setNotificationDeliveryPreferences(preferences)
    assertProbe(registeredCalls >= 3, 'recovery registration did not run')
    listen(event(2,recoveryTitle))
    await delay(4000)
    const recoveryAlerts = await count(recoveryTitle)
    return `ORCA_PROBE_DONE initial=${initial} recovery=${recoveryAlerts} control=1`
  } finally { stop(); detach(); stopToken() }
}
function App(){
  const [result,setResult]=useState('ORCA_PROBE_RUNNING')
  useEffect(()=>{probe().then(setResult, error=>setResult(`ORCA_PROBE_ERROR ${String(error)}`))},[])
  return React.createElement(View,{style:{flex:1,backgroundColor:'#ffffff',justifyContent:'center',padding:24}},React.createElement(Text,{testID:'orca-fixture-result',style:{fontSize:20,color:'#111111'}},result))
}
registerRootComponent(App)
