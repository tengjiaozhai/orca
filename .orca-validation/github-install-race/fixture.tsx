import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  Setup,
  marketing,
  settle,
  stablyai,
  stubGitHub
} from './github-setup-dialog.test-fixture'
import { GITHUB_INSTALL_STORAGE_KEY } from '@/lib/bot-github-install-presence'
import {
  openGitHubInstall,
  readGitHubInstallRecord,
  resetGitHubInstallForTests,
  resumeGitHubInstall
} from '@/lib/bot-github-install-record'
import { readGitHubAwait } from '@/lib/bot-github-state'
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'

const replacement = { ...marketing, id: 'bot-replacement', name: 'Replacement bot' }
const response = { ok: true, value: {
  installUrl: 'https://fixture.invalid/github/install',
  account: { userId: '42', login: 'fixture-owner' },
  installations: [stablyai], defaultBotId: null
} }
let release: (() => void) | undefined
const expectedWaiting = EXPECTED_WAITING

export const replacementAfterResume = defineFixture({
  width: 1000,
  setup: () => {
    stubGitHub({ bot: replacement, with: [stablyai] })
    resetGitHubInstallForTests()
    let first = true
    Reflect.set(window.api, 'botGitHub', {
      state: () => {
        if (!first) return Promise.resolve(response)
        first = false
        return new Promise(resolve => { release = () => resolve(response) })
      },
      cancelConnect: async () => undefined
    })
    withBotConnectorRuntime(window.api)
    localStorage.setItem(GITHUB_INSTALL_STORAGE_KEY, JSON.stringify({
      bot: { hostId: 'local', id: marketing.id }, botName: marketing.name,
      surface: 'dialog', wasOn: false, turnedOn: false, before: [stablyai],
      inSystemBrowser: false, waiting: true
    }))
    resumeGitHubInstall()
    openGitHubInstall(replacement)
  },
  render: () => <Setup />,
  interact: async () => {
    for (let i = 0; i < 100 && !release; i++) await settle(50)
    if (!release) throw new Error('Restored setup did not issue its deferred RPC')
    release()
    // Wait for the real dialog to render the resolved host data and update state.
    for (let i = 0; i < 100; i++) {
      if ([...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Add')) break
      await settle(50)
    }
    await settle(150)
    const record = readGitHubInstallRecord()
    const waiting = record?.waiting === true
    const poll = readGitHubAwait('local') === 'checking'
    // With an existing installation, the real turn-on dialog has no reason to start polling.
    // A stale wait changes its close control into minimize, despite Add already being available.
    const minimize = !!document.querySelector('button[aria-label="Minimize"]')
    const close = !!document.querySelector('button[aria-label="Close"]')
    const add = [...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Add')
    if (record?.bot.id !== replacement.id || waiting !== expectedWaiting || poll !== expectedWaiting || minimize !== expectedWaiting || close === expectedWaiting || !add) {
      throw new Error(JSON.stringify({ expectedWaiting, bot: record?.bot.id, waiting, poll, minimize, close, add, text: document.body.innerText }))
    }
    console.log('Replacement setup verified:', JSON.stringify({ waiting, poll, minimize, close, add }))
  }
})
