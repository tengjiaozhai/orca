const esbuild=require('esbuild')
const path=require('node:path')
const fs=require('node:fs')
const root=process.cwd()
// Reuse the exact unused-import boundary list of the proven Node probe.
const stubsSource=fs.readFileSync(path.join(__dirname,'build.cjs'),'utf8').split('const exportsBySpecifier=')[1].split('esbuild.build(')[0]
const stubs=Function('return ('+stubsSource.trim()+')')()
esbuild.build({entryPoints:[path.join(__dirname,'browser-entry.ts')],outfile:process.argv[2],bundle:true,platform:'browser',format:'iife',nodePaths:[path.join(root,'node_modules')],plugins:[{name:'unrelated-image-upload-boundary',setup(b){
 b.onResolve({filter:/.*/},a=>{
  if(Object.hasOwn(stubs,a.path)) return {path:a.path,namespace:'stub'}
  if(a.path.startsWith('@/'))return{path:path.resolve(root,'src/renderer/src',a.path.slice(2)+'.ts')}
 });
 b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path].map(x=>'export function '+x+'(){throw Error("unexpected image/upload call")}').join('\n')}))
}}]}).catch(e=>{console.error(e);process.exitCode=1})
