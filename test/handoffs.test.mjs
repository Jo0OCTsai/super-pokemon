import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { randomBytes,randomUUID } from 'node:crypto'
import { readFileSync,writeFileSync,renameSync,unlinkSync,symlinkSync,readdirSync } from 'node:fs'
import { project,git } from './environment-fixture.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { diskInput } from '../src/environment-provider.mjs'
import { previewEnvironment,createEnvironment } from '../src/environments.mjs'
import { blockSize,readPatch,verifyInput } from '../src/handoff-files.mjs'
import { collectFiles } from '../src/artifact-store.mjs'
import { receive } from '../src/handoff-receiver.mjs'
import { sha,stamp } from '../src/environment-fs.mjs'

async function setup(t,mode='worktree') {
  const f=project(t),db=f.store
  f.write('login.js','用户未提交的代码\n')
  f.write('scratch','个人笔记')
  const opts={mode,space:f.space.id,agent:'codex'}
  const {stamp:key}=await previewEnvironment(db,opts)
  async function copy() {
    const {id}=await createEnvironment(db,{...opts,stamp:key})
    return environmentRow(db,id)
  }
  const source=await copy()
  function patch() {
    const input={...diskInput(db,source),runId:randomUUID(),artifactId:randomUUID()}
    input.summary=collectFiles(input)
    const data=readPatch(input), {manifest}=input.summary.views.cumulative
    return {input,data,item:{id:randomUUID(),artifact:input.artifactId,seal:stamp(input.summary),bytes:data.length,sha256:sha(data),
      manifest,tree:input.summary.tree,baseline:source.resources.baseline}}
  }
  async function target(...patches) {
    const e=await copy()
    const batch={id:randomUUID(),target:{verification:false,shared:!!patches.length,environment:e.id,instance:e.instance,intent:e.intent,physical:e.physical,
      baseline:e.resources.baseline,revision:e.plan.source.revision,snapshot:e.plan.source.snapshot},items:patches.map(p=>p.item)}
    const send=(method,block)=>receive(db,e.id,method,batch,block)
    const upload=async()=>{
      const {parts}=await send('query')
      for (const [index,{offset:start}] of parts.entries()) {
        for (let offset=start;offset<patches[index].data.length;offset+=blockSize) {
          const data=patches[index].data.subarray(offset,offset+blockSize)
          await send('block',{index,offset,data,digest:sha(data)})
        }
      }
    }
    return {e,batch,send,upload,root:e.resources.work}
  }
  return {...f,sourceCopy:source,work:source.resources.work,patch,target}
}

test('实际工作树接收、分块续传、重发去重与回执查询，原目录脏状态及目标索引不变',async t=>{
  const {work,patch,target,store,home,source}=await setup(t)
  const binary=randomBytes(300000)
  writeFileSync(join(work,'login.js'),'export const enabled = true\n')
  writeFileSync(join(work,'image.bin'),binary)
  renameSync(join(work,'old.txt'),join(work,'中文 空格.md'))
  unlinkSync(join(work,'remove.txt'))
  const result=patch()
  const {send,upload,root,e,batch}=await target(result)
  const index=join(e.resources.repo.dir,'index'), before=readFileSync(index)
  assert.deepEqual((await send('query')).parts,[{offset:0,sha256:sha('')}])
  const data=result.data.subarray(0,blockSize)
  const block={index:0,offset:0,data,digest:sha(data)}
  await assert.rejects(send('block',{...block,digest:sha('bad')}),/摘要/)
  await send('block',block)
  assert.equal((await send('block',block)).offset,blockSize)
  assert.deepEqual((await send('query')).parts,[{offset:blockSize,sha256:sha(data)}])
  await assert.rejects(send('publish'),/未完成/)
  await upload()
  const {receipt}=await send('publish')
  assert.equal(receipt.tree,result.input.summary.tree)
  assert.deepEqual((await send('query')).receipt,receipt)
  assert.deepEqual((await send('publish')).receipt,receipt)
  assert.deepEqual(readFileSync(index),before)
  assert.equal(git(root,'rev-parse','HEAD'),e.plan.source.revision)
  assert.deepEqual(readFileSync(join(root,'image.bin')),binary)
  assert.equal(readFileSync(join(root,'中文 空格.md'),'utf8'),'rename me\n')
  assert.equal(readFileSync(join(source,'login.js'),'utf8'),'用户未提交的代码\n')
  assert.equal(readFileSync(join(source,'scratch'),'utf8'),'个人笔记')
  const files=readdirSync(join(home,'artifacts',e.id,'receive-'+batch.id))
  assert.deepEqual(files.sort(),['prepared','receipt'])
  writeFileSync(join(root,'login.js'),'tampered')
  assert.throws(()=>verifyInput(diskInput(store,environmentRow(store,e.id))),/变化/)
  await assert.rejects(send('query'),/变化/)
})
test('跨补丁变更同名文件或含链接拒绝应用；不重叠的成果在新副本确定性集成',async t=>{
  const {work,patch,target}=await setup(t,'copy')
  writeFileSync(join(work,'login.js'),'A')
  const a=patch()
  writeFileSync(join(work,'login.js'),'B')
  const b=patch()
  const conflict=await target(a,b)
  await conflict.upload()
  await assert.rejects(conflict.send('publish'),/同一文件/)
  assert.equal(readFileSync(join(conflict.root,'login.js'),'utf8'),'export const enabled = false\n')
  writeFileSync(join(work,'login.js'),'export const enabled = false\n')
  writeFileSync(join(work,'other.txt'),'different')
  const c=patch()
  const ok=await target(a,c)
  await ok.upload()
  await ok.send('publish')
  assert.equal(readFileSync(join(ok.root,'login.js'),'utf8'),'A')
  assert.equal(readFileSync(join(ok.root,'other.txt'),'utf8'),'different')
  symlinkSync('other.txt',join(work,'link'))
  const link=await target(patch())
  await link.upload()
  await assert.rejects(link.send('publish'),/链接/)
})
test('补丁摘要、文件清单、源归档、目标身份或内容异常均拒绝',async t=>{
  const {work,patch,target,home}=await setup(t,'copy')
  writeFileSync(join(work,'login.js'),'x')
  const a=patch()
  const x=await target(a)
  x.batch.target.physical+='replaced'
  await assert.rejects(x.send('query'),/不匹配/)
  const bad=await target({...a,item:{...a.item,manifest:sha('fake')}})
  await bad.upload()
  await assert.rejects(bad.send('publish'),/清单/)
  const dirty=await target(a)
  await dirty.upload()
  writeFileSync(join(dirty.root,'untracked'),'extra')
  await assert.rejects(dirty.send('publish'),/副本/)
  writeFileSync(join(home,'artifacts',a.input.id,a.input.artifactId,'cumulative.patch'),'fake')
  assert.throws(()=>readPatch(a.input),/摘要/)
})
