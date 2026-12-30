import { defineFixture } from '@/component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import type { BrowserPasswordEntrySummary, BrowserPasswordEntryEditResult } from '../../../../../../shared/browser/passwords/browser-passwords-types'
import { BrowserPasswordsSection } from './BrowserPasswordsSection'

const expectedFixed = EXPECTED_FIXED_PLACEHOLDER
type Mode = 'replace' | 'normal' | 'cancel'
let entries: BrowserPasswordEntrySummary[] = []
let reads = 0
let requests = 0
let resolveSave: (result: BrowserPasswordEntryEditResult) => void
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function until<T>(check: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 160; i++) {
    const result = check()
    if (result) return result
    await pause(25)
  }
  throw Error('Expected password settings UI not shown')
}

function setup() {
  entries = []
  reads = 0
  requests = 0
  const pending = new Promise<BrowserPasswordEntryEditResult>(resolve => { resolveSave = resolve })
  Object.assign(window.api, { browserPasswords: {
    getStatus: async () => ({ availability: { available: true }, reauthMethod: 'none' }),
    list: async () => { reads++; return entries },
    listNever: async () => [],
    addEntry: async ({ site, username }: { site: string; username: string }) => {
    requests++
    const result = await pending
    if (result.ok) {
      const now = Date.now()
      entries = [{ id: 'fixture-first', origin: 'https://' + site, username, createdAt: now, updatedAt: now, lastUsedAt: null }]
    }
      return result
    }
  } })
  const statusMethod = window.api.browserPasswords.getStatus
  if (statusMethod !== window.api.browserPasswords.getStatus) throw Error('Synthetic browserPasswords namespace not installed')
}

function render() {
  return (
    <ConfirmationDialogProvider>
      <div className="settings-view-shell p-4">
        <BrowserPasswordsSection browserProfileId="default" profileLabel="Default" settings={{}} updateSettings={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  )
}

function scenario(mode: Mode, successful: boolean) {
  return {
    width: 720,
    setup,
    render,
    interact: async (frame: HTMLElement) => {
      const doc = frame.ownerDocument
      const button = (label: string) => [...doc.querySelectorAll('button')].find(b => b.textContent?.trim() === label)
      const click = async (label: string) => {
        const b = await until(() => { const candidate = button(label); return candidate && !candidate.disabled ? candidate : null })
        b.click()
        await pause(70)
      }
      const type = async (id: string, value: string) => {
        const input = await until(() => doc.getElementById(id) as HTMLInputElement | null)
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        if (!setter) throw Error('Native input setter unavailable')
        setter.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await pause(70)
      }
      const input = (id: string) => doc.getElementById(id) as HTMLInputElement | null
      await click('Add')
      await type('browser-password-site', 'first.invalid')
      await type('browser-password-username', 'synthetic-a')
      await type('browser-password-password', 'fixture-only-a')
      await click('Save')
      if (requests !== 1 || button('Save')?.disabled !== true) throw Error('First save was not pending')
      if (mode !== 'normal') {
        await click('Cancel')
        await until(() => !input('browser-password-site') ? true : null)
        if (mode === 'replace') {
          await click('Add')
          await type('browser-password-site', 'second.invalid')
          await type('browser-password-username', 'synthetic-b')
          await type('browser-password-password', 'fixture-only-b')
        }
      }
      resolveSave(successful ? { ok: true } : { ok: false, reason: 'duplicate' })
      if (successful) await until(() => reads === 2 && doc.body.textContent?.includes('first.invalid') ? true : null)
      await pause(250)
      const expectedOpen = successful ? mode === 'replace' && expectedFixed : mode !== 'cancel'
      const actualOpen = Boolean(input('browser-password-site'))
      const expectedSite = mode === 'replace' ? 'second.invalid' : 'first.invalid'
      const expectedUser = mode === 'replace' ? 'synthetic-b' : 'synthetic-a'
      const expectedDummy = mode === 'replace' ? 'fixture-only-b' : 'fixture-only-a'
      const draftIntact = !expectedOpen || (input('browser-password-site')?.value === expectedSite &&
        input('browser-password-username')?.value === expectedUser &&
        input('browser-password-password')?.value === expectedDummy &&
        input('browser-password-password')?.type === 'password')
      const savedListed = Boolean(doc.body.textContent?.includes('first.invalid'))
      const errorVisible = Boolean(doc.body.textContent?.includes('A password for this username is already saved for this site.'))
      if (actualOpen !== expectedOpen || !draftIntact || reads !== (successful ? 2 : 1) || savedListed !== successful || requests !== 1 || errorVisible !== (!successful && mode === 'normal')) {
        throw Error(JSON.stringify({ mode, successful, actualOpen, expectedOpen, draftIntact, reads, savedListed, requests, errorVisible }))
      }
      console.log('password dialog race verified', JSON.stringify({ mode, successful, actualOpen, draftIntact, reads, savedListed, requests, errorVisible }))
    }
  }
}

export const replaceSuccess = defineFixture(scenario('replace', true))
export const replaceFailure = defineFixture(scenario('replace', false))
export const normalSuccess = defineFixture(scenario('normal', true))
export const normalFailure = defineFixture(scenario('normal', false))
export const cancelSuccess = defineFixture(scenario('cancel', true))
export const cancelFailure = defineFixture(scenario('cancel', false))
