import { isUtf8 } from 'node:buffer'
import { lstat } from 'node:fs/promises'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { exitedWithCode1 } from '#shared/git/branches/git-optional-stdout'
import type { GitCommitAction } from '#shared/git/commands/git-commit-action'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { createLocalGitObjectQuarantine } from '../../objects/local-git-object-quarantine'
import { bulkPathspecCommands } from '../../source-control/git-pathspec'
import {
  ignoreAbsence,
  parentGitPaths,
  worktreeHostPaths
} from '../../source-control/mutations/tracked-restore-guard'

const PATH_INSPECTION_ERROR = 'Could not inspect the paths this commit would change.'
const FULL_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const DIFF_ARGS = [
  'diff-tree',
  '--no-commit-id',
  '--raw',
  '-r',
  '-z',
  '--root',
  '--no-renames',
  '--no-abbrev',
  '--diff-filter=AMT'
]

/** Git can store non-UTF-8 names. Refuse rather than querying a replacement-character path. */
async function readExactUtf8(args: string[], execution: GitExecOptions): Promise<string> {
  const { stdout } = await gitExecFileAsyncBuffer(args, execution)
  if (!isUtf8(stdout)) {
    throw new Error(PATH_INSPECTION_ERROR)
  }
  return stdout.toString('utf8')
}

type Collision = { path: string; mayBeRenamed: boolean }

async function readCollision(
  refs: string[],
  execution: GitExecOptions,
  ignoreCase: boolean
): Promise<Collision | undefined> {
  const stdout = await readExactUtf8([...DIFF_ARGS, ...refs, '--'], execution)
  const fields = stdout.split('\0')
  const files: string[] = []
  const modified = new Set<string>()
  const exactPaths = new Set<string>()
  const compare = (path: string) => (ignoreCase ? path.toLowerCase() : path)
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const mode = /^:[0-7]{6} ([0-7]{6}) /.exec(fields[i])?.[1]
    const path = fields[i + 1]
    if (!mode || !path) {
      throw new Error(PATH_INSPECTION_ERROR)
    }
    // A gitlink can reuse an existing directory; only a file at its path is in the way.
    if (mode === '160000') {
      exactPaths.add(path)
    } else {
      files.push(path)
      if (fields[i].endsWith(' M')) {
        modified.add(compare(path))
      }
    }
    for (const parent of parentGitPaths(path)) {
      exactPaths.add(parent)
    }
  }
  if (exactPaths.size) {
    const root = await readExactUtf8(['rev-parse', '--show-toplevel'], execution)
    const { toHostPath } = worktreeHostPaths(root.replace(/\r?\n$/, ''), {
      ...execution,
      wslDistro: wslDistroForCommand(execution.cwd, execution.wslDistro) ?? undefined
    })
    const blocked = await mapWithConcurrency([...exactPaths], 16, async (path) => {
      const stat = await lstat(toHostPath(path)).catch(ignoreAbsence)
      return stat && !stat.isDirectory() ? path : null
    })
    files.push(...blocked.filter((path): path is string => path !== null))
  }
  for (const args of bulkPathspecCommands(
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--full-name', '-z', '--'],
    [...new Set(files)],
    execution.cwd,
    execution,
    (path) => `:(top,literal${ignoreCase ? ',icase' : ''})${path}`
  )) {
    const ignored = await readExactUtf8(args, execution)
    const path = ignored.split('\0').find(Boolean)
    if (path) {
      return { path, mayBeRenamed: modified.has(compare(path)) }
    }
  }
  return undefined
}

/** Only waive an apparent modified-path collision if Git proves a clean merge targets other paths. */
async function resolveRenamedCollision(
  collision: string,
  commit: string,
  parent: string,
  operation: GitCommitAction,
  execution: GitExecOptions,
  ignoreCase: boolean
): Promise<string | undefined> {
  try {
    // Explicit --merge-base for merge-tree is supported starting in Git 2.40.
    const { stdout: version } = await gitExecFileAsync(['--version'], execution)
    const [, major, minor] = /git version (\d+)\.(\d+)/.exec(version) ?? []
    if (!major || Number(major) < 2 || (Number(major) === 2 && Number(minor) < 40)) {
      return collision
    }
    const { stdout: status } = await gitExecFileAsync(
      ['status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none'],
      execution
    )
    if (status) {
      return collision
    }
    // A merge preview must not execute a configured merge driver before the user's action.
    const { stdout: mergeConfig } = await gitExecFileAsync(
      ['config', '--null', '--name-only', '--get-regexp', String.raw`^merge\.`],
      execution
    ).catch((error: unknown) => {
      if (exitedWithCode1(error)) {
        return { stdout: '', stderr: '' }
      }
      throw error
    })
    if (mergeConfig.split('\0').some((key) => key.endsWith('.driver'))) {
      return collision
    }
    const { stdout } = await gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], execution)
    const head = stdout.trim()
    if (!FULL_OID.test(head)) {
      return collision
    }
    return await createLocalGitObjectQuarantine(execution.cwd, execution).run(
      async (env, observeChildTermination) => {
        if (
          !env.GIT_OBJECT_DIRECTORY ||
          env.GIT_OBJECT_DIRECTORY === process.env.GIT_OBJECT_DIRECTORY
        ) {
          return collision
        }
        const mergeBase = operation === 'revert' ? commit : parent
        const other = operation === 'revert' ? parent : commit
        const { stdout: result } = await gitExecFileAsync(
          ['merge-tree', '--write-tree', `--merge-base=${mergeBase}`, head, other],
          { ...execution, env, observeChildTermination }
        )
        const tree = result.split(/\r?\n/, 1)[0]
        if (!FULL_OID.test(tree)) {
          return collision
        }
        return (await readCollision([head, tree], { ...execution, env }, ignoreCase))?.path
      }
    )
  } catch {
    // Older Git, a conflict, or an unavailable proof cannot waive protection.
    execution.signal?.throwIfAborted()
    return collision
  }
}

/** Unlike checkout, Git's sequencer has no --no-overwrite-ignore option. */
export async function findIgnoredCommitCollision(
  commit: string,
  parent: string | undefined,
  operation: GitCommitAction,
  execution: GitExecOptions
): Promise<string | undefined> {
  const { stdout } = await gitExecFileAsync(
    ['config', '--type=bool', '--default=false', '--get', 'core.ignorecase'],
    execution
  )
  const caseSetting = stdout.trim()
  if (caseSetting !== 'true' && caseSetting !== 'false') {
    throw new Error(PATH_INSPECTION_ERROR)
  }
  const ignoreCase = caseSetting === 'true'
  const collision = await readCollision(
    [...(operation === 'revert' ? ['-R'] : []), commit],
    execution,
    ignoreCase
  )
  return collision?.mayBeRenamed && parent && FULL_OID.test(parent)
    ? resolveRenamedCollision(collision.path, commit, parent, operation, execution, ignoreCase)
    : collision?.path
}
