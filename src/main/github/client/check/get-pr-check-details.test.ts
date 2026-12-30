import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { getPRCheckDetails } from './get-pr-check-details'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../repositories/github-api-repository', () => ({
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'acme', repo: 'widgets', host: 'github.com' },
    ghOptions: {}
  })
}))

// The details RPC and the checks list must use the same wire vocabulary; otherwise
// each polling refresh discards loaded details and can hide the failure action.
it('normalizes a check detail response while preserving absent check metadata', async () => {
  for (const [status, conclusion, expectedStatus, expectedConclusion] of [
    ['in_progress', null, 'in_progress', 'pending'],
    ['waiting', null, 'queued', 'pending'],
    ['completed', 'stale', 'completed', 'failure'],
    ['completed', 'success', 'completed', 'success']
  ] as const) {
    vi.mocked(ghExecFileAsync).mockImplementation(async (argv) => ({
      stdout: JSON.stringify(
        argv[1]?.includes('/annotations')
          ? []
          : {
              name: 'test',
              status,
              conclusion,
              output: { annotations_count: 0 }
            }
      ),
      stderr: ''
    }))
    expect(await getPRCheckDetails('/repo', { checkRunId: 42 })).toMatchObject({
      status: expectedStatus,
      conclusion: expectedConclusion
    })
  }
  expect(await getPRCheckDetails('/repo', { checkName: 'legacy status' })).toMatchObject({
    status: null,
    conclusion: null
  })
})
