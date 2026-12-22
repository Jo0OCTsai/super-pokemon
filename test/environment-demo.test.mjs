import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync,readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture,until } from './fixture.mjs'
import { perform,snapshot } from '../src/app.mjs'
import { seedDemo } from '../src/demo.mjs'
import { startDaemon } from '../src/daemon.mjs'

test('Demo · 无 Git、Docker 或模型的临时并行案例，Diff、报告、恢复、验收、保留与回收',async t=>{
  const {store,home}=fixture(t)
  const api=(action,data)=>perform(store,action,data)
  assert.throws(()=>api('environmentDemo'))
  seedDemo(store)
  const path=process.env.PATH
  process.env.PATH=home
  store.config.parallel=3
  store.set('smartBubbles',{enabled:true,tone:'warm',agent:'codex'})
  const daemon=startDaemon(store,{headless:true,pollMs:50})
  try {
    const tasks=await api('environmentDemo')
    await until(()=>api('environments').filter(e=>e.busy).length>=2)
    await until(()=>api('artifacts').length===3,17000)
    const board=snapshot(store)
    assert.equal(board.counts.review,3)
    assert.equal(board.bubble.target,'environments')
    assert.doesNotMatch(JSON.stringify(board.bubble),/stream|\/demo|sha256|src|OAuth/)
    assert.ok(board.environments.every(e=>e.simulated && e.phase==='awaiting_review'))
    assert.equal(existsSync(home+'-work'),false)
    const id=tasks[0].environment
    const a=api('artifacts',{environment:id})[0]
    const manifest=(await api('artifactShow',{id:a.id})).files
    assert.equal(manifest[0].added,5)
    assert.equal(manifest[0].removed,1)
    const other=api('artifacts',{environment:tasks[1].environment})[0]
    const validation=(await api('artifactShow',{id:other.id})).files
    assert.ok(validation.some(f=>f.name==='test/validation.test.ts'))
    assert.match((await api('artifactDiff',{id:a.id})).text,/exchange/)
    assert.match((await api('artifactDiff',{id:a.id,report:0})).text,/"simulated": true/)
    assert.ok(!existsSync(join(store.requireSpace('stream').root,'src')))
    const out=await api('artifactExport',{id:a.id})
    assert.match(readFileSync(out.path,'utf8'),/diff --git/)
    await api('environmentFault',{id})
    assert.equal((await api('environmentDetail',{id})).phase,'unknown')
    await api('environmentRecover',{id})
    await api('environmentRetain',{id})
    await api('artifactAccept',{id:a.id})
    await assert.rejects(api('environmentCleanup',{id,dryRun:true}),/保留/)
    await api('environmentRetain',{id,retain:false})
    const preview=await api('environmentCleanup',{id,dryRun:true})
    await api('environmentCleanup',{id,confirm:preview.stamp})
    assert.equal((await api('environmentDetail',{id})).phase,'cleaned')
    assert.equal((await api('artifactShow',{id:a.id})).files.length,3)
  } finally {
    await daemon.close()
    process.env.PATH=path
  }
})

test('环境历史分页保留活跃和专用 HOME，翻页时有新增也不重复，损坏登记逐项阻断',async t=>{
  const {store}=fixture(t)
  seedDemo(store)
  const {seedHistory}=await import('./environment-fixture.mjs')
  const {registerEnvironment,updateEnvironment}=await import('../src/environment-ledger.mjs')
  const {randomUUID}=await import('node:crypto')
  const api=(action,data)=>perform(store,action,data)
  const {plan}=await api('environmentPreview',{space:'stream',agent:'pi',mode:'docker',template:'node24'})
  const id=randomUUID()
  registerEnvironment(store,{id,key:randomUUID(),plan})
  updateEnvironment(store,id,{phase:'cleaned',cleanup:'cleaned',resources:{
    copyId:'demo-'+id,profileId:'history-'+id,copyRemoved:true,removed:true}})
  const ids=await seedHistory(store,60)
  store.run('UPDATE environments SET seal=? WHERE id=?','changed',ids[1])
  const first=snapshot(store)
  assert.equal(first.environments.length,25)
  assert.equal(first.environmentHistory.total,61)
  assert.ok(first.environments.find(r=>r.id===id)?.profileKept)
  const history=first.environments.filter(e=>e.id!==id)
  let before=first.environmentHistory.before
  await seedHistory(store,2)
  while (before) {
    const next=api('environmentHistory',{before})
    assert.ok(next.rows.length>0 && next.rows.length<=24)
    history.push(...next.rows)
    before=next.before
  }
  assert.deepEqual(history.map(e=>e.id),ids.toReversed())
  assert.ok(history.find(e=>e.id===ids[1]).invalid)
  assert.equal(api('environments').length,63)
  assert.throws(()=>api('environmentHistory',{before:{ordinal:-1,updated:2}}),/历史位置/)
})
