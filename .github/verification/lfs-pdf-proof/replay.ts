import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { getDiff } from './src/main/git/source-control/diffs/file-diff'
;(async()=>{
const [proof, phase] = process.argv.slice(2)
const data = JSON.parse(readFileSync(join(proof, 'pdf-data.json'), 'utf8'))
const old = Buffer.from(data.old, 'base64')
const modified = Buffer.from(data.new, 'base64')
const repo = join(proof, 'repo-' + phase)
mkdirSync(repo, {recursive:true})
const git = (args: string[]) => execFileSync('git', args, {cwd:repo,encoding:'utf8',stdio:'pipe'})
git(['init', '-q', '--initial-branch=main'])
git(['lfs','install','--local'])
git(['lfs','track','report.pdf'])
for (const name of ['report.pdf','plain.pdf']) writeFileSync(join(repo,name),old)
git(['add','.gitattributes','report.pdf','plain.pdf'])
git(['-c','user.name=PDF fixture','-c','user.email=fixture@example.test','-c','commit.gpgsign=false','commit','-qm','original'])
for (const name of ['report.pdf','plain.pdf']) writeFileSync(join(repo,name),modified)
const oid = createHash('sha256').update(old).digest('hex')
const pointer = git(['show','HEAD:report.pdf'])
assert.match(pointer,new RegExp('oid sha256:'+oid))
const store=join(repo,'.git','lfs','objects',oid.slice(0,2),oid.slice(2,4),oid)
assert.deepEqual(readFileSync(store),old)
const b64=(value:Buffer)=>value.toString('base64')
const plain=await getDiff(repo,'plain.pdf',false)
const lfs=await getDiff(repo,'report.pdf',false)
assert.equal(plain.kind,'binary');assert.equal(plain.originalContent,b64(old));assert.equal(plain.modifiedContent,b64(modified))
assert.equal(lfs.kind,'binary');assert.equal(lfs.modifiedContent,b64(modified))
if (phase==='before') {
  assert.equal(lfs.originalContent,'')
  console.log('BEFORE real LFS pointer has cached PDF but original side is empty; plain PDF control renders both')
}else{
  assert.equal(lfs.originalContent,b64(old))
  console.log('AFTER real LFS unstaged diff returns both exact PDF byte streams')
  git(['add','report.pdf'])
  try {
    const staged=await getDiff(repo,'report.pdf',true)
    assert.equal(staged.kind,'binary');assert.equal(staged.originalContent,b64(old));assert.equal(staged.modifiedContent,b64(modified))
    const capped=await getDiff(repo,'report.pdf',true,false,{maxContentBytes:500})
    assert.equal(capped.kind,'text');assert.ok(capped.originalContent.includes(oid))
    console.log('AFTER both staged LFS pointers preview exact PDFs; transport cap retains pointers')
  } finally {git(['reset','-q','HEAD','report.pdf'])}
  renameSync(store,store+'.backup')
  try {
    const missing=await getDiff(repo,'report.pdf',false)
    assert.equal(missing.originalContent,'');assert.equal(missing.modifiedContent,b64(modified))
    const corrupted=Buffer.from(old);corrupted[corrupted.length-20]^=1;writeFileSync(store,corrupted)
    const corrupt=await getDiff(repo,'report.pdf',false)
    assert.equal(corrupt.originalContent,'');assert.equal(corrupt.modifiedContent,b64(modified))
    console.log('AFTER missing and same-size wrong-digest cache objects do not preview')
  } finally {renameSync(store+'.backup',store)}
  const restored=await getDiff(repo,'report.pdf',false)
  assert.equal(restored.originalContent,b64(old))
  console.log('AFTER restored correct cache is reflected without a Git change; ordinary PDF control unchanged')
}
writeFileSync(join(proof,phase+'.json'),JSON.stringify({lfs,plain},null,2))

})().catch(error=>{console.error(error);process.exitCode=1})
