import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { captureGitCheckpoint } from './src/main/native-chat/checkpoints/git/git-checkpoint-capture'
import { assertWorktreeCleanForRemoval } from './src/main/git/worktrees/removal/worktree-removal-preflight'
import { removeWorktree } from './src/main/git/worktrees/removal/worktree-removal'
import assert from 'node:assert/strict'
const scratch=mkdtempSync(resolve(process.argv[3],'checkpoint-removal-'))
const mode=process.argv[2]
function g(cwd:string,...args:string[]) {
 return execFileSync('git',['-c','protocol.file.allow=always','-c','user.name=Example','-c','user.email=example@example.invalid',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
}
function init(p:string) {mkdirSync(p);g(p,'init','-qb','main');writeFileSync(resolve(p,'README.md'),'pushed\n');g(p,'add','README.md');g(p,'commit','-qm','initial')}
async function check(repo:string,wt:string) {
 let preflight='allowed';try{await assertWorktreeCleanForRemoval(wt)}catch(e){preflight=String(e)}
 let removal='allowed';try{await removeWorktree(repo,wt,false)}catch(e){removal=String(e)}
 return {preflight,removal,exists:existsSync(wt)}
}
async function main(){
 const child=resolve(scratch,'child');const nestedOrigin=resolve(scratch,'nested-origin');const repo=resolve(scratch,'parent')
 init(nestedOrigin);init(child);g(child,'submodule','add','-q',nestedOrigin,'deep/nested');g(child,'commit','-qm','nested child')
 init(repo);g(repo,'submodule','add','-q',child,'sub');g(repo,'commit','-qm','add child')
 const results=[]
 for (const n of ['no-chat','with-chat','reverted-edit','unpushed-parent','user-ref','unrelated-stash','deinitialized','reflog-only']) {
  const wt=resolve(scratch,n);g(repo,'worktree','add','-q',wt,'-b',n);g(wt,'submodule','update','-q','--init','--recursive')
  const sub=resolve(wt,'sub');const ref='refs/orca/checkpoints/example/turn-clean';const dirty='refs/orca/checkpoints/example/turn-dirty'
  if(n==='reverted-edit'){
    writeFileSync(resolve(sub,'README.md'),'local draft\n')
    await captureGitCheckpoint({cwd:wt},dirty)
    g(sub,'restore','README.md')
    assert.equal(g(sub,'show',dirty+':README.md'),'local draft')
  }
  let reflogOnly: string|null=null
  if(n==='reflog-only'){
    g(sub,'commit','--allow-empty','-qm','detached local history')
    reflogOnly=g(sub,'rev-parse','HEAD')
    g(wt,'submodule','update','-q','--init')
    assert.notEqual(g(sub,'rev-parse','HEAD'),reflogOnly)
  }
  if(n==='unpushed-parent'){
    g(sub,'commit','--allow-empty','-qm','local change');g(wt,'commit','-qam','record local submodule')
  }
  if(n!=='no-chat') {
    await captureGitCheckpoint({cwd:wt},ref)
    assert.equal(g(sub,'rev-parse',ref+'^{tree}'),g(sub,'rev-parse','HEAD^{tree}'))
    assert.equal(g(resolve(sub,'deep/nested'),'rev-parse',ref+'^{tree}'),g(resolve(sub,'deep/nested'),'rev-parse','HEAD^{tree}'))
  }
  if(n==='with-chat')await captureGitCheckpoint({cwd:wt},'refs/orca/checkpoints/example/turn-second')
  if(n==='user-ref')g(sub,'branch','saved-checkpoint',ref)
  if(n==='unrelated-stash'){writeFileSync(resolve(sub,'README.md'),'stash draft\n');g(sub,'stash','push','-q')}
  if(n==='deinitialized')g(wt,'submodule','deinit','-q','--all')
  assert.equal(g(wt,'status','--porcelain'),'')
  if(n!=='deinitialized')assert.equal(g(sub,'status','--porcelain'),'')
  const beforeCheck=await check(repo,wt)
  const shouldRemove=n==='no-chat'||(mode==='after'&&['with-chat','deinitialized'].includes(n))
  assert.equal(beforeCheck.exists,!shouldRemove,n)
  assert.equal(beforeCheck.preflight==='allowed',shouldRemove,n)
  assert.equal(beforeCheck.removal==='allowed',shouldRemove,n)
  let retry=null
  if(['reverted-edit','unpushed-parent','user-ref','unrelated-stash','reflog-only'].includes(n)){
    if(n==='reverted-edit'){assert.equal(g(sub,'show',dirty+':README.md'),'local draft');g(sub,'update-ref','-d',dirty)}
    if(n==='unpushed-parent')g(sub,'push','-q','origin','HEAD:refs/heads/published')
    if(n==='user-ref')g(sub,'branch','-D','saved-checkpoint')
    if(n==='reflog-only'){assert.equal(g(sub,'cat-file','-t',reflogOnly!),'commit');g(sub,'push','-q','origin',reflogOnly+':refs/heads/published-reflog')}
    if(n==='unrelated-stash'){assert.equal(g(sub,'show','refs/stash:README.md'),'stash draft');g(sub,'stash','drop','-q')}
    retry=await check(repo,wt)
    assert.equal(retry.exists,mode!=='after',n+' retry')
    assert.equal(retry.preflight==='allowed',mode==='after',n+' retry')
  }
  results.push({scenario:n,initial:beforeCheck,retry})
 }
 console.log(JSON.stringify(results,null,2))
}
const keepAlive=setInterval(()=>{},1000);main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>clearInterval(keepAlive))
