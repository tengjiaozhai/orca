import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { getSubmoduleStatus } from './src/main/git/source-control/submodules/submodule-status'
import { getDiff } from './src/main/git/source-control/diffs/file-diff'
import type { GitStatusEntry } from './src/shared/git/status/git-status-types'

const proof=resolve(process.argv[2]),phase=process.argv[3]
const root=proof+'/'+phase+'-repo',origin=root+'/dependency',parent=root+'/project',child=parent+'/vendor/sdk'
const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Submodule Proof','-c','user.email=proof@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=.git/hooks','-C',cwd,...args],{encoding:'utf8'}).trim()
mkdirSync(origin,{recursive:true});mkdirSync(parent)
git(origin,'init','-q','-b','main')
const a={
 'config.ts':'export const timeout = 30\n',
 'normal.ts':'export const feature = 1\n',
 'revert.ts':'export const env = "dev"\n',
 'staged.ts':'export const staged = 1\n',
 'local-deleted.ts':'export const obsolete = 1\n',
 'local-edit.ts':'export const local = 1\n',
}
for(const [p,c] of Object.entries(a))writeFileSync(origin+'/'+p,c)
git(origin,'add','.');git(origin,'commit','-qm','initial dependency')
git(parent,'init','-q','-b','main');git(parent,'-c','protocol.file.allow=always','submodule','add','-q',origin,'vendor/sdk');git(parent,'commit','-qm','record dependency')
const base=git(child,'rev-parse','HEAD')
const b={
 'config.ts':'export const timeout = 60\n',
 'normal.ts':'export const feature = 2\n',
 'revert.ts':'export const env = "prod"\n',
 'staged.ts':'export const staged = 2\n',
 'new-guide.md':'# New SDK guide\n',
}
for(const [p,c] of Object.entries(b))writeFileSync(origin+'/'+p,c)
git(origin,'add','.');git(origin,'commit','-qm','update dependency')
git(child,'fetch','-q','origin','main');git(child,'checkout','-q','origin/main')
const row=(entries:GitStatusEntry[],p:string,area='unstaged')=>entries.find(e=>e.path===p&&e.area===area)
const changed=(e:GitStatusEntry|undefined,status:string,added:number,removed:number)=>assert.deepEqual(e&&{status:e.status,added:e.added,removed:e.removed},{status,added,removed})
;(async()=>{
 const clean=(await getSubmoduleStatus(parent,'vendor/sdk',{includeLineStats:true})).entries
 changed(row(clean,'config.ts'),'modified',1,1);changed(row(clean,'new-guide.md'),'added',1,0)
 assert.equal(clean.length,5)
 // Natural local file operations after checking out a newer dependency revision.
 unlinkSync(child+'/config.ts')
 unlinkSync(child+'/new-guide.md')
 writeFileSync(child+'/revert.ts',a['revert.ts'])
 writeFileSync(child+'/staged.ts','export const staged = 3\n')
 git(child,'add','staged.ts')
 unlinkSync(child+'/local-deleted.ts')
 writeFileSync(child+'/local-edit.ts','export const local = 2\n')
 writeFileSync(child+'/local.md','# Local notes\n')
 const local=(await getSubmoduleStatus(parent,'vendor/sdk',{includeLineStats:true})).entries
 const config=await getDiff(parent,'vendor/sdk/config.ts',false)
 const guide=await getDiff(parent,'vendor/sdk/new-guide.md',false)
 assert.equal(config.kind,'text');assert.equal(config.originalContent,a['config.ts']);assert.equal(config.modifiedContent,'')
 assert.equal(guide.kind,'text');assert.equal(guide.originalContent,'');assert.equal(guide.modifiedContent,'')
 if(phase==='before'){
   changed(row(local,'config.ts'),'modified',1,1);changed(row(local,'new-guide.md'),'added',1,0)
 }else{
   changed(row(local,'config.ts'),'deleted',0,1);assert.equal(row(local,'new-guide.md'),undefined)
 }
 assert.equal(row(local,'revert.ts'),undefined)
 changed(row(local,'normal.ts'),'modified',1,1)
 changed(row(local,'local-deleted.ts'),'deleted',0,1)
 changed(row(local,'local-edit.ts'),'modified',1,1)
 assert.equal(row(local,'local.md','untracked')?.status,'untracked')
 changed(row(local,'staged.ts','staged'),'modified',1,1)
 const localGit=git(child,'status','--short')
 const netGit=git(child,'diff','--numstat','--no-renames',base)
 assert.match(netGit,/0\s+1\s+config\.ts/)
 assert.doesNotMatch(netGit,/new-guide\.md/)
 console.log(phase,'real child status:',localGit,'net diff:',netGit)
 console.log(phase,'config row:',row(local,'config.ts'),'guide row:',row(local,'new-guide.md'),'guide diff sides',guide.originalContent.length,guide.modifiedContent.length)
 // Staging the parent gitlink records B (not the local child worktree).
 git(parent,'add','vendor/sdk')
 const staged=(await getSubmoduleStatus(parent,'vendor/sdk',{staged:true,includeLineStats:true})).entries
 const stagedConfig=await getDiff(parent,'vendor/sdk/config.ts',true)
 assert.equal(stagedConfig.originalContent,a['config.ts']);assert.equal(stagedConfig.modifiedContent,b['config.ts'])
 assert.deepEqual(staged,clean)
 const data={clean,local,staged,config:{original:config.originalContent,modified:config.modifiedContent},guide:{original:guide.originalContent,modified:guide.modifiedContent}}
 writeFileSync(proof+'/'+phase+'.json',JSON.stringify(data,null,2))
 if(phase==='after'){
  const prior=JSON.parse(readFileSync(proof+'/before.json','utf8'))
  assert.deepEqual(prior.clean,data.clean);assert.deepEqual(prior.staged,data.staged)
  assert.deepEqual(prior.config,data.config);assert.deepEqual(prior.guide,data.guide)
  const controls=(entries:GitStatusEntry[])=>entries.filter(e=>e.path!=='config.ts'&&e.path!=='new-guide.md')
  assert.deepEqual(controls(prior.local),controls(data.local))
  console.log('All unaffected rows and staged parent controls identical, exact diff bytes unchanged.')
 }
})().catch(e=>{console.error(e);process.exitCode=1})
