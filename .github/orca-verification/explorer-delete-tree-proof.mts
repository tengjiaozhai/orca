import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const { selectDeletionRoots, runBatchDeletion } = await import(join(process.cwd(), 'src/renderer/src/components/right-sidebar/file-explorer/mutations/file-explorer-batch-deletion.ts'))
const { createFileExplorerRowProjection } = await import(join(process.cwd(), 'src/renderer/src/components/right-sidebar/file-explorer/tree/file-explorer-row-projection.ts'))
const { joinPath, getRelativePathInsideRoot } = await import(join(process.cwd(), 'src/renderer/src/lib/path.ts'))
const root = mkdtempSync(join(tmpdir(), 'orca-delete-tree-'))
function row(path: string, isDirectory: boolean) {return {path, isDirectory, name:path, relativePath:path,depth:1}}
try {
  const composed = join(root, 'caf\u00e9')
  const decomposed = join(root, 'cafe\u0301')
  mkdirSync(composed); mkdirSync(decomposed)
  const firstFile = join(composed, 'a.txt')
  const otherFile = join(decomposed, 'a.txt')
  writeFileSync(firstFile, 'a'); writeFileSync(otherFile, 'b')
  const listedRows = [root,composed,decomposed].flatMap((parent,depth) => readdirSync(parent,{withFileTypes:true}).map(entry=>{
    const path = joinPath(parent,entry.name)
    return {name:entry.name,path,relativePath:getRelativePathInsideRoot(path,root)!,isDirectory:entry.isDirectory(),depth}
  }))
  const projection = createFileExplorerRowProjection(listedRows)
  const selected = (paths:string[]) => projection.getRowsByPaths(new Set(paths))
  assert.equal(selected([composed,decomposed]).length,2)
  const actual = selectDeletionRoots(selected([composed,decomposed]))
  const mixed = selectDeletionRoots(selected([composed,firstFile,otherFile]))
  const ordinary = selectDeletionRoots(selected([composed,firstFile]))
  const winControl = selectDeletionRoots([row('C:\\repo\\dir',true),row('C:\\repo\\dir\\a.txt',false),row('C:\\repo\\directory',true)])
  const macControl = selectDeletionRoots([row('/Volumes/Macintosh/cafe\u0301',true),row('/Volumes/Macintosh/cafe\u0301/a.txt',false),row('/Volumes/Macintosh/cafe-other',true)])
  const roots = actual.map(n=>n.path)
  const deleted = await runBatchDeletion({roots:actual,needsConfirmation:true,confirmBatch:async()=>true,deleteNode:async n=>{rmSync(n.path,{recursive:true});return true}})
  const observed={both:roots.length,mixed:mixed.map(n=>n.path===composed?'first-root':n.path===otherFile?'other-file':'child').sort(),ordinary:ordinary.length,win:winControl.map(n=>n.path),mac:macControl.map(n=>n.path),deleted:deleted?.length,left:[existsSync(composed),existsSync(decomposed)]}
  console.log(JSON.stringify(observed))
  assert.deepEqual(observed,{both:2,mixed:['first-root','other-file'],ordinary:1,win:['C:\\repo\\dir','C:\\repo\\directory'],mac:['/Volumes/Macintosh/cafe\u0301','/Volumes/Macintosh/cafe-other'],deleted:2,left:[false,false]})
} finally {rmSync(root,{recursive:true,force:true})}
