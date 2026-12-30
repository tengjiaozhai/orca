import { defineFixture } from '../../../component-fixtures/component-fixture'
import { CreateProjectParentBrowser } from '../project-admission/create/CreateProjectLocationField'
import { Dialog, DialogContent } from '@/components/ui/dialog'
const initialPath = '/root/typed'
const expectedDisabled = EXPECTED_DISABLED_PLACEHOLDER
let selected: string[] = []
let closed = 0
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until<T>(get: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 160; i++) {
    const item = get()
    if (item) return item
    await wait(25)
  }
  throw Error('Expected UI not shown')
}
function setup(mode: 'initialError' | 'validEmpty' | 'navigationError') {
  selected = []
  closed = 0
  window.api.ssh.browseDir = async ({ dirPath }) => {
    if (mode === 'initialError' || dirPath === initialPath + '/denied') {
      throw new Error('Permission denied')
    }
    return {
      resolvedPath: initialPath,
      entries: mode === 'validEmpty' ? [] : [{ name: 'denied', isDirectory: true }],
      pathFlavor: 'posix'
    }
  }
}
const render = () => (
  <Dialog open>
    <DialogContent showCloseButton={false}>
      <CreateProjectParentBrowser sshTargetId="fixture" createParent={initialPath}
        onParentChange={path => selected.push(path)} onClose={() => closed++} />
    </DialogContent>
  </Dialog>
)
async function assertSelection(doc: Document, status: string, disabled: boolean, expectedPath: string) {
  await until(() => doc.body.textContent?.includes(status) ? true : null)
  const button = await until(() => [...doc.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Select folder'))
  if (button.disabled !== disabled) throw Error(JSON.stringify({ disabled: button.disabled, expectedDisabled: disabled, body: doc.body.textContent }))
  // Keep the actual picker mounted for its screenshot; record its real parent-change/close callbacks.
  button.click()
  if (JSON.stringify(selected) !== JSON.stringify(disabled ? [] : [expectedPath]) || closed !== (disabled ? 0 : 1)) {
    throw Error(JSON.stringify({ selected, closed, disabled, expectedPath }))
  }
  console.log('parent selection verified', JSON.stringify({ selected, closed, disabled, status }))
}
export const initialError = defineFixture({
  width: 600,
  setup: () => setup('initialError'),
  render,
  interact: frame => assertSelection(frame.ownerDocument, 'Permission denied', expectedDisabled, '')
})
export const navigationError = defineFixture({
  width: 600,
  setup: () => setup('navigationError'),
  render,
  interact: async frame => {
    const doc = frame.ownerDocument
    const row = await until(() => [...doc.querySelectorAll<HTMLButtonElement>('[role=option]')].find(b=>b.textContent?.includes('denied')))
    row.click()
    await assertSelection(doc, 'Permission denied', false, initialPath)
  }
})
export const validEmpty = defineFixture({
  width: 600,
  setup: () => setup('validEmpty'),
  render,
  interact: frame => assertSelection(frame.ownerDocument, 'Empty directory', false, initialPath)
})
