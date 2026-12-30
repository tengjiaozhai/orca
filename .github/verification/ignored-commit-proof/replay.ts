import { applyCommit } from './src/main/git/worktrees/checkout/commit-actions'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, renameSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import assert from 'node:assert/strict'

function init() {
  const repo = mkdtempSync(resolve(process.argv[3],'repo-'))
  const git = (...args: string[]) => execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  const write = (name:string, value:string) => { mkdirSync(dirname(resolve(repo,name)),{recursive:true}); writeFileSync(resolve(repo,name),value) }
  const read = (name:string) => { try{return readFileSync(resolve(repo,name),'utf8')}catch{return null} }
  const commit = (file:string, text:string) => { write(file,text);git('add','--',file);git('commit','-qm','write '+file);return git('rev-parse','HEAD') }
  git('init','-qb','main');git('config','user.name','Example');git('config','user.email','example@example.invalid')
  commit('README.md','base\n')
  return {repo,git,write,read,commit}
}
const mode = process.argv[2]
async function run() {
 const results=[]
 for (const variant of ['add','revert','modify-deleted','ancestor','descendant','unrelated','ignored-sibling','tracked-modified','literal-path','nested-cwd','gitlink-file','gitlink-folder','nonignored','nested-ancestor']) {
  const {repo,git,write,read,commit}=init()
  let op:'cherry-pick'|'revert'='cherry-pick', target:string, local:string, existing:string
  if (variant==='revert') {
    local='config.env'; commit(local,'committed\n');git('rm','--',local);git('commit','-qm','remove old config');target=git('rev-parse','HEAD');op='revert'
  } else if (variant==='modify-deleted') {
    local='config.env';commit(local,'original\n');git('checkout','-qb','side');target=commit(local,'incoming\n');git('checkout','-q','main');git('rm','--',local);git('commit','-qm','remove local config')
  } else if (variant==='tracked-modified') {
    local='config.env';commit(local,'old\n');git('checkout','-qb','side');target=commit(local,'incoming\n');git('checkout','-q','main')
  } else if (variant.startsWith('gitlink-')) {
    local='submodule'
    const child=init()
    git('checkout','-qb','side')
    git('update-index','--add','--cacheinfo',`160000,${child.git('rev-parse','HEAD')},${local}`)
    git('commit','-qm','add submodule checkout')
    target=git('rev-parse','HEAD')
    git('checkout','-q','main')
    if (variant==='gitlink-folder') local+='/local.txt'
  } else {
    local=({add:'.env',ancestor:'config',descendant:'config/local.env',unrelated:'.env','ignored-sibling':'config/local.env','literal-path':'config[prod].env','nested-cwd':'other/config.env',nonignored:'config.env','nested-ancestor':'config/settings'} as Record<string,string>)[variant]
    git('checkout','-qb','side')
    const file=({ancestor:'config/settings.json','nested-ancestor':'config/settings/app.json',descendant:'config',unrelated:'new.md','ignored-sibling':'config/other.json'} as Record<string,string>)[variant]??local
    target=commit(file,'incoming\n');git('checkout','-q','main')
  }
  existing=variant==='tracked-modified'?'old\n':'local only\n'
  write('.git/info/exclude',variant==='nonignored'?'':variant==='gitlink-folder'?'submodule/\n':['ignored-sibling','nested-ancestor'].includes(variant)?'config/\n':variant==='literal-path'?'config\\[prod\\].env\n':local+'\n')
  if (variant!=='tracked-modified') write(local,existing)
  if(variant==='nested-cwd') mkdirSync(resolve(repo,'nested'),{recursive:true})
  assert.equal(git('status','--porcelain'),variant==='nonignored'?'?? config.env':'')
  const oldHead=git('rev-parse','HEAD')
  const result=await applyCommit(variant==='nested-cwd'?resolve(repo,'nested'):repo,op,target)
  const protectedCase=!['unrelated','ignored-sibling','tracked-modified','gitlink-folder','nonignored'].includes(variant)
  const content=read(local)
  const headChanged=git('rev-parse','HEAD')!==oldHead
  results.push({variant,outcome:result.outcome,headChanged,content,commitId:result.commitId,branch:result.branch,message:result.message})
  if(variant==='nonignored') {
    assert.equal(result.outcome,'refused');assert.equal(headChanged,false);assert.equal(content,existing)
    continue
  }
  if(mode==='before') {
    if(protectedCase) assert.notEqual(content,existing,variant)
    else {
      assert.equal(result.outcome,'landed',variant)
      assert.equal(content,variant==='tracked-modified'?'incoming\n':existing,variant)
    }
  }
  if(mode==='after') {
    if(protectedCase) {
      assert.equal(result.outcome,'refused',variant);assert.equal(headChanged,false,variant);assert.equal(content,existing,variant);assert.equal(git('status','--porcelain'),'',variant)
      assert.equal(git('status','--porcelain','--untracked-files=all'),'',variant)
      // A user can move their file out of the way and retry; no hidden sequencer state.
      assert.equal(existsSync(resolve(repo,'.git','CHERRY_PICK_HEAD')),false)
      assert.equal(existsSync(resolve(repo,'.git','REVERT_HEAD')),false)
      renameSync(resolve(repo,local),resolve(repo,'.git','saved-local-content'))
      const retried=await applyCommit(variant==='nested-cwd'?resolve(repo,'nested'):repo,op,target)
      assert.ok(['landed','conflicted'].includes(retried.outcome),variant+':'+retried.outcome)
      assert.equal(readFileSync(resolve(repo,'.git','saved-local-content'),'utf8'),existing)
    } else {
      assert.equal(result.outcome,'landed',variant)
      assert.equal(headChanged,true,variant)
      assert.equal(content,variant==='tracked-modified'?'incoming\n':existing,variant)
    }
  }
 }
 console.log(JSON.stringify(results,null,2))
}
const keepAlive=setInterval(()=>{},1000);run().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>clearInterval(keepAlive))
