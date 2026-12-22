import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { until } from './fixture.mjs'
import { git, project } from './environment-fixture.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { EnvironmentMonitor } from '../src/environments.mjs'
import { environmentRow, registerEnvironment, updateEnvironment } from '../src/environment-ledger.mjs'
import { identity, resourceLock } from '../src/environment-fs.mjs'
import { saveSpace } from '../src/spaces.mjs'

const child=fileURLToPath(new URL('./environment-crash-child.mjs',import.meta.url))
function setup(t) {
  const f=project(t)
  const {store,home}=f
  store.set('environmentCrashTest',true)
  const call=(name,data)=>perform(store,name,data)
  const opts={space:'api',agent:'codex',mode:'worktree'}
  const preview=mode=>call('environmentPreview',{...opts,mode})
  const create=async(mode='worktree')=>call('environmentCreate',{...opts,mode,stamp:(await preview(mode)).stamp})
  const crash=(id,action,token=randomUUID())=>{
    const proc=spawnSync(process.execPath,[child,home,id,action,token],{encoding:'utf8',timeout:15000})
    assert.equal(proc.signal,'SIGKILL',proc.stderr)
    return token
  }
  return {...f,call,preview,create,crash}
}

test('工作树已创建或成果已发布时崩溃，从同一目录与操作回执恢复，不覆盖新变化',async t=>{
  const {store,call,crash,run,preview}=setup(t)
  const id=randomUUID()
  const {plan}=await preview('worktree')
  registerEnvironment(store,{id,key:randomUUID(),plan})
  crash(id,'prepare')
  assert.equal(environmentRow(store,id).phase,'preparing')
  const recovered=await call('environmentRecover',{id})
  assert.equal(recovered.phase,'ready')
  assert.equal(run('worktree','list').split('\n').length,2)
  const file=join(recovered.resources.work,'new.txt')
  writeFileSync(file,'saved\n')
  const key=crash(id,'collect')
  const receipt=store.one("SELECT * FROM environment_operations WHERE token=? AND kind='collect'",key)
  writeFileSync(file,'later\n')
  const artifact=await call('environmentCollect',{id,key})
  assert.equal(artifact.id,receipt.id)
  assert.match((await call('artifactDiff',{id:artifact.id})).text,/\+saved/)
  assert.equal((await call('environmentCollect',{id,key})).id,artifact.id)
  assert.equal(call('artifacts').length,1)
  await call('artifactAccept',{id:artifact.id})
  await assert.rejects(call('environmentCleanup',{id,dryRun:true}),/未归档/)
  assert.equal(readFileSync(file,'utf8'),'later\n')
})

for (const action of ['move','unlock','delete']) {
  test('回收进程中断 · '+action+' 后重开数据库，不重复删除或重建副本',async t=>{
    const {store,call,crash,create,run}=setup(t)
    const e=await create(action==='move'?'copy':'worktree')
    const {id,resources}=e
    const p=await call('environmentCleanup',{id,dryRun:true})
    crash(id,action,p.stamp)
    assert.equal(environmentRow(store,id).cleanup,'cleaning')
    await assert.rejects(call('environmentCleanup',{id,confirm:p.stamp}),/核实/)
    const verified=await call('environmentRecover',{id})
    if (action==='delete') {
      assert.equal(verified.cleanup,'cleaned')
      assert.equal((await call('environmentCleanup',{id,confirm:p.stamp})).duplicate,true)
    } else {
      assert.equal(identity(resources.work),e.physical)
      if (action==='unlock') assert.match(run('worktree','list','--porcelain'),/locked super-pokemon:/)
      await assert.rejects(call('environmentCleanup',{id,confirm:p.stamp}),/最新预览/)
      const next=await call('environmentCleanup',{id,dryRun:true})
      await call('environmentCleanup',{id,confirm:next.stamp})
    }
    assert.equal(existsSync(resources.work),false)
    assert.equal(run('worktree','list').split('\n').length,1)
  })
}

test('管理目录不能再登记，操作回执损坏只阻塞该环境',async t=>{
  const {store,create,call,home}=setup(t)
  const a=await create(),b=await create('copy')
  for (const root of [home,a.resources.work,b.resources.work,home+'-work'])
    assert.throws(()=>saveSpace(store,{id:'wrong',root}),/数据目录|副本/)
  store.run("UPDATE environment_operations SET detail='changed' WHERE environment=?",a.id)
  assert.throws(()=>environmentRow(store,a.id),/摘要/)
  const rows=snapshot(store).environments
  assert.ok(rows.find(r=>r.id===a.id).invalid)
  assert.equal(rows.find(r=>r.id===b.id).phase,'ready')
  await assert.rejects(call('environmentCleanup',{id:a.id,dryRun:true}),/摘要/)
  const inspection=await call('environmentInspect',{id:b.id})
  assert.equal(inspection.changed,false)
  assert.ok(inspection.usage.work.allocated>0 && inspection.usage.archive.allocated>0)
  assert.ok(!inspection.usage.work.truncated && inspection.usage.free>0)
  assert.equal(inspection.usage.profile,null)
})

test('默认仅提示到期，残留阶段需核实，真实操作锁优先于时间推断',async t=>{
  const {store,create,home,call}=setup(t)
  const {id,resources}=await create('copy')
  const m=new EnvironmentMonitor(store)
  updateEnvironment(store,id,{used:Date.now()-8*86400000})
  m.maintenance()
  m.maintenance()
  assert.equal(store.one("SELECT count(*) n FROM events WHERE source='environment' AND title LIKE '%复核%'").n,1)
  const saved=Date.now
  try {
    Date.now=()=>saved()-20000
    updateEnvironment(store,id,{phase:'checking_agent'})
  } finally {Date.now=saved}
  const unlock=resourceLock(home,'operation:'+id)
  try {
    m.maintenance()
    assert.equal(environmentRow(store,id).phase,'checking_agent')
  } finally {unlock()}
  m.maintenance()
  assert.equal(environmentRow(store,id).phase,'unknown')
  assert.equal(identity(resources.work),resources.copyId)
  await assert.rejects(call('environmentCleanup',{id,dryRun:true,discard:true}),/先核实/)
  assert.equal((await call('environmentRecover',{id})).phase,'ready')
})

test('只有创建意图时核实空记录，部分写入的原副本受保护，只能显式放弃',async t=>{
  const {store,call,crash,preview,run}=setup(t)
  const {plan}=await preview('worktree')
  const empty=randomUUID()
  registerEnvironment(store,{id:empty,key:empty,plan})
  const missing=await call('environmentRecover',{id:empty})
  assert.equal(missing.resources.neverCreated,true)
  assert.equal(missing.cleanup,'cleaned')
  assert.deepEqual(await call('environmentOrphans'),[])
  assert.equal(run('worktree','list').split('\n').length,1)
  const id=randomUUID()
  registerEnvironment(store,{id,key:id,plan})
  crash(id,'prepare')
  const path=join(plan.storage.root,id,'work-'+id,'login.js')
  writeFileSync(path,'incomplete')
  const partial=await call('environmentRecover',{id})
  assert.equal(partial.phase,'failed')
  assert.equal(partial.resources.incomplete,true)
  await assert.rejects(call('environmentCleanup',{id,dryRun:true}),/放弃/)
  assert.throws(()=>call('context',{space:'api',agent:'codex',environment:id,prompt:'x'}),/不可用/)
  assert.equal(readFileSync(path,'utf8'),'incomplete')
  const p=await call('environmentCleanup',{id,discard:true,dryRun:true})
  await call('environmentCleanup',{id,discard:true,confirm:p.stamp})
  assert.equal(existsSync(path),false)
  assert.equal((await call('environmentDetail',{id})).discarded,true)
  assert.equal(run('worktree','list').split('\n').length,1)
})
test('只改变暂存区中过滤文件的对象也会撤销放弃确认，无需读取或返回正文',async t=>{
  const {call,create}=setup(t)
  const {id,resources:{work}}=await create()
  const stage=path=>{
    const blob=git(work,'rev-parse','HEAD:'+path)
    git(work,'update-index','--add','--cacheinfo','100644,'+blob+',.env')
    return blob
  }
  stage('README.md')
  const cleanup=opts=>call('environmentCleanup',{id,discard:true,...opts})
  const before=await cleanup({dryRun:true})
  const later=stage('login.js')
  assert.equal(existsSync(join(work,'.env')),false)
  await assert.rejects(cleanup({confirm:before.stamp}),/预览指纹/)
  assert.equal(git(work,'rev-parse',':.env'),later)
  const after=await cleanup({dryRun:true})
  assert.doesNotMatch(JSON.stringify(after),/\.env|enabled/)
  assert.notEqual(before.stamp,after.stamp)
  await cleanup({confirm:after.stamp})
  assert.equal(existsSync(work),false)
})
test('显式放弃不冒充验收，归档元数据仍存在，待验收计数关闭',async t=>{
  const {call,create,store}=setup(t)
  const {id,resources}=await create('copy')
  writeFileSync(join(resources.work,'.env'),'private local value')
  const hidden=join(resources.work,'.config','private')
  mkdirSync(hidden,{recursive:true})
  writeFileSync(join(hidden,'note'),'initial private content')
  const a=await call('environmentCollect',{id})
  assert.equal(a.summary.complete,false)
  assert.equal(snapshot(store).counts.review,1)
  const earlier=await call('environmentCleanup',{id,dryRun:true,discard:true})
  writeFileSync(join(hidden,'note'),'later private content')
  await assert.rejects(call('environmentCleanup',{id,confirm:earlier.stamp,discard:true}),/预览指纹/)
  assert.equal(readFileSync(join(hidden,'note'),'utf8'),'later private content')
  const plan=await call('environmentCleanup',{id,dryRun:true,discard:true})
  assert.ok(!JSON.stringify(plan).includes('private'))
  assert.notEqual(plan.stamp,earlier.stamp)
  await call('environmentCleanup',{id,confirm:plan.stamp,discard:true})
  const row=call('artifacts')[0]
  assert.equal(row.id,a.id)
  assert.equal(row.discarded,true)
  assert.equal(row.accepted,null)
  assert.equal(snapshot(store).counts.review,0)
})


test('已确认回收等待公共目录锁时仍需保留后来编辑的副本',async t=>{
  const {create,store,home,call}=setup(t)
  const {id,resources,plan}=await create('copy')
  const cleanup=opts=>call('environmentCleanup',{id,...opts})
  const preview=await cleanup({dryRun:true})
  const unlock=resourceLock(home,'git:'+plan.source.repo.commonId)
  const attempt=cleanup({confirm:preview.stamp})
  const result=assert.rejects(attempt,/预览后有变化/)
  const later=join(resources.work,'after-review.txt')
  try {
    await until(()=>environmentRow(store,id).phase==='cleaning')
    await delay(350)
    writeFileSync(later,'must survive')
  } finally {unlock()}
  await result
  assert.equal(readFileSync(later,'utf8'),'must survive')
  assert.equal(environmentRow(store,id).cleanup,'failed')
  await call('environmentRecover',{id})
  await assert.rejects(cleanup({dryRun:true}),/未归档/)
  const a=await call('environmentCollect',{id})
  await call('artifactAccept',{id:a.id})
  const {stamp}=await cleanup({dryRun:true})
  await cleanup({confirm:stamp})
  await assert.rejects(cleanup({confirm:stamp,scope:'profile'}),/范围不同/)
  await assert.rejects(cleanup({confirm:stamp,discard:true}),/范围不同/)
  assert.equal((await cleanup({confirm:stamp})).duplicate,true)
})

test('控制端实例被替换后，即使资源回执仍在也不能查看内容、认领或删除副本',async t=>{
  const {create,store,call}=setup(t)
  const {id,resources}=await create()
  const owner=store.environmentInstance
  const artifact=await call('environmentCollect',{id})
  await call('artifactAccept',{id:artifact.id})
  const {stamp}=await call('environmentCleanup',{id,dryRun:true})
  store.run('UPDATE environment_controller SET instance=?',randomUUID())
  assert.equal(call('environments')[0].invalid,true)
  await assert.rejects(call('environmentCleanup',{id,confirm:stamp}),/所有者/)
  await assert.rejects(call('environmentRecover',{id}),/所有者/)
  await assert.rejects(call('artifactExport',{id:artifact.id}),/所有者/)
  assert.ok(existsSync(resources.work))
  store.run('UPDATE environment_controller SET instance=?',owner)
  assert.equal((await call('environmentCleanup',{id,confirm:stamp})).cleanup,'cleaned')
})

test('只读孤立资源检查核对历史补丁、收集回执、未登记的成果目录和遗留临时目录',async t=>{
  const {mkdirSync}=await import('node:fs')
  const {home,create,call}=setup(t)
  const {id,resources}=await create()
  writeFileSync(join(resources.work,'file.txt'),'first\n')
  const a=await call('environmentCollect',{id})
  await call('artifactAccept',{id:a.id})
  const {stamp}=await call('environmentCleanup',{id,dryRun:true})
  await call('environmentCleanup',{id,confirm:stamp})
  assert.deepEqual(await call('environmentOrphans'),[])
  const base=join(home,'artifacts',id)
  const unregistered=randomUUID(),foreign=randomUUID()
  mkdirSync(join(home,'artifacts',foreign),{mode:0o700})
  mkdirSync(join(base,unregistered),{mode:0o700})
  mkdirSync(join(base,'.collect-fixture'),{mode:0o700})
  const path=join(base,a.id,'cumulative.patch')
  writeFileSync(path,'incomplete')
  const issues=await call('environmentOrphans')
  assert.deepEqual(new Set(issues.map(r=>r.issue)),new Set(['unregistered_result','unregistered_archive','staging','archive_changed']))
  assert.equal(issues.find(r=>r.issue==='archive_changed').artifactId,a.id)
  assert.equal(readFileSync(path,'utf8'),'incomplete')
  assert.ok(existsSync(join(base,'.collect-fixture')))
  assert.ok(existsSync(join(base,unregistered)))
})

test('文件摘要正常但回执被改派时拒绝验收，验收后再损坏也不得回收唯一副本',async t=>{
  const {home,create,call}=setup(t)
  const e=await create('copy')
  writeFileSync(join(e.resources.work,'result.txt'),'result')
  const a=await call('environmentCollect',{id:e.id})
  const path=join(home,'artifacts',e.id,a.id,'receipt.json')
  const receipt=JSON.parse(readFileSync(path))
  writeFileSync(path,JSON.stringify({...receipt,copyId:'replaced'}))
  await assert.rejects(call('artifactAccept',{id:a.id}),/回执/)
  writeFileSync(path,JSON.stringify(receipt))
  await call('artifactAccept',{id:a.id})
  const dry=()=>call('environmentCleanup',{id:e.id,dryRun:true})
  const preview=await dry()
  writeFileSync(path,JSON.stringify({...receipt,runId:randomUUID()}))
  await assert.rejects(call('environmentCleanup',{id:e.id,confirm:preview.stamp}),/回执/)
  assert.equal(readFileSync(join(e.resources.work,'result.txt'),'utf8'),'result')
})
