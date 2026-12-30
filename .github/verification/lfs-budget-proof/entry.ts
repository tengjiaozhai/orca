import assert from 'node:assert/strict'
import { getDiff } from './src/main/git/source-control/diffs/file-diff'
import {remoteRpcContentBudget} from './src/shared/remote-runtime/rpc/remote-rpc-content-budget'
import {gitDiffExceedsTransportBudget} from './src/shared/git/diff/git-diff-transport-budget'
const repo=process.argv[2]!
const budget=remoteRpcContentBudget('paired-client-request-1')
const diff=(maxContentBytes?:number)=>getDiff(repo,'report.pdf',true,false,{maxContentBytes})
const summary=(d:any)=>({kind:d.kind,old:d.originalContent.length,new:d.modifiedContent.length,overBudget:gitDiffExceedsTransportBudget(d,budget)})
;(async()=>{
 const full=await diff(),limited=await diff(budget)
 assert.equal(full.kind,'binary');assert.equal(limited.kind,'text')
 console.log('actual remote budget',budget,'sequential',summary(full),summary(limited))
 for(const order of ['local-first','paired-first']){
  const pair=order==='local-first'?await Promise.all([diff(),diff(budget)]):await Promise.all([diff(budget),diff()])
  const local=pair[order==='local-first'?0:1],paired=pair[order==='local-first'?1:0]
  console.log(order,'local',summary(local),'paired',summary(paired))
  if(process.env.FIXED==='1'){
   assert.equal(local.kind,'binary'); assert.equal(paired.kind,'text');assert.ok(!gitDiffExceedsTransportBudget(paired,budget))
  }else{
   if(order==='local-first'){assert.equal(paired.kind,'binary');assert.ok(gitDiffExceedsTransportBudget(paired,budget))}
   else assert.equal(local.kind,'text')
  }
 }
})().catch(e=>{console.error(e);process.exitCode=1})
