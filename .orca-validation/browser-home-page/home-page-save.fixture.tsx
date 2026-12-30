import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BrowserPane } from './BrowserPane'
import { useAppStore } from '@/store/index'

const settings = getDefaultSettings('/home/fixture')
const prior = 'https://previous.invalid/'
const expectedFixed = EXPECTED_FIXED_PLACEHOLDER
let saved: string | null = prior
let writes = 0

function setup() {
  saved = prior
  writes = 0
  window.api.ui.set = async patch => {
    if ('browserDefaultUrl' in patch) {
      saved = patch.browserDefaultUrl ?? null
      writes++
    }
  }
}

function render() {
  return <BrowserPane settings={settings} updateSettings={() => {}} />
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until<T>(get: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 160; i++) {
    const item = get()
    if (item) return item
    await wait(25)
  }
  throw Error('Expected UI not shown')
}

function scenario(value: string, expected: string | null, shouldWrite: boolean) {
  return {
    width: 740,
    store: { settings, settingsSearchQuery: 'Default home page', browserDefaultUrl: prior },
    setup,
    render,
    interact: async (frame: HTMLElement) => {
      const input = await until(() => frame.querySelector<HTMLInputElement>('input[placeholder="https://google.com"]'))
      if (input.value !== prior) throw Error('Prior home page is not loaded: ' + input.value)
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      if (!nativeSetter) throw Error('Native input setter unavailable')
      nativeSetter.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(100)
      const button = await until(() => input.closest('form')?.querySelector<HTMLButtonElement>('button[type=submit]'))
      button.click()
      if (shouldWrite) await until(() => writes === 1 ? true : null)
      await wait(150)
      const observed = {
        stored: useAppStore.getState().browserDefaultUrl,
        saved,
        writes,
        input: input.value,
        status: button.textContent?.trim()
      }
      const expectedInput = shouldWrite ? (expected ?? '') : value
      const expectedStatus = shouldWrite ? 'Saved' : 'Save'
      if (observed.stored !== expected || observed.saved !== expected || writes !== (shouldWrite ? 1 : 0) || observed.input !== expectedInput || observed.status !== expectedStatus) {
        throw Error(JSON.stringify({ value, expected, expectedInput, expectedStatus, observed }))
      }
      console.log('home page setting verified', JSON.stringify({ value, expectedFixed, observed }))
    }
  }
}

export const blank = defineFixture(scenario('about:blank', expectedFixed ? null : prior, expectedFixed))
export const canonical = defineFixture(scenario('data:text/html,', expectedFixed ? null : prior, expectedFixed))
export const empty = defineFixture(scenario('', null, true))
export const https = defineFixture(scenario('https://another.invalid/', 'https://another.invalid/', true))
export const unsafe = defineFixture(scenario('javascript:alert(1)', prior, false))
