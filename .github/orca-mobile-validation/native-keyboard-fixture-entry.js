// Validation-only app entry, never merge into production.
import './src/i18n/plural-rules-polyfill'
import React, { useEffect, useState } from 'react'
import { Keyboard, Pressable, Text, TextInput, View } from 'react-native'
import { registerRootComponent } from 'expo'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { AccountPageFrame } from './src/account/screens/AccountPageFrame'
import { useSoftKeyboard } from './src/platform/keyboard/keyboard-occlusion'
import { useMobileSessionKeyboardLift } from './src/terminal/session/input-controls/use-mobile-session-keyboard-lift'

function Probe() {
  const state = useSoftKeyboard()
  const lift = useMobileSessionKeyboardLift(0)
  return React.createElement(Text, {style:{fontSize:16,color:'#111'},testID:'fixture-result'},
    `Orca layout lift: ${lift}dp; keyboard visible: ${state.visible}`)
}
function App() {
  const [mount, setMount] = useState(0)
  const [platformHeight,setPlatformHeight] = useState(0)
  useEffect(()=>{
    const show=Keyboard.addListener('keyboardDidShow',e=>{
      setPlatformHeight(e.endCoordinates.height)
      // The production hooks are not mounted until React Native reports a real keyboard.
      setMount(n=>n+1)
    })
    const hide=Keyboard.addListener('keyboardDidHide',()=>setPlatformHeight(0))
    return ()=>{show.remove();hide.remove()}
  },[])
  return React.createElement(SafeAreaProvider,null,
    React.createElement(SafeAreaView,{style:{flex:1,backgroundColor:'#fff',padding:12}},
      React.createElement(Text,{style:{color:'#111',fontSize:16}},`Native keyboard: ${platformHeight}dp`),
      React.createElement(TextInput,{placeholder:'Tap here to open the keyboard',placeholderTextColor:'#777',
        style:{height:48,borderWidth:1,borderColor:'#aaa',color:'#111',padding:10},testID:'fixture-input'}),
      React.createElement(Pressable,{onPress:()=>setMount(n=>n+1),accessibilityRole:'button',
        style:{padding:12,backgroundColor:'#eee'}},React.createElement(Text,{style:{color:'#111'}},'Remount account frame')),
      mount>0 && React.createElement(AccountPageFrame,{key:mount,
        foot:React.createElement(View,{style:{padding:12,backgroundColor:'#ddd'}},
          React.createElement(Text,{style:{color:'#111',fontSize:18}},'Continue'))},
        React.createElement(Probe, null),
        React.createElement(Text,{style:{color:'#111'}},'Synthetic account form'))
    ))
}
registerRootComponent(App)
