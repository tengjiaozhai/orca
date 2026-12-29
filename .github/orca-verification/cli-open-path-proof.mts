import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
const { CORE_HANDLERS } = await import(path.join(process.cwd(), 'src/cli/runtime/commands/cli-lifecycle-handlers.ts'))
const root = mkdtempSync(path.join(os.tmpdir(), 'orca-open-path-'))
try {
  const plain = path.join(root, 'project')
  const literal = plain + '\\'
  mkdirSync(plain)
  mkdirSync(literal)
  assert.notEqual(realpathSync(plain), realpathSync(literal))
  const row = (id: string, projectPath: string) => ({ id, path: projectPath, displayName: id })
  const both = [row('plain', plain), row('literal', literal)]
  async function run(selector: string, repos: typeof both) {
    const claims: string[] = []
    const client = {
      getCliStatus: async () => ({ result: { runtime: { reachable: true } } }),
      call: async (method: string, arg: any) => {
        if (method === 'repo.list') return { result: { repos } }
        if (method === 'window.claim') {
          claims.push(arg.item.repoId)
          return { result: { ok: true, windowKey: 'fixture-window' } }
        }
        throw Error('Unexpected RPC ' + method)
      }
    }
    try {
      await CORE_HANDLERS.open({cwd: root, json: false, flags: new Map([['new-window',true],['project','path:' + selector]]), client} as any)
    } catch (error: any) {
      return { error: error.code, claims }
    }
    return { claims }
  }
  const actual = {
    plain: await run(plain, both),
    literal: await run(literal, both),
    missing: await run(literal, [both[0]]),
    slash: await run(plain + '/', [both[0]])
  }
  console.log(JSON.stringify(actual))
  assert.deepEqual(actual, process.argv[2] === 'before'
    ? {plain:{error:'invalid_argument',claims:[]}, literal:{error:'invalid_argument',claims:[]},missing:{claims:['plain']},slash:{claims:['plain']}}
    : {plain:{claims:['plain']},literal:{claims:['literal']},missing:{error:'selector_not_found',claims:[]},slash:{claims:['plain']}})
} finally {
  rmSync(root, {recursive:true,force:true})
}
