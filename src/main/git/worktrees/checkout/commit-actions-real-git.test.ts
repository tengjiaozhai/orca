import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { configureSshSigning } from '../../ssh-signing-real-git.test-fixture'

import { readOperationInProgress } from '../../source-control/mutations/git-conflict-operation'
import { applyCommit, recoverSequencer } from './commit-actions'

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repoPath = ''

async function git(args: string[], cwd = repoPath): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function commitFile(name: string, content: string, message: string): Promise<string> {
  await writeFile(join(repoPath, name), content)
  await git(['add', name])
  await git(['commit', '-q', '-m', message])
  return git(['rev-parse', 'HEAD'])
}

beforeEach(async () => {
  scratchDir = await mkdtemp(join(tmpdir(), 'orca-commit-actions-'))
  repoPath = join(scratchDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q'])
  await git(['config', 'user.email', 'commit-actions@example.invalid'])
  await git(['config', 'user.name', 'Commit Actions'])
  // The reported trigger: log.showSignature makes `git show` also print the signature.
  await git(['config', 'log.showSignature', 'true'])
  configureSshSigning(repoPath)
  await git(['config', 'commit.gpgsign', 'true'])
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('applyCommit empty revert against the real Git binary', () => {
  it('refuses a revert retried while a multi-commit revert is paused at that commit', async () => {
    await commitFile('one.txt', 'one\n', 'one')
    const target = await commitFile('two.txt', 'two\n', 'two')
    const second = await commitFile('three.txt', 'three\n', 'three')
    const third = await commitFile('four.txt', 'four\n', 'four')
    await git(['revert', '--no-edit', target])
    await expect(git(['revert', '--no-edit', second, target, third])).rejects.toThrow()
    const head = await git(['rev-parse', 'HEAD'])

    const result = await applyCommit(repoPath, 'revert', target)

    expect(result).toEqual({
      outcome: 'refused',
      message: 'Finish or abort the revert in progress before trying again.'
    })
    expect(await git(['rev-parse', 'HEAD'])).toBe(head)
    expect(await readFile(join(repoPath, '.git', 'sequencer', 'todo'), 'utf8')).toContain('two')
  })
})

describe('paused cherry-pick sequence against the real Git binary', () => {
  it('refuses a Continue that would drop the step Git refused over local changes', async () => {
    await commitFile('a.txt', 'base\n', 'base a')
    await commitFile('b.txt', 'base\n', 'base b')
    await git(['checkout', '-q', '-b', 'side'])
    await commitFile('a.txt', 'side\n', 'side a')
    await commitFile('b.txt', 'side\n', 'side b')
    await git(['checkout', '-q', '-'])
    await writeFile(join(repoPath, 'b.txt'), 'local\n')
    await expect(git(['cherry-pick', 'HEAD..side'])).rejects.toThrow()
    const head = await git(['rev-parse', 'HEAD'])

    expect(await readOperationInProgress(repoPath)).toBe('cherry-pick')
    await expect(recoverSequencer(repoPath, 'cherry-pick', 'continue')).rejects.toThrow(
      /would skip it/
    )
    expect(await git(['rev-parse', 'HEAD'])).toBe(head)
    expect(await readFile(join(repoPath, '.git', 'sequencer', 'todo'), 'utf8')).toMatch(
      /^pick \S+ side b\n/
    )
  })
})

describe('shallow-clone boundary revert guard against the real Git binary', () => {
  it('refuses reverting a shallow-clone boundary commit whose real parent is missing', async () => {
    await commitFile('keep.txt', 'v1\n', 'initial')
    await commitFile('edit.txt', 'v2\n', 'second')

    const shallowPath = join(repoPath, '..', 'shallow-clone')
    await execFileAsync('git', ['clone', '--depth=1', pathToFileURL(repoPath).href, shallowPath])
    const shallowHead = (
      await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: shallowPath })
    ).stdout.trim()

    const result = await applyCommit(shallowPath, 'revert', shallowHead)

    expect(result).toEqual({
      outcome: 'refused',
      message:
        "Can't revert a shallow-clone boundary commit because its parent isn't in local history. Fetch more history first."
    })
    const headAfter = (
      await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: shallowPath })
    ).stdout.trim()
    expect(headAfter).toBe(shallowHead)
  })

  it('refuses cherry-picking a shallow-clone boundary commit while still allowing a true root commit', async () => {
    await commitFile('keep.txt', 'v1\n', 'initial')
    await commitFile('edit.txt', 'v2\n', 'second')

    const shallowPath = join(repoPath, '..', 'shallow-cherry-pick')
    await git(['clone', '--depth=1', pathToFileURL(repoPath).href, shallowPath], scratchDir)
    await git(['config', 'user.email', 'commit-actions@example.invalid'], shallowPath)
    await git(['config', 'user.name', 'Commit Actions'], shallowPath)
    const shallowHead = await git(['rev-parse', 'HEAD'], shallowPath)
    await git(['rm', '-q', 'keep.txt'], shallowPath)
    await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'delete keep'], shallowPath)
    const afterDelete = await git(['rev-parse', 'HEAD'], shallowPath)

    const refused = await applyCommit(shallowPath, 'cherry-pick', shallowHead)

    expect(refused.outcome).toBe('refused')
    expect(await git(['rev-parse', 'HEAD'], shallowPath)).toBe(afterDelete)
    await expect(readFile(join(shallowPath, 'keep.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })

    const defaultBranch = await git(['branch', '--show-current'])
    await git(['checkout', '-q', '--orphan', 'independent'])
    await git(['rm', '-rf', '-q', '.'])
    const trueRoot = await commitFile('root-only.txt', 'root\n', 'true root')
    await git(['checkout', '-q', defaultBranch])

    const landed = await applyCommit(repoPath, 'cherry-pick', trueRoot)

    expect(landed.outcome).toBe('landed')
    expect(await git(['show', 'HEAD:root-only.txt'])).toBe('root')
  })
})

describe('applyCommit protects ignored local files', () => {
  it.each(['cherry-pick', 'revert'] as const)(
    'refuses %s before overwriting ignored local content and allows retry after moving it',
    async (operation) => {
      await commitFile('README.md', 'project\n', 'initial')
      let target: string
      if (operation === 'cherry-pick') {
        const branch = await git(['branch', '--show-current'])
        await git(['checkout', '-qb', 'side'])
        target = await commitFile('config.env', 'incoming\n', 'add shared config')
        await git(['checkout', '-q', branch])
      } else {
        await commitFile('config.env', 'incoming\n', 'add shared config')
        await git(['rm', 'config.env'])
        await git(['commit', '-qm', 'remove shared config'])
        target = await git(['rev-parse', 'HEAD'])
      }
      await writeFile(join(repoPath, '.git', 'info', 'exclude'), '*.env\n')
      await writeFile(join(repoPath, 'config.env'), 'local only\n')
      const before = await git(['rev-parse', 'HEAD'])
      expect(await git(['status', '--porcelain'])).toBe('')

      const result = await applyCommit(repoPath, operation, target)

      expect(result).toMatchObject({
        outcome: 'refused',
        message: expect.stringContaining('config.env')
      })
      expect(await git(['rev-parse', 'HEAD'])).toBe(before)
      expect(await readFile(join(repoPath, 'config.env'), 'utf8')).toBe('local only\n')
      expect(await readOperationInProgress(repoPath)).toBeNull()

      await rename(join(repoPath, 'config.env'), join(repoPath, 'backup.env'))
      expect((await applyCommit(repoPath, operation, target)).outcome).toBe('landed')
      expect(await readFile(join(repoPath, 'config.env'), 'utf8')).toBe('incoming\n')
      expect(await readFile(join(repoPath, 'backup.env'), 'utf8')).toBe('local only\n')
    }
  )

  it('protects a file inside an ignored directory when the commit adds a child of that file', async () => {
    await commitFile('README.md', 'project\n', 'initial')
    const branch = await git(['branch', '--show-current'])
    await git(['checkout', '-qb', 'side'])
    await mkdir(join(repoPath, 'config', 'settings'), { recursive: true })
    const target = await commitFile('config/settings/app.json', '{}\n', 'add config directory')
    await git(['checkout', '-q', branch])
    await mkdir(join(repoPath, 'config'), { recursive: true })
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), 'config/\n')
    await writeFile(join(repoPath, 'config', 'settings'), 'local only\n')

    expect((await applyCommit(repoPath, 'cherry-pick', target)).outcome).toBe('refused')
    expect(await readFile(join(repoPath, 'config', 'settings'), 'utf8')).toBe('local only\n')
  })

  it('preserves an ignored local file in a modify/delete conflict', async () => {
    await commitFile('config.env', 'original\n', 'add config')
    const branch = await git(['branch', '--show-current'])
    await git(['checkout', '-qb', 'side'])
    const target = await commitFile('config.env', 'incoming\n', 'change config')
    await git(['checkout', '-q', branch])
    await git(['rm', 'config.env'])
    await git(['commit', '-qm', 'remove config'])
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), '*.env\n')
    await writeFile(join(repoPath, 'config.env'), 'local only\n')

    expect((await applyCommit(repoPath, 'cherry-pick', target)).outcome).toBe('refused')
    expect(await readFile(join(repoPath, 'config.env'), 'utf8')).toBe('local only\n')
    expect(await readOperationInProgress(repoPath)).toBeNull()
  })
  it.skipIf(process.platform !== 'linux')(
    'refuses a commit containing a non-UTF-8 path before overwriting it',
    async () => {
      await commitFile('README.md', 'project\n', 'initial')
      const branch = await git(['branch', '--show-current'])
      await git(['checkout', '-qb', 'side'])
      const rawPath = Buffer.concat([
        Buffer.from(`${repoPath}/legacy-`),
        Buffer.from([0xe9]),
        Buffer.from('.env')
      ])
      await writeFile(rawPath, 'incoming\n')
      await git(['add', '-A'])
      await git(['commit', '-qm', 'add legacy config'])
      const target = await git(['rev-parse', 'HEAD'])
      await git(['checkout', '-q', branch])
      await writeFile(join(repoPath, '.git', 'info', 'exclude'), '*.env\n')
      await writeFile(rawPath, 'local only\n')
      const before = await git(['rev-parse', 'HEAD'])
      expect(await git(['status', '--porcelain'])).toBe('')

      await expect(applyCommit(repoPath, 'cherry-pick', target)).rejects.toThrow(
        'Could not inspect the paths'
      )
      expect(await readFile(rawPath, 'utf8')).toBe('local only\n')
      expect(await git(['rev-parse', 'HEAD'])).toBe(before)
    }
  )

  it('refuses an ignored file with a case-only alias on a native case-insensitive checkout', async (context) => {
    if (
      (await git(['config', '--type=bool', '--default=false', '--get', 'core.ignorecase'])) !==
      'true'
    ) {
      context.skip()
      return
    }
    await commitFile('README.md', 'project\n', 'initial')
    const branch = await git(['branch', '--show-current'])
    await git(['checkout', '-qb', 'side'])
    const target = await commitFile('config.env', 'incoming\n', 'add config')
    await git(['checkout', '-q', branch])
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), 'CONFIG.ENV\n')
    await writeFile(join(repoPath, 'CONFIG.ENV'), 'local only\n')
    const alias = await readFile(join(repoPath, 'config.env'), 'utf8').catch(() => null)
    if (alias !== 'local only\n') {
      context.skip()
      return
    }
    const before = await git(['rev-parse', 'HEAD'])
    expect(await git(['status', '--porcelain'])).toBe('')
    expect(await applyCommit(repoPath, 'cherry-pick', target)).toMatchObject({
      outcome: 'refused',
      message: expect.stringContaining('ignored local file "CONFIG.ENV"')
    })
    expect(await readFile(join(repoPath, 'CONFIG.ENV'), 'utf8')).toBe('local only\n')
    expect(await git(['rev-parse', 'HEAD'])).toBe(before)
  })

  it('allows a clean Git-proven rename destination while preserving the ignored original name', async (context) => {
    const [, major, minor] = /git version (\d+)\.(\d+)/.exec(await git(['--version'])) ?? []
    if (Number(major) < 2 || (Number(major) === 2 && Number(minor) < 40)) {
      context.skip()
      return
    }
    await commitFile('old.env', 'original\nline2\nline3\n', 'config')
    const branch = await git(['branch', '--show-current'])
    await git(['checkout', '-qb', 'side'])
    const target = await commitFile('old.env', 'modified\nline2\nline3\n', 'change config')
    await git(['checkout', '-q', branch])
    await git(['mv', 'old.env', 'new.txt'])
    await git(['commit', '-qm', 'rename config'])
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), '*.env\n')
    await writeFile(join(repoPath, 'old.env'), 'local only\n')
    expect(await git(['status', '--porcelain'])).toBe('')

    expect((await applyCommit(repoPath, 'cherry-pick', target)).outcome).toBe('landed')
    expect(await readFile(join(repoPath, 'new.txt'), 'utf8')).toBe('modified\nline2\nline3\n')
    expect(await readFile(join(repoPath, 'old.env'), 'utf8')).toBe('local only\n')
  })
})
