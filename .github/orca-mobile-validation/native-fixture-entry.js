// Validation-only entry point. Copy into mobile/index.js in a disposable checkout.
import './src/i18n/plural-rules-polyfill'
import React, { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { registerRootComponent } from 'expo'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import * as Notifications from 'expo-notifications'
import { savePairedHost } from './src/host-catalog/host-store'
import { savePushNotificationsEnabled } from './src/storage/preferences'
import { NotificationDisplayTest } from './src/settings/notification-display-test'
import { RpcClientContext } from './src/transport/connection/rpc-client-context-contract'

const noop = () => {}
const noSubscription = () => noop
// Seed a paired but disconnected desktop. Do not contact a real host or a push service.
const context = {
  subscribeAllHosts: noSubscription, subscribeHostState: noSubscription,
  getAllClients: () => [], acquire: () => null, release: noop,
  releaseAndCloseIfUnused: noop, closeIfUnused: noop
}
let release
globalThis.__orcaFixtureCatalogGate = new Promise(resolve => { release = resolve })
function App() {
  const [state, setState] = useState('Preparing fixture…')
  const [released, setReleased] = useState(false)
  useEffect(() => {
    async function setup() {
      await savePushNotificationsEnabled(true)
      await savePairedHost({
        id: 'catalog-race-fixture', name: 'Fixture desktop', endpoint: 'ws://127.0.0.1:1',
        deviceToken: 'fixture-only', publicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        lastConnected: Date.now()
      })
      if (!(await Notifications.getPermissionsAsync()).granted) {
        throw Error('POST_NOTIFICATIONS must be granted before launch')
      }
      setState('Ready')
    }
    setup().catch(error => setState(String(error)))
  }, [])
  return React.createElement(SafeAreaProvider, null,
    React.createElement(SafeAreaView, {style: {flex:1,backgroundColor:'#fff',padding:20}},
      React.createElement(Text, {style:{fontSize:18,color:'#111'}}, state),
      state === 'Ready' && React.createElement(RpcClientContext.Provider,{value:context},
        React.createElement(View,{style:{marginTop:20}},
          React.createElement(NotificationDisplayTest,{onTroubleshoot:noop}),
          React.createElement(Pressable,{
            onPress:()=>{release();setReleased(true)},disabled:released,
            accessibilityRole:'button',testID:'release-catalog',
            style:{padding:16,backgroundColor:'#eee',marginTop:24}
          },React.createElement(Text,{style:{color:'#111'}},released?'Fixture catalog resolved':'Release fixture catalog'))
        )
      )
    )
  )
}
registerRootComponent(App)
