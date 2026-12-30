import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../../shared/orca-profiles/orca-profiles'
import { initializeActiveTeamProfile } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { closeTestStores, createStore, testState } from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makeTestBot } from '../../../bots/core/bot.test-fixture'
import { hostBotAgentChoices } from './bots/roster/agent-choices'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { OrcaRuntimeRpcServer } from '../server/runtime-rpc'
import { loadAllRpcMethods } from './rpc-method-registry'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { botsRootFolder } from '../../../bots/workspaces/bot-home'
vi.mock('../../../orcad/host-runtime/orcad-automations', () => ({
  startOrcadAutomations: vi.fn(), orcadAutomationsKeepHostBusy: () => false
}))
vi.mock('../../../workspaces/cleanup/workspace-cleanup-runner-startup', () => ({
  startWorkspaceCleanupRunner: vi.fn()
}))
// This is the same per-test temp-home pattern as managed-agent-hook-controls.test.ts.
const mockedHome=vi.hoisted(()=>({current:''}))
vi.mock('node:os',async importOriginal=>{
  const actual=await importOriginal<typeof import('node:os')>()
  return {...actual,homedir:()=>mockedHome.current||actual.homedir()}
})
let server: OrcaRuntimeRpcServer|undefined
beforeEach(() => {
  testState.dir=mkdtempSync(join(tmpdir(),'orca-agent-availability-'))
  const testHome=join(testState.dir,'home')
  mkdirSync(testHome)
  mockedHome.current=testHome
  vi.stubEnv('HOME',testHome)
  vi.stubEnv('USERPROFILE',testHome)
  vi.stubEnv('CLAUDE_CONFIG_DIR',join(testHome,'.claude'))
  vi.stubEnv('CODEX_HOME',join(testHome,'.codex'))
  vi.stubEnv('ORCA_CODEX_HOME',join(testHome,'.codex'))
  vi.stubEnv('XDG_CONFIG_HOME',join(testHome,'.config'))
  vi.stubEnv('XDG_DATA_HOME',join(testHome,'.local','share'))
  vi.stubEnv('APPDATA',join(testHome,'AppData','Roaming'))
  vi.stubEnv('ORCA_USER_DATA_PATH',testState.dir)
  vi.stubEnv('ORCA_USER_DATA_DIR',testState.dir)
  initializeActiveTeamProfile(testState.dir,createDefaultLocalOrcaProfile(1))
  vi.stubEnv('ORCA_DESKTOP_CORE_OWNER','main')
})
afterEach(async()=>{
  await server?.stop()
  await closeTestStores()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  mockedHome.current=''
  rmSync(testState.dir,{recursive:true,force:true})
})
it('real encrypted paired zh-Hant mobile UI reports English after ordinary host agent disable',async()=>{
  // Synthetic installed CLI facts, no accounts, provider prompt, network API or credentials.
  // Actual host roster and validation still compute from the persisted settings.
  const bin=join(testState.dir,'bin')
  mkdirSync(bin)
  for(const agent of ['codex','claude']) writeFileSync(join(bin,agent),'#!/bin/sh\nprintf "%s\\n" "99.0.0"\n',{mode:0o700})
  const store=createStore()
  store.updateSettings({agentCmdOverrides:{codex:join(bin,'codex'),claude:join(bin,'claude')},disabledTuiAgents:[]})
  const root=botsRootFolder()
  // Test-only canonical userData path: prevent touching the CI runner's ordinary Orca home.
  expect(root.startsWith(testState.dir)).toBe(true)
  mkdirSync(join(root,'scout'),{recursive:true})
  const project=store.createProjectGroup({name:'Bots',parentPath:root,connectionId:null,parentGroupId:null,createdFrom:'manual'})
  const folder=store.createFolderWorkspace({projectGroupId:project.id,folderPath:join(root,'scout')})
  const bot=makeTestBot({id:'bot-scout',name:'Scout',folder:'scout',folderWorkspaceId:folder.id,agent:'claude'})
  store.saveBot(bot)
  const runtime=new OrcaRuntimeService(store)
  vi.spyOn(runtime.parts.chats,'subscribeStructuredAgentAvailability').mockImplementation(read=>{
    read([{agent:'claude',state:'available',chatProgram:'available'},{agent:'codex',state:'available',chatProgram:'available'}]);return ()=>{}
  })
  const initial=await hostBotAgentChoices(runtime)
  expect(initial.agents).toContain('codex')
  expect(initial.unavailable.codex).toBeUndefined()
  server=new OrcaRuntimeRpcServer({runtime,userDataPath:testState.dir,enableWebSocket:true,wsPort:0,methods:await loadAllRpcMethods()})
  await server.start()
  const offer=server.createPairingOffer({address:'127.0.0.1',scope:'mobile',name:'Isolated test phone'})
  expect(offer.available).toBe(true)
  if(!offer.available) throw new Error('cannot pair')
  const pairing=parsePairingCode(offer.pairingUrl)
  expect(pairing).toBeTruthy()
  const harness=await import(/* @vite-ignore */ pathToFileURL(join(process.env.ORCA_PROOF_DIR!,'bot-availability-ab-browser-proof.mjs')).href)
  await harness.verifyBotAvailability({
    pairing,
    worktreeId:folderWorkspaceKey(folder.id),
    disableAgents:async(agents:('claude'|'codex')[])=>{
      // Same persisted settings controller the desktop settings.update RPC invokes.
      await runtime.parts.commands.clientSettings.update({disabledTuiAgents:agents})
      expect(store.getSettings().disabledTuiAgents).toEqual(agents)
    },
    enableAgents:async()=>{
      await runtime.parts.commands.clientSettings.update({disabledTuiAgents:[]})
      expect(store.getSettings().disabledTuiAgents).toEqual([])
    },
    readFreshChoices:()=>hostBotAgentChoices(runtime),
    readCurrentBot:()=>store.getBots().find(entry=>entry.id===bot.id)
  })
},180_000)
