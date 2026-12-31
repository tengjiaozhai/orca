// @vitest-environment happy-dom
// Regression: changing Replace in editor in Settings left the writable source editor without its configured command.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { installMonacoEditorReplaceShortcut } from './editor-shortcuts'

const initialKeybindings = useAppStore.getState().keybindings

afterEach(() => {
  useAppStore.setState({ keybindings: initialKeybindings })
  vi.restoreAllMocks()
})

function makeEditor() {
  const target = document.createElement('div')
  const run = vi.fn()
  const getAction = vi.fn(() => ({ run }))
  return { target, run, getAction, getContainerDomNode: () => target }
}

function press(target: HTMLElement, key: string, options: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', {
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...options
  })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

describe('writable source editor Replace shortcut', () => {
  it('honors a saved chord, consumes the displaced default, and leaves normal keys alone', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Linux')
    useAppStore.setState({ keybindings: { 'editor.replace': ['Mod+Alt+H'] } })
    const editor = makeEditor()
    const dispose = installMonacoEditorReplaceShortcut(editor, () => true)

    expect(press(editor.target, 'h', { altKey: true })).toBe(true)
    expect(editor.getAction).toHaveBeenCalledWith('editor.action.startFindReplaceAction')
    expect(editor.run).toHaveBeenCalledTimes(1)
    expect(press(editor.target, 'h')).toBe(true)
    expect(press(editor.target, 'h', { altKey: true, repeat: true })).toBe(true)
    expect(press(editor.target, 'f')).toBe(false)
    expect(editor.run).toHaveBeenCalledTimes(1)

    dispose()
    expect(press(editor.target, 'h', { altKey: true })).toBe(false)
  })

  it('leaves native defaults and readonly surfaces untouched', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Linux')
    useAppStore.setState({ keybindings: {} })
    const editor = makeEditor()
    const dispose = installMonacoEditorReplaceShortcut(editor, () => true)
    expect(press(editor.target, 'h')).toBe(false)
    dispose()

    useAppStore.setState({ keybindings: { 'editor.replace': ['Mod+Alt+H'] } })
    const disposeReadOnly = installMonacoEditorReplaceShortcut(editor, () => false)
    expect(press(editor.target, 'h', { altKey: true })).toBe(false)
    expect(editor.run).not.toHaveBeenCalled()
    disposeReadOnly()
  })
})
