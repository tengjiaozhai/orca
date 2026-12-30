import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { Toaster } from '@/components/ui/sonner'
import type { GitCommitActionResult } from '#shared/git/commands/git-commit-action'
import { gitGraphActionMessage, gitGraphActionOutcome } from './git-graph-commit-action-copy'
import data from './CommitCollisionProof.data.json'

function ActualResult({ result }: { result: GitCommitActionResult }) {
  useEffect(() => {
    toast.message(gitGraphActionOutcome(result, 'cherry-pick'), {
      description: gitGraphActionMessage(result),
      duration: Number.POSITIVE_INFINITY
    })
    return () => { toast.dismiss() }
  }, [result])
  return <><div className="h-[220px]" /><Toaster closeButton position="top-left" /></>
}
export const before = defineFixture({
  width: 480,
  render: () => <ActualResult result={data.before as GitCommitActionResult} />
})
export const after = defineFixture({
  width: 480,
  render: () => <ActualResult result={data.after as GitCommitActionResult} />
})
