import { defineFixture } from '@/component-fixtures/component-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { setRendererUiLanguage, translate } from '@/i18n/i18n'
import type { GitLabJobTraceResult, GitLabPipelineJob, GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import GitLabItemDialog from './GitLabItemDialog'
import rawHostData from './trace-head-fixture-data.json?raw'

const expectedFixed = EXPECTED_FIXED_PLACEHOLDER
const data: { big: GitLabJobTraceResult; small: GitLabJobTraceResult } = JSON.parse(rawHostData)
const marker = '[Earlier log output omitted: this job log is too large to load in full.]'
const localizedMarker = '[先前的日誌輸出已省略：此作業日誌過大，無法完整載入。]'
if (!data.big.ok || !data.small.ok) throw Error('Host capture did not succeed')
const big = data.big
const small = data.small
const item: GitLabWorkItem = {
  id: 'gitlab-mr-1', type: 'mr', number: 1, title: 'Synthetic build review',
  state: 'opened', url: '', labels: [], updatedAt: '', author: null, repoId: 'fixture'
}
const job: GitLabPipelineJob = {
  id: 42, name: 'build fixture', stage: 'build', status: 'failed',
  duration: 42, webUrl: ''
}
let requests = 0
function setup(result: GitLabJobTraceResult) {
  requests = 0
  Object.assign(window.api, { gl: {
    workItemDetails: async () => ({ item, body: '', comments: [], pipelineJobs: [job] }),
    listAssignableUsers: async () => [],
    listLabels: async () => [],
    jobTrace: async (args: { jobId: number; repoId: string }) => {
      if (args.jobId !== 42 || args.repoId !== 'fixture') throw Error('Unexpected source/job route')
      requests++
      return result
    }
  } })
}
function render() {
  return <GitLabItemDialog item={item} repoPath="/fixture/repo" repoId="fixture" onClose={() => {}} onItemChanged={() => {}} />
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until<T>(step: string, check: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 160; i++) {
    const result = check()
    if (result) return result
    await wait(25)
  }
  throw Error('Expected GitLab UI not shown: ' + step)
}
function scenario(result: GitLabJobTraceResult, language: 'en' | 'zh-Hant', shouldTranslate: boolean) {
  if (!result.ok) throw Error('Unexpected host failure')
  return {
    width: 900,
    store: { settings: { ...getDefaultSettings('/home/fixture'), uiLanguage: language, botsEnabled: false } },
    setup: () => setup(result),
    render,
    interact: async (frame: HTMLElement) => {
      const doc = frame.ownerDocument
      await setRendererUiLanguage(language)
      const label = translate('auto.components.GitLabItemDialog.02cbe2de44', 'Pipeline')
      const tab = await until('Pipeline tab with job-count badge', () => [...doc.querySelectorAll<HTMLElement>('[role=tab]')].find(b => b.textContent?.trim().startsWith(label) && b.id.endsWith('-trigger-pipeline')))
      tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      tab.click()
      await until('selected Pipeline tab', () => tab.getAttribute('aria-selected') === 'true' ? true : null)
      const button = await until('build fixture job', () => [...doc.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'build fixture'))
      button.click()
      const pre = await until('job trace pre', () => doc.querySelector('pre'))
      const expected = shouldTranslate ? localizedMarker + result.trace.slice(marker.length) : result.trace
      if (pre.textContent !== expected || requests !== 1) throw Error(JSON.stringify({
        language, shouldTranslate, requests, actualLength: pre.textContent?.length, expectedLength: expected.length, firstLine: pre.textContent?.split('\n')[0]?.slice(0, 100)
      }))
      if (!shouldTranslate && result.trace.startsWith(marker+'\n') && !pre.textContent.startsWith(marker+'\n')) throw Error('Host fallback was modified')
      console.log('GitLab pipeline trace verified', JSON.stringify({ language, shouldTranslate, requests, chars: expected.length, firstLine: expected.split('\n')[0].slice(0, 100) }))
    }
  }
}
export const omittedZhHant = defineFixture(scenario(big, 'zh-Hant', expectedFixed))
export const normalZhHant = defineFixture(scenario(small, 'zh-Hant', false))
export const oldHostZhHant = defineFixture(scenario({ ok: true, trace: big.trace }, 'zh-Hant', false))
export const unknownCodeZhHant = defineFixture(scenario({ ...big, traceHeadCode: 'futureCode' }, 'zh-Hant', false))
export const ordinaryLogZhHant = defineFixture(scenario({ ok: true, trace: marker+'\nordinary job output\n' }, 'zh-Hant', false))
export const omittedEnglish = defineFixture(scenario(big, 'en', false))
