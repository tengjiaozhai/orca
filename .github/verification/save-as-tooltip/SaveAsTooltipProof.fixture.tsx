import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { UntitledFileRenameDialog as Before } from './UntitledFileRenameDialog.proof-original'
import { UntitledFileRenameDialog as After } from './UntitledFileRenameDialog'
const root = '/home/dev/workspaces/remote-project'
type Proof = { picks: number; saves: string[] }
const proof = () => (window as unknown as { __saveAsProof: Proof }).__saveAsProof
function setup() {
  (window as unknown as { __saveAsProof: Proof }).__saveAsProof = {picks: 0, saves: []}
  window.api.shell.pickDirectory = async () => {
    proof().picks++
    return root + '/picked'
  }
}
function state(Dialog: typeof Before, remote: boolean) {
  return {
    width: 560,
    setup,
    render: () => (
      <Dialog open currentName="untitled-1.md" worktreePath={root}
        disableBrowse={remote} onClose={() => {}} onConfirm={p => proof().saves.push(p)} />
    )
  }
}
export const remoteBefore = defineFixture(state(Before, true))
export const remoteAfter = defineFixture(state(After, true))
export const localBefore = defineFixture(state(Before, false))
export const localAfter = defineFixture(state(After, false))
