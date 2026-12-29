import { createWebPlatformApi } from '../../src/renderer/src/web/preload-api/host-capabilities/web-platform-api'
import { getWebKeybindingPlatform } from '../../src/renderer/src/web/preload-api/keybindings/web-keybindings-api'
import { formatKeybindingList } from '../../src/shared/keybindings/formatting'
import { keybindingMatchesInput } from '../../src/shared/keybindings/matching-input'
import { getKeybindingDefinition } from '../../src/shared/keybindings/definitions'
const platform = getWebKeybindingPlatform()
const chords = getKeybindingDefinition('worktree.quickOpen')!.defaultBindings[platform]
const results = { platform: createWebPlatformApi().platform!.get().platform, keybindingPlatform: platform, quickOpen: formatKeybindingList(chords, platform), ctrlP: null as boolean | null, metaP: null as boolean | null }
const title = document.createElement('h1'); title.textContent = 'Orca web shortcut fixture'
const explanation = document.createElement('p'); explanation.textContent = 'Actual Orca platform, default shortcut, formatter and matcher; controlled browser user-agent.'
const output = document.createElement('pre');output.id='result';document.body.append(title, explanation, output);const render = () => {output.textContent = JSON.stringify(results,null,2)};render()
window.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() !== 'p') return
  event.preventDefault()
  const matched = chords.some(c => keybindingMatchesInput(c,event,platform))
  if (event.ctrlKey && !event.metaKey) results.ctrlP=matched
  if (event.metaKey && !event.ctrlKey) results.metaP=matched
  render()
})
