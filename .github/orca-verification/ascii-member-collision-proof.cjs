const {execFileSync}=require('node:child_process')
const fs=require('node:fs/promises')
const path=require('node:path')
const os=require('node:os')
const root=process.cwd()
const {getRepoName}=require(path.join(root,'src/main/git/repositories/repository-name.ts'))
const {resolveProjectPrimaryMembersForWorktree,materializeCompanionMembersForWorktree}=require(path.join(root,'src/main/runtime/workspaces/task-folder/project-worktree-companion-members.ts'))
const {resolvePlainFolderMemberRelativePath}=require(path.join(root,'src/main/runtime/workspaces/task-folder/plain-folder-task-folder.ts'))
const {assignUniqueSegments}=require(path.join(root,'src/main/runtime/workspaces/task-folder/member-folder-names.ts'))
function git(cwd,...args){return execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()}
async function initRepo(repoPath,marker){
  await fs.mkdir(repoPath,{recursive:true})
  git(repoPath,'init','-b','main')
  git(repoPath,'config','user.name','Orca synthetic fixture')
  git(repoPath,'config','user.email','test@example.invalid')
  await fs.writeFile(path.join(repoPath,'marker.txt'),marker)
  git(repoPath,'add','marker.txt')
  git(repoPath,'commit','-m','init')
  return git(repoPath,'rev-parse','--show-toplevel')
}
function storeFor(repos) {
  const project={id:'project',displayName:'fixture',badgeColor:'#000000',sourceRepoIds:repos.map(r=>r.id),members:repos.map(r=>({id:r.id,displayName:r.displayName,kind:'git',repoId:r.id})),createdAt:1,updatedAt:1}
  const setup={id:'setup',projectId:project.id,hostId:'local',repoId:repos[0].id,path:repos[0].path,displayName:repos[0].displayName,setupState:'ready',setupMethod:'legacy-repo',createdAt:1,updatedAt:1}
  return {getProjects:()=>[project],getProjectHostSetups:()=>[setup],getRepos:()=>repos,getRepo:id=>repos.find(r=>r.id===id)}
}
async function replay(name, names, expectedSegments) {
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'orca-member-proof-')))
  try {
    const paths=[path.join(dir,'primary'),...names.map((n,i)=>path.join(dir,'source-'+i,n))]
    const markers=paths.map((_,i)=>'repository-'+i)
    const registered=[]
    for(const [i,p] of paths.entries()) {
      const resolved=await initRepo(p,markers[i])
      registered.push({id:'repo-'+i,path:resolved,displayName:getRepoName(resolved),badgeColor:'#000000',addedAt:1,kind:'git'})
    }
    const plan=resolveProjectPrimaryMembersForWorktree(storeFor(registered),registered[0])
    const taskRoot=path.join(dir,'task')
    const anchorCheckout=path.join(taskRoot,'primary')
    const branch='fixture-task'
    git(paths[0],'worktree','add','-b',branch,anchorCheckout)
    let gotMarkers=[]
    let error=null
    let persistedSegments=[]
    try {
      const result=await materializeCompanionMembersForWorktree({plan,taskRootPath:taskRoot,anchorCheckoutPath:anchorCheckout,branchName:branch,refreshRemoteBase:false})
      gotMarkers=await Promise.all(result.members.map(m=>fs.readFile(path.join(m.checkoutPath,'marker.txt'),'utf8')))
      const persisted=JSON.parse(await fs.readFile(path.join(taskRoot,'.orca-task-folder.json'),'utf8'))
      persistedSegments=persisted.members.map(m=>m.relativePath)
    } catch(e) {
      error=e.message
    }
    const segmentBytes=plan.companions.map(m=>Buffer.byteLength(m.segment))
    const actualSegments=plan.companions.map(m=>m.segment)
    const pass=error===null&&JSON.stringify(actualSegments)===JSON.stringify(expectedSegments)&&JSON.stringify(gotMarkers)===JSON.stringify(markers)&&JSON.stringify(persistedSegments)===JSON.stringify(['primary',...expectedSegments])
    return {name,registeredBasenameBytes:registered.slice(1).map(r=>Buffer.byteLength(r.displayName)),segmentBytes,actualSegments,expectedSegments,markers:gotMarkers,error:error?.replaceAll(dir,'<fixture>')??null,persistedSegmentBytes:persistedSegments.map(s=>Buffer.byteLength(s)),pass}
  } finally {await fs.rm(dir,{recursive:true,force:true})}
}
const keepAlive=setInterval(()=>{},1000)
;(async()=>{
 const long='a'.repeat(255), short='a'.repeat(240),unicode='搜'.repeat(85),unicodeShort='搜'.repeat(80)
 const result=[]
 result.push(await replay('same legal 255-byte ASCII repository names',[long,long],[long,short+'-2']))
 result.push(await replay('255-byte suffix that already fits is unchanged',['a'.repeat(253),'a'.repeat(253)],['a'.repeat(253),'a'.repeat(253)+'-2']))
 result.push(await replay('ordinary ASCII names keep spelling and unique suffix',['my--repo','My--Repo'],['my--repo','My--Repo-2']))
 result.push(await replay('existing long Unicode behavior stays intact',[unicode,unicode],[unicodeShort,unicodeShort+'-2']))
 const nestedResolved=assignUniqueSegments([{displayName:long,sourcePath:'/workspace/primary/packages/nested'}])[0]
 const relative=resolvePlainFolderMemberRelativePath('/workspace/primary',nestedResolved,new Set())
 result.push({name:'nested member path remains the source-relative path',relative,expected:'packages/nested',pass:relative==='packages/nested'})
 console.log(JSON.stringify(result,null,2))
 if(result.some(x=>!x.pass))process.exitCode=1
})().catch(e=>{console.error(e.stack);process.exitCode=2}).finally(()=>clearInterval(keepAlive))
