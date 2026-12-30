import { applyCommit } from './src/main/git/worktrees/checkout/commit-actions'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, renameSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
function init(){
 const repo=mkdtempSync(resolve(process.argv[3],'pr96316-review-'))
 const git=(...args:string[])=>execFileSync('git',['-c','user.name=Example','-c','user.email=example@example.invalid',...args],{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 const write=(name:string,value:string)=>writeFileSync(resolve(repo,name),value)
 const read=(name:string)=>readFileSync(resolve(repo,name),'utf8')
 git('init','-qb','main');git('config','user.name','Example');git('config','user.email','example@example.invalid');write('README','base\n');git('add','README');git('commit','-qm','initial')
 return {repo,git,write,read}
}
async function invoke(repo:string,op:'cherry-pick'|'revert',target:string) {
 try{return await applyCommit(repo,op,target)}catch(e){return {outcome:'error',message:String(e)}}
}
async function main(){
 const mode=process.argv[2], results=[]
 // A raw Linux pathname that can arrive from an archive created in an older locale.
 {
  const {repo,git}=init()
  const raw=Buffer.concat([Buffer.from(repo+'/legacy-'),Buffer.from([0xe9]),Buffer.from('.env')])
  git('checkout','-qb','side');writeFileSync(raw,'incoming\n');git('add','-A');git('commit','-qm','add config');const target=git('rev-parse','HEAD')
  git('checkout','-q','main');writeFileSync(resolve(repo,'.git/info/exclude'),'*.env\n');writeFileSync(raw,'local only\n');assert.equal(git('status','--porcelain'),'')
  const head=git('rev-parse','HEAD');const result=await invoke(repo,'cherry-pick',target)
  const content=readFileSync(raw,'utf8');const changed=git('rev-parse','HEAD')!==head
  results.push({variant:'raw-non-utf8',result,content,changed})
  console.error(JSON.stringify(results.at(-1)))
  if(mode==='after'){assert.equal(content,'local only\n');assert.equal(changed,false);assert.ok(['refused','error'].includes(result.outcome))}
  else {assert.equal(content,'incoming\n');assert.equal(result.outcome,'landed')}
 }
 for(const op of ['cherry-pick','revert'] as const){
  const {repo,git,write,read}=init();write('old.env','original\nline2\nline3\n');git('add','old.env');git('commit','-qm','base config');git('checkout','-qb','side')
  write('old.env','modified\nline2\nline3\n');git('commit','-qam','change config');const target=git('rev-parse','HEAD')
  if(op==='cherry-pick')git('checkout','-q','main')
  else {git('checkout','-q','side');git('checkout','-qb','current')}
  git('mv','old.env','new.txt');git('commit','-qm','rename config')
  write('.git/info/exclude','*.env\n');write('old.env','local only\n');assert.equal(git('status','--porcelain'),'')
  const head=git('rev-parse','HEAD');const result=await invoke(repo,op,target)
  const beforeRetry={outcome:result.outcome,oldContent:read('old.env'),newContent:read('new.txt'),changed:git('rev-parse','HEAD')!==head}
  results.push({variant:'rename-'+op,...beforeRetry})
  console.error(JSON.stringify(results.at(-1)))
  if(mode==='after'){assert.equal(result.outcome,'landed');assert.equal(read('old.env'),'local only\n');assert.equal(read('new.txt'),op==='cherry-pick'?'modified\nline2\nline3\n':'original\nline2\nline3\n')}
  else {
    assert.equal(result.outcome,'refused');assert.equal(read('old.env'),'local only\n');assert.equal(git('rev-parse','HEAD'),head)
    git(op,'--no-edit',target)
    assert.equal(read('old.env'),'local only\n')
    assert.equal(read('new.txt'),op==='cherry-pick'?'modified\nline2\nline3\n':'original\nline2\nline3\n')
    ;(results.at(-1) as Record<string, unknown>).rawGitControl = 'landed; original ignored local file kept'
  }
 }
 // A valid UTF-8 replacement code point is not a byte-decoding failure.
 {
  const {repo,git,write,read}=init();git('checkout','-qb','side');write('valid-�.env','incoming\n');git('add','-A');git('commit','-qm','unicode config');const target=git('rev-parse','HEAD');git('checkout','-q','main');write('.git/info/exclude','*.env\n')
  const result=await invoke(repo,'cherry-pick',target)
  assert.equal(result.outcome,'landed');assert.equal(read('valid-�.env'),'incoming\n')
  results.push({variant:'valid-unicode',outcome:result.outcome})
 }
 console.log(JSON.stringify(results,null,2))
}
const keepAlive=setInterval(()=>{},1000);main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>clearInterval(keepAlive))
