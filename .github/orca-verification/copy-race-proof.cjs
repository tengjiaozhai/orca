const fs = require('node:fs/promises')
const syncFs = require('node:fs')
const { syncBuiltinESMExports } = require('node:module')
const path = require('node:path')
const os = require('node:os')
const originalPlatform = process.platform
const originalCopy = fs.copyFile
const originalCreateWriteStream = syncFs.createWriteStream
let injectAt = ''
let raceCount = 0
let raceKind = 'file'
let onRace
fs.copyFile = async (source, destination, mode) => {
  if (destination === injectAt) {
    injectAt = ''
    if (raceKind === 'directory') await fs.mkdir(destination)
    else await fs.writeFile(destination, 'fresh-workspace-file', { flag: 'wx', mode: 0o640 })
    onRace?.()
    raceCount++
  }
  return originalCopy(source, destination, mode)
}
syncFs.createWriteStream = (destination, options) => {
  if (destination === injectAt) {
    injectAt = ''
    if (raceKind === 'directory') syncFs.mkdirSync(destination)
    else syncFs.writeFileSync(destination, 'fresh-workspace-file', { flag: 'wx', mode: 0o640 })
    onRace?.()
    raceCount++
  }
  return originalCreateWriteStream(destination, options)
}
syncBuiltinESMExports()
const { copyPath } = require(path.join(process.cwd(), 'src/shared/copy-path.ts'))
const {createWorktreeCopiedPaths} = require(path.join(process.cwd(), 'src/main/workspaces/linked-paths/worktree-symlinks.ts'))
Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
const results = []
async function run(name, {force, errorOnExist, race=false, directory=false, abortOnRace, preexisting=false, signal, expected, expectedError=null}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-copy-race-proof-'))
  try {
    const src = path.join(root, 'src'), dst = path.join(root, 'dst')
    await fs.mkdir(path.join(src,'nested'), {recursive:true})
    await fs.writeFile(path.join(src,'nested','settings.env'), 'copied-source', {mode:0o600})
    const destFile = path.join(dst,'nested','settings.env')
    if (preexisting) {
      await fs.mkdir(path.dirname(destFile),{recursive:true})
      await fs.writeFile(destFile,'fresh-workspace-file',{mode:0o640})
    }
    const beforeCount = raceCount
    if (race) { injectAt = destFile; raceKind = directory ? 'directory' : 'file'; onRace = abortOnRace }
    let error = null
    try { await copyPath(src,dst,{recursive:true,force,errorOnExist,signal}) }
    catch (failure) { error = failure.code ?? failure.name }
    const contents = await fs.stat(destFile).then(s=>s.isDirectory()?'directory':fs.readFile(destFile,'utf8')).catch(()=>null)
    const mode = await fs.stat(destFile).then(s=>(s.mode&0o777).toString(8)).catch(()=>null)
    results.push({name,contents,mode,error,expected,expectedError,raceInjected:raceCount===beforeCount+1,pass:contents===expected&&error===expectedError&&(!race||raceCount===beforeCount+1)&&(!expected?.startsWith('fresh')||mode==='640')})
  } finally { injectAt=''; raceKind='file'; onRace=undefined; await fs.rm(root,{recursive:true,force:true}) }
}
;(async()=>{
  try {
    await run('force false, skip destination created during copy',{force:false,errorOnExist:false,race:true,expected:'fresh-workspace-file'})
    await run('force false, fail if destination appears during copy',{force:false,errorOnExist:true,race:true,expected:'fresh-workspace-file',expectedError:'ERR_FS_CP_EEXIST'})
    await run('force false, free destination',{force:false,errorOnExist:false,expected:'copied-source'})
    await run('force false, existing destination',{force:false,errorOnExist:false,preexisting:true,expected:'fresh-workspace-file'})
    await run('force true, explicit overwrite',{force:true,errorOnExist:false,race:true,expected:'copied-source'})
    await run('force omitted, default overwrite',{errorOnExist:true,race:true,expected:'copied-source'})
    await run('abortable force false, skip destination created during copy',{force:false,errorOnExist:false,signal:new AbortController().signal,race:true,expected:'fresh-workspace-file'})
    await run('abortable force false, fail if destination appears during copy',{force:false,errorOnExist:true,signal:new AbortController().signal,race:true,expected:'fresh-workspace-file',expectedError:'ERR_FS_CP_EEXIST'})
    await run('abortable force false, free destination',{force:false,errorOnExist:false,signal:new AbortController().signal,expected:'copied-source'})
    await run('abortable no-clobber, directory appeared after preflight',{force:false,errorOnExist:false,race:true,directory:true,signal:new AbortController().signal,expected:'directory',expectedError:'ERR_FS_CP_NON_DIR_TO_DIR'})
    const inFlightAbort = new AbortController()
    await run('cancel while late destination exists',{force:false,errorOnExist:false,race:true,signal:inFlightAbort.signal,abortOnRace:()=>inFlightAbort.abort(),expected:'fresh-workspace-file',expectedError:'ABORT_ERR'})
    const controller = new AbortController(); controller.abort()
    await run('pre-aborted copy',{force:false,errorOnExist:false,signal:controller.signal,expected:null,expectedError:20})
    const root = await fs.mkdtemp(path.join(os.tmpdir(),'orca-worktree-include-proof-'))
    try {
      const primary = path.join(root,'primary'), worktree = path.join(root,'worktree')
      await fs.mkdir(path.join(primary,'config','nested'),{recursive:true})
      await fs.mkdir(worktree)
      await fs.writeFile(path.join(primary,'config','nested','settings.env'),'copied-source')
      const dest = path.join(worktree,'config','nested','settings.env')
      injectAt = dest
      const count = raceCount
      const skipped = await createWorktreeCopiedPaths(primary,worktree,['config'],{platform:'win32'})
      const contents = await fs.readFile(dest,'utf8')
      results.push({name:'actual worktree include directory materialization',contents,expected:'fresh-workspace-file',skipped,raceInjected:raceCount===count+1,pass:contents==='fresh-workspace-file'&&skipped.length===0&&raceCount===count+1})
    } finally { await fs.rm(root,{recursive:true,force:true}) }
    console.log(JSON.stringify(results,null,2))
    if(results.some(c=>!c.pass)) process.exitCode=1
  } finally {
    fs.copyFile=originalCopy
    syncFs.createWriteStream=originalCreateWriteStream
    syncBuiltinESMExports()
    Object.defineProperty(process,'platform',{configurable:true,value:originalPlatform})
  }
})().catch(error=>{console.error(error);process.exitCode=1})
