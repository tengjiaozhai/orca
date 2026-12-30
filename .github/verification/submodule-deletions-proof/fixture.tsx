import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { UncommittedEntryRow } from './uncommitted-entry-row'
import { buildSubmoduleChildEntry } from './submodule-expansion'
import data from './SubmoduleDeletionProof.data.json'

function fixture(phase: 'before' | 'after', kind: 'clean' | 'local') {
  const entries = data[phase][kind] as GitStatusEntry[]
  return defineFixture({
    width: 452,
    render: () => (
      <div className="flex flex-col bg-sidebar text-foreground">
        <div className="px-3 py-2 text-xs font-medium">Expanded vendor/sdk</div>
        {entries.map((raw) => {
          const entry = buildSubmoduleChildEntry('vendor/sdk', raw, 'unstaged')
          const key = entry.area + ':' + entry.path
          return (
            <UncommittedEntryRow
              key={key}
              entryKey={key}
              entry={entry}
              currentWorktreeId="fixture-workspace"
              worktreePath="/workspace/project"
              depth={1}
              onRevealInExplorer={() => {}}
              onOpen={() => {}}
              onStage={async () => {}}
              onResolveConflict={async () => {}}
              onUnstage={async () => {}}
              onDiscard={() => {}}
              commentCount={0}
            />
          )
        })}
      </div>
    )
  })
}
export const localBefore = fixture('before', 'local')
export const localAfter = fixture('after', 'local')
export const cleanBefore = fixture('before', 'clean')
export const cleanAfter = fixture('after', 'clean')
