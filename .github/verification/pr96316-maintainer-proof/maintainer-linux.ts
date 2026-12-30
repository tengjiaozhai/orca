import { applyCommit } from './src/main/git/worktrees/checkout/commit-actions'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
async function main(){
const reports=[]
for(const variant of ['legacy-raw','different-local','identical-local','unrelated-local']){
 const repo=mkdtempSync(resolve(process.argv[2],'maintainer-repo-'))
 const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 const name=variant==='legacy-raw'?Buffer.concat([Buffer.from(repo+'/legacy-'),Buffer.from([0xe9]),Buffer.from('.env')]):resolve(repo,'config.env')
 const local=variant==='unrelated-local'?resolve(repo,'local.env'):name
 git('init','-qb','main');git('config','user.name','Example');git('config','user.email','example@example.invalid');git('config','core.autocrlf','false')
 writeFileSync(resolve(repo,'README.md'),'base\n');git('add','README.md');git('commit','-qm','initial')
 git('checkout','-qb','side');writeFileSync(name,'incoming\n');git('add','-A');git('commit','-qm','add config');const target=git('rev-parse','HEAD')
 git('checkout','-q','main');writeFileSync(resolve(repo,'.git/info/exclude'),'*.env\n');const localBefore=variant==='identical-local'?'incoming\n':'local only\n';writeFileSync(local,localBefore)
 assert.equal(git('status','--porcelain'),'')
 const before=git('rev-parse','HEAD')
 let result:Awaited<ReturnType<typeof applyCommit>>|{outcome:string;message:string}
 try{result=await applyCommit(repo,'cherry-pick',target)}catch(e){result={outcome:'error',message:String(e)}}
 const localAfter=readFileSync(local,'utf8'),headChanged=git('rev-parse','HEAD')!==before
 const report={variant,operation:'cherry-pick',outcome:result.outcome,message:result.message,localBefore,localAfter,headChanged,preserved:localAfter===localBefore}
 reports.push(report);console.error(JSON.stringify(report))
 if(variant==='different-local'){assert.equal(result.outcome,'refused');assert.equal(localAfter,localBefore);assert.equal(headChanged,false)}
 if(variant==='identical-local'||variant==='unrelated-local'){assert.equal(result.outcome,'landed');assert.equal(localAfter,localBefore);assert.equal(readFileSync(name,'utf8'),'incoming\n')}
}
console.log(JSON.stringify(reports,null,2))
}
const keepAlive=setInterval(()=>{},1000);main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>clearInterval(keepAlive))
