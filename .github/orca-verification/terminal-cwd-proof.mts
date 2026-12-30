import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
const { resolveTerminalStartupCwdForWorkspace, requestsCwdOutsideWorkspaceRoot, resolveTerminalStartupCwd } = await import(join(process.cwd(), 'src/shared/shell/launch/terminal-startup-cwd.ts'))
const { composeWorktreeId } = await import(join(process.cwd(), 'src/shared/worktree/id.ts'))
const root = mkdtempSync(join(tmpdir(),'orca-start-cwd-'))
try {
  const plain=join(root,'docs')
  const intended=join(root,'docs ')
  mkdirSync(plain); mkdirSync(intended)
  const directoryExists=(path:string)=>{try{return statSync(path).isDirectory()}catch{return false}}
  const fallbacks:string[]=[]
  const fallback={directoryExists,onFallbackToWorkspaceRoot:(missingCwd:string)=>fallbacks.push(missingCwd)}
  const resolve=(requestedCwd:string)=>resolveTerminalStartupCwdForWorkspace({
    workspaceId:composeWorktreeId('fixture',root),requestedCwd,missingDirFallback:fallback
  })
  const execIn=(requested:string)=>{
    const cwd=resolve(requested)
    const proc=spawnSync('/bin/pwd',[],{cwd,encoding:'utf8'})
    assert.equal(proc.status,0)
    return proc.stdout.replace(/\n$/,'')
  }
  const withBoth=execIn(intended)
  const relative=execIn('docs ')
  const normal=execIn(plain)
  const outside=requestsCwdOutsideWorkspaceRoot(plain,intended)
  rmSync(plain,{recursive:true})
  const onlyIntended=execIn(intended)
  const missingRequested=execIn(join(root,'missing'))
  const blank=resolve('   ')
  const windows=resolveTerminalStartupCwd('C:\\repo','C:\\repo\\ordinary') 
  const remote=resolveTerminalStartupCwd('/srv/workspace','/srv/workspace/remote docs ')
  const observed={withBoth:withBoth===intended, relative:relative===intended, normal:normal===plain,
    outside, onlyIntended:onlyIntended===intended, missingFallsBack:missingRequested===root,
    fallbacks:fallbacks.map(p=>p.replace(root,'')),blank:blank??null,windows,remote}
  console.log(JSON.stringify(observed))
  assert.deepEqual(observed,{withBoth:true,relative:true,normal:true,outside:true,onlyIntended:true,
    missingFallsBack:true,fallbacks:['/missing'],blank:null,windows:'C:/repo/ordinary',remote:'/srv/workspace/remote docs '})
} finally {rmSync(root,{recursive:true,force:true})}
