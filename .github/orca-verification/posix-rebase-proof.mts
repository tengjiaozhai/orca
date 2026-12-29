import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const cwd = process.cwd()
const load = (relative: string) => import(pathToFileURL(join(cwd, relative)).href)
const { rebasePathInsideRoot } = await load("src/shared/file-access/cross-platform-path.ts")
const { createSingleFileExplorerSelection, updateFileExplorerSelectionPaths } = await load("src/renderer/src/components/right-sidebar/file-explorer/selection/file-explorer-selection.ts")
const { isExplorerDirectoryVisible } = await load("src/renderer/src/components/right-sidebar/file-explorer/navigation/file-explorer-display-root.ts")
const { dirname } = await load("src/renderer/src/lib/path.ts")
const repo = mkdtempSync(join(cwd, 'path-proof-'))
try {
  const old = join(repo, 'old')
  const target = join(repo, 'new\\')
  const decoy = join(repo, 'new')
  mkdirSync(old); mkdirSync(decoy)
  const file = join(old, 'note.md')
  writeFileSync(file, 'intended selection')
  writeFileSync(join(decoy, 'note.md'), 'unrelated file')
  const initial = createSingleFileExplorerSelection(file)
  renameSync(old, target)
  const expanded = new Set([target, decoy])
  const next = updateFileExplorerSelectionPaths(initial, (path: string) => {
    const moved = rebasePathInsideRoot(path, old, target)
    return moved && isExplorerDirectoryVisible(dirname(moved), expanded, repo, repo) ? moved : path
  })
  const selectedContents = readFileSync(next.activePath, 'utf8')
  console.log(JSON.stringify({
    actualSelection: next.activePath.slice(repo.length),
    expectedSelection: '/new\\/note.md',
    selectedContents,
    expectedContents: 'intended selection',
    pass: next.activePath === join(target, 'note.md') && selectedContents === 'intended selection'
  }, null, 2))
  process.exitCode = selectedContents === 'intended selection' ? 0 : 1
} finally { rmSync(repo, {recursive:true, force:true}) }
