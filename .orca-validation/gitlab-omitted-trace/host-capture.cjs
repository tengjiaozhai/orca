const fs=require('fs'),path=require('path'),M=require('module'),es=require('esbuild'),assert=require('assert/strict'),base=path.resolve('src'),old=M._load,res=M._resolveFilename,cp=require('child_process')
let script=''
const marker='[Earlier log output omitted: this job log is too large to load in full.]'
const producer=base+'/main/gitlab/pipelines/pipeline-job-mutations.ts'
for(const ext of ['.ts','.tsx']) require.extensions[ext]=(m,f)=>m._compile(es.transformSync(fs.readFileSync(f,'utf8'),{loader:ext.slice(1),format:'cjs',target:'es2022',jsx:'automatic'}).code,f)
M._resolveFilename=function(r,p,...a){if(r.startsWith('#shared/'))r=path.join(base,'shared',r.slice(8));if(r.startsWith('@/'))r=path.join(base,'renderer/src',r.slice(2));if(r==='@orca/process-host')r=base+'/packages/process-host/src/run-process.ts';else if(r.startsWith('@orca/process-host/'))r=base+'/packages/process-host/src/'+r.slice('@orca/process-host/'.length)+'.ts';return res.call(this,r,p,...a)}
const mocks={
'merge-request-project-resolution':{withProjectRef:async(_r,_p,_c,ref,fn)=>fn(ref,'')},
'gitlab-project-ref-resolution':{glabHostnameArgs:()=>[],glabProjectExecOptions:()=>({cwd:process.cwd()})},
'configured-proxy-child-env':{withConfiguredProxyEnv:(env)=>env??process.env},
'wsl-command-resolution':{resolveCommandAsync:async()=>({binary:process.execPath,command:process.execPath,args:['-e',script],cwd:process.cwd(),wsl:null})},
'default-wsl-cli-fallback':{resolveDefaultWslCliFallback:async()=>null}, 'default-wsl-cli-use':{noteDefaultWslCliUsed:()=>{}},'github-cli-host-fallback':{isHostCommandMissing:()=>false},
'hosted-cli-deadline-log':{logHostedCliDeadlineKill:()=>{}},
'command-path-resolver':{resolveSelectedLocalCommand:async(cmd)=>cmd},
'child-process-helper':{childProcessHelperActive:()=>false},
'worker-thread-child-process':{workerDisabled:()=>true},
'strict-posix-worker-run':{},
'process-spec-worker-launch':{launchProcessSpecOnWindowsWorker:()=>null,launchPlainProcessSpecOnPosixWorker:()=>null}
}
M._load=function(r,p,...a){const k=r.split('/').pop();if(k==='exec-file-capture')return old.call(this,base+'/main/git/command-runner/process-capture/exec-file-capture-to-termination.ts',p,...a);return Object.hasOwn(mocks,k)?mocks[k]:old.call(this,r,p,...a)}
const repo=process.cwd()
const long=`const fs=require('fs'),p=require('path');let total=0,n=0;
function walk(d){for(const f of fs.readdirSync(d,{withFileTypes:true})){let full=p.join(d,f.name);if(f.isDirectory())walk(full);else if(/\\.(ts|tsx)$/.test(f.name)&&total<11*1024*1024){const rel=p.relative(process.cwd(),full);const includes=Array.from({length:28},(_,i)=>' -I/build/workspace/packages/dependency-'+i+'/include/platform/linux/x86_64').join('');const row='2026-12-30T01:00:00.000Z 01O ['+(++n)+'/12000] c++ -std=c++20 -O2 -g -Wall -Wextra -DPROJECT_CI=1'+includes+' -c /build/workspace/'+rel+' -o /build/out/'+rel+'.o\\n';total+=Buffer.byteLength(row);process.stdout.write(row)}}}
walk(p.join(process.cwd(),'src'));process.stdout.write('ERROR: tests failed after build\\n');`
async function probe(big){script=big?long:"process.stdout.write('Compiling 3 files\\nTests passed\\n')";const {getJobTrace}=require(producer);const result=await getJobTrace(repo,42,undefined,null,{host:'gitlab.example.invalid',path:'fixture/project'});assert.equal(result.ok,true);assert.equal(result.trace.startsWith(marker+'\n'),big);assert.equal(result.trace.endsWith(big?'ERROR: tests failed after build\n':'Tests passed\n'),true);assert.equal(result.traceHeadCode,big&&process.env.EXPECTED_FIXED==='true'?'gitLabJobTraceHeadOmitted':undefined);if(!big)assert.equal(result.trace,'Compiling 3 files\nTests passed\n');else assert(Buffer.byteLength(result.trace)>9*1024*1024&&Buffer.byteLength(result.trace)<=10*1024*1024+marker.length+1);console.log(JSON.stringify({fixed:process.env.EXPECTED_FIXED,big,traceBytes:Buffer.byteLength(result.trace),code:result.traceHeadCode??null,hash:require('crypto').createHash('sha256').update(result.trace).digest('hex')}));return result}
(async()=>{const big=await probe(true),small=await probe(false);fs.writeFileSync(process.argv[2],JSON.stringify({big,small}));})().catch(e=>{console.error(e);process.exitCode=1})
