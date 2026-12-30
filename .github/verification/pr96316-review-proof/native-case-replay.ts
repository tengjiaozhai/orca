import { applyCommit } from './src/main/git/worktrees/checkout/commit-actions'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, renameSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import assert from 'node:assert/strict'
const mode=process.argv[2]
const scratch=process.argv[3]
function init(){
 const repo=mkdtempSync(resolve(scratch,'case-'))
 const git=(...args:string[])=>execFileSync('git',['-c','user.name=Example','-c','user.email=example@example.invalid',...args],{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 const write=(name:string,value:string)=>{const target=resolve(repo,name);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,value)}
 const read=(name:string)=>{try{return readFileSync(resolve(repo,name),'utf8')}catch{return null}}
 const commit=(name:string,value:string)=>{write(name,value);git('add','--',name);git('commit','-qm','write config');return git('rev-parse','HEAD')}
 git('init','-qb','main');git('config','user.name','Example');git('config','user.email','example@example.invalid');git('config','core.autocrlf','false');commit('README.md','base\n')
 return {repo,git,write,read,commit}
}
async function main(){
 const results=[]
 const isSensitive=process.platform==='linux'
 for(const n of isSensitive?['distinct']:['case-add','case-revert','case-ancestor','unrelated-sibling']){
  const {repo,git,write,read,commit}=init()
  assert.equal(git('config','--type=bool','--default=false','--get','core.ignorecase'),isSensitive?'false':'true', 'Git must detect the native filesystem mode')
  let op:'cherry-pick'|'revert'='cherry-pick',target:string
  const incoming=n==='case-ancestor'?'config/settings/app.json':n==='unrelated-sibling'?'config/new.json':'config.env'
  const local=n==='case-ancestor'?'CONFIG/SETTINGS':n==='unrelated-sibling'?'CONFIG/local.env':'CONFIG.ENV'
  if(n==='case-revert'){commit(incoming,'incoming\n');git('rm','--',incoming);git('commit','-qm','remove old config');target=git('rev-parse','HEAD');op='revert'}
  else{git('checkout','-qb','side');target=commit(incoming,'incoming\n');git('checkout','-q','main')}
  write('.git/info/exclude',n==='case-ancestor'||n==='unrelated-sibling'?'CONFIG/\n':'CONFIG.ENV\n')
  write(local,'local only\n')
  assert.equal(git('status','--porcelain'),'')
  if(!isSensitive&&n!=='unrelated-sibling')assert.equal(read(n==='case-ancestor'?'config/settings':incoming),'local only\n','native mismatched case must resolve the local bytes')
  if(isSensitive)assert.equal(read(incoming),null)
  const head=git('rev-parse','HEAD')
  const result=await applyCommit(repo,op,target)
  const content=read(local);const changed=git('rev-parse','HEAD')!==head
  results.push({n,platform:process.platform,mode,outcome:result.outcome,message:result.message,content,changed})
  console.error(JSON.stringify(results.at(-1)))
  if(n==='unrelated-sibling'||n==='distinct'){assert.equal(result.outcome,'landed');assert.equal(content,'local only\n');assert.equal(read(incoming),'incoming\n')}
  else if(mode==='after'){
    assert.equal(result.outcome,'refused');assert.match(result.message??'',/ignored local file/);assert.equal(content,'local only\n');assert.equal(changed,false)
    assert.ok(!existsSync(resolve(repo,'.git','CHERRY_PICK_HEAD')));assert.ok(!existsSync(resolve(repo,'.git','REVERT_HEAD')))
    renameSync(resolve(repo,local),resolve(repo,'.git','saved-local-content'))
    assert.equal((await applyCommit(repo,op,target)).outcome,'landed')
    assert.equal(readFileSync(resolve(repo,'.git','saved-local-content'),'utf8'),'local only\n')
  } // Before: record what Git actually does on the native filesystem.
 }
 console.log(JSON.stringify(results,null,2))
}
const keepAlive=setInterval(()=>{},1000);main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>clearInterval(keepAlive))
