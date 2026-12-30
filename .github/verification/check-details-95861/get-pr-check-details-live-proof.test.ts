import { expect, it, vi } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { getPRCheckDetails } from './get-pr-check-details'
import { mapRestCheckRun } from './pr-checks-response-mapping'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: vi.fn() }))
vi.mock('../../repositories/github-api-repository', () => ({
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'stablyai', repo: 'orca', host: 'github.com' }, ghOptions: {}
  })
}))

it('replays real REST metadata captured from public PR #95883 through both production read paths', async () => {
  const live = JSON.parse(readFileSync('../orca-check-details-95861-evidence/real-head-checks.json','utf8')).check_runs
  const checks = [
    live.find((c: any) => c.status === 'in_progress' && c.conclusion === null),
    live.find((c: any) => c.status === 'completed' && c.conclusion === 'success'),
    live.find((c: any) => c.status === 'completed' && c.conclusion === 'skipped')
  ].filter(Boolean)
  const results = []
  for (const payload of checks) {
    vi.mocked(ghExecFileAsync).mockImplementation(async (argv) => ({
      stdout: JSON.stringify(argv[1]?.includes('/annotations') ? [] : argv[1]?.includes('/actions/runs/') ? { jobs: [], total_count: 0 } : payload), stderr: ''
    }))
    const row = mapRestCheckRun(payload)
    const details = await getPRCheckDetails('/repo', {checkRunId:payload.id})
    results.push({id: payload.id, url:payload.html_url, raw:{status:payload.status,conclusion:payload.conclusion}, row, details})
  }
  writeFileSync('../orca-check-details-95861-evidence/'+ process.env.PROOF_PHASE +'-live.json', JSON.stringify(results, null, 2))
  expect(results[0]?.row.conclusion).toBe('pending')
  expect(results[0]?.details?.conclusion).toBe('pending')
})
