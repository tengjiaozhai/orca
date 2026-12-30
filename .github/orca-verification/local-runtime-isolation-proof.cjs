const path = require('node:path')
const root = process.cwd()
const load = (file) => require(path.join(root, file))
const { adoptEndpointProjectCatalog, adoptEndpointRepo } = load('src/shared/project/catalog/endpoint-catalog-adoption.ts')
const { mergeFetchedHostProjectCatalog } = load('src/shared/project/catalog/project-compatibility-host-merge.ts')
const { projectHostSetupProjectionFromRepos } = load('src/shared/project/host-setup/project-host-setup-projection.ts')
const { getLocalRepoProjectExecutionRuntimeContext } = load('src/renderer/src/runtime/hosts/preflight/local-preflight-context.ts')
const target = { kind: 'environment', environmentId: 'paired-windows' }
const localRepo = {id:'local-checkout',path:'C:\\src\\app',displayName:'app',badgeColor:'#fff',addedAt:1,executionHostId:'local',upstream:{owner:'example',repo:'app'}}
const serverRepo = {...localRepo,id:'server-checkout',path:'D:\\src\\app'}
const server = projectHostSetupProjectionFromRepos([serverRepo])
const serverOverride = {kind:'wsl',distro:'Ubuntu'}
const fetched = adoptEndpointProjectCatalog(target,[{...server.projects[0],localWindowsRuntimePreference:serverOverride}],server.setups)
const remoteRepo = adoptEndpointRepo(target,serverRepo)
const result = []
const windows = {kind:'windows-host'}
const debian = {kind:'wsl',distro:'Debian'}
const wslContext = {wslAvailable:true,availableWslDistros:['Ubuntu','Debian']}
function summarize(resolution) {
  if (!resolution) return 'not-local'
  if (resolution.status !== 'resolved') return 'repair:'+resolution.repair.reason
  return resolution.runtime.kind+(resolution.runtime.distro?':'+resolution.runtime.distro:'')+'/'+resolution.runtime.reason
}
function verify(name, localOverride, globalDefault, expected, {workspacePath=localRepo.path, platform='win32', context=wslContext}={}) {
  const local = {...localRepo,path:workspacePath}
  const prior = projectHostSetupProjectionFromRepos([local])
  if (localOverride) prior.projects[0].localWindowsRuntimePreference = localOverride
  const repos = [local,remoteRepo]
  const merged = mergeFetchedHostProjectCatalog({previous:{projects:prior.projects,projectHostSetups:prior.setups},fetched,repos,hostId:'runtime:paired-windows'})
  const resolve = (projects) => summarize(getLocalRepoProjectExecutionRuntimeContext({projects,repos,settings:{localWindowsRuntimeDefault:globalDefault}},local.id,platform,context))
  const before = resolve(prior.projects)
  const after = resolve(merged.projects)
  result.push({name,before,after,expected,pass:before===expected&&after===expected})
}
verify('inherit native Windows',undefined,windows,'windows-host/global-default')
verify('inherit local Debian',undefined,debian,'wsl:Debian/global-default')
verify('missing server-only distro',undefined,windows,'windows-host/global-default',{context:{wslAvailable:true,availableWslDistros:['Debian']}})
verify('native WSL checkout',undefined,windows,'wsl:Debian/project-override',{workspacePath:'\\\\wsl.localhost\\Debian\\home\\dev\\app'})
verify('explicit native Windows',windows,debian,'windows-host/project-override')
verify('explicit local Debian',debian,windows,'wsl:Debian/project-override')
verify('explicit inherit global', {kind:'inherit-global'}, windows, 'windows-host/global-default')
verify('non-Windows client',undefined,windows,'not-local',{platform:'linux'})
const onlyRemote = mergeFetchedHostProjectCatalog({previous:{projects:fetched.projects,projectHostSetups:fetched.setups},fetched,repos:[remoteRepo],hostId:'runtime:paired-windows'})
const remotePref = onlyRemote.projects[0].localWindowsRuntimePreference
const remoteContext = getLocalRepoProjectExecutionRuntimeContext({projects:onlyRemote.projects,repos:[remoteRepo],settings:{localWindowsRuntimeDefault:windows}}, remoteRepo.id,'win32',wslContext)
result.push({name:'remote-only compatible row remains server-owned',after:remotePref,expected:serverOverride,localContext:summarize(remoteContext),pass:JSON.stringify(remotePref)===JSON.stringify(serverOverride)&&remoteContext===undefined})
const local = projectHostSetupProjectionFromRepos([localRepo])
const restoredLocal = mergeFetchedHostProjectCatalog({previous:{projects:[{...local.projects[0],localWindowsRuntimePreference:debian}],projectHostSetups:local.setups},fetched:local,repos:[localRepo],hostId:'local'})
result.push({name:'authoritative local refresh clears stale override',after:restoredLocal.projects[0].localWindowsRuntimePreference??null,expected:null,pass:restoredLocal.projects[0].localWindowsRuntimePreference===undefined})
console.log(JSON.stringify(result,null,2))
if (result.some(c=>!c.pass)) process.exitCode=1
