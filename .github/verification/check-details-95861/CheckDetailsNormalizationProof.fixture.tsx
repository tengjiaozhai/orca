import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CheckRunDetailsPanel } from './CheckRunDetailsPanel'
import type { PRCheckDetail, PRCheckRunDetails } from '../../../../../../shared/github/checks/check-types'
const row = {"name": "test / tests node 24 26/40", "status": "in_progress", "conclusion": "pending", "url": "https://github.com/stablyai/orca/actions/runs/52753100447/job/163274887029", "startedAt": "2026-12-30T12:47:54Z", "checkRunId": 163274887029, "workflowRunId": 52753100447} as PRCheckDetail
const before = {"name": "test / tests node 24 26/40", "status": "in_progress", "conclusion": null, "url": "https://github.com/stablyai/orca/actions/runs/52753100447/job/163274887029", "detailsUrl": "https://github.com/stablyai/orca/actions/runs/52753100447/job/163274887029", "startedAt": "2026-12-30T12:47:54Z", "completedAt": null, "title": null, "summary": null, "text": null, "annotations": [], "jobs": []} as PRCheckRunDetails
const after = {"name": "test / tests node 24 26/40", "status": "in_progress", "conclusion": "pending", "url": "https://github.com/stablyai/orca/actions/runs/52753100447/job/163274887029", "detailsUrl": "https://github.com/stablyai/orca/actions/runs/52753100447/job/163274887029", "startedAt": "2026-12-30T12:47:54Z", "completedAt": null, "title": null, "summary": null, "text": null, "annotations": [], "jobs": []} as PRCheckRunDetails
// A prior failure visible in the row, with the captured real in-progress check details as they arrive.
// The stale row is a controlled comparison, not a claim of a live GitHub rerun.
const staleFailure = { ...row, status: 'completed', conclusion: 'failure' } as PRCheckDetail
const panel = (check: PRCheckDetail, details: PRCheckRunDetails) => (
  <div style={{height: 340}}><CheckRunDetailsPanel check={check} details={details} loading={false} error={null} openUrl={null} worktreeId={null} /></div>
)
export const staleRowBefore = defineFixture({ width: 760, render: () => panel(staleFailure,before) })
export const staleRowAfter = defineFixture({ width: 760, render: () => panel(staleFailure,after) })
export const actualPendingBefore = defineFixture({ width: 760, render: () => panel(row,before) })
export const actualPendingAfter = defineFixture({ width: 760, render: () => panel(row,after) })
