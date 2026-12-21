import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { Store } from '../src/store.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { approve, beginDispatch, cancel, claim, recover, retry, settle, submit } from '../src/jobs.mjs'
import { ExecutionTimeout, Workers } from '../src/execution.mjs'
import { executionMonitor } from '../src/monitor.mjs'
import { receive } from '../src/events.mjs'

const queue = (store, space) => approve(store, submit(store, { space, prompt:'检查工程' }).id)
const detail = (store, id) => perform(store, 'job', { id })
const verify = (store, id) => perform(store, 'verify', { id, stopped:true, reason:'已核对进程及工作目录' })

function scene(t, kind) {
  const { store, home, local } = fixture(t)
  store.config.parallel = 1
  saveSpace(store, { id:'parent', kind, target:'dev', root:'/code' })
  saveSpace(store, { id:'child', kind, target:'dev', root:'/code/api' })
  local('other')
  const a = queue(store, 'parent'), b = queue(store, 'child'), c = queue(store, 'other')
  const result = Promise.withResolvers()
  const sent = []
  const workers = new Workers(store, async (spec, { signal }) => {
    sent.push(spec)
    signal.addEventListener('abort', () => result.reject(signal.reason), { once:true })
    return result.promise
  })
  workers.tick()
  assert.equal(sent.length, 1)
  return { store, home, workers, result, a, b, c, task:workers.active.get(a.id).task }
}

for (const kind of ['ssh', 'docker']) {
  for (const reason of ['cancelled', 'timeout', 'lost', 'interrupted']) {
    test(kind + ' 已发送后 ' + reason + ' 保留目录，独立资源不受阻，重开后仅明确核实可解除', async t => {
      const { store, home, workers, result, a, b, c, task } = scene(t, kind)
      if (reason === 'cancelled') {
        assert.equal(cancel(store, a.id).status, 'running')
        assert.equal(claim(store), undefined)
        workers.tick(true)
      } else if (reason === 'timeout') result.reject(new ExecutionTimeout('超时'))
      else if (reason === 'lost') result.reject(new Error('连接中断'))
      else await workers.close()
      await task
      assert.equal(store.job(a.id).status, 'unverified')
      recover(store)
      const other = new Store(home)
      try {
        recover(other)
        other.config.parallel = 1
        const load = executionMonitor(other)
        assert.equal(load.running.length, 0)
        assert.deepEqual(load.unverified.map(r=>r.id), [a.id])
        assert.equal(load.recent.length, 0)
        const held = detail(other, a.id)
        assert.ok(held.dispatch.dispatched && held.dispatch.disconnected)
        assert.equal(held.dispatch.connection, reason)
        assert.equal(held.dispatch.outcome, 'unknown')
        assert.equal(held.dispatch.released, null)
        assert.equal(!!held.dispatch.cancelRequested, reason === 'cancelled')
        assert.equal(held.execution.finished, null)
        assert.ok(load.queued.find(r=>r.id === b.id).reasons.some(r=>r.code === 'unverified' && r.job === a.id))
        assert.equal(claim(other).id, c.id)
        settle(other, c.id, 'succeeded', 'ok')
        assert.equal(claim(store), undefined)
        assert.throws(()=>retry(store, a.id), /核实/)
        assert.throws(()=>saveSpace(store, { id:'parent', mode:'work' }, true), /核实/)
        assert.throws(()=>perform(store, 'verify', { id:a.id }), /确认/)
        receive(store, 'test', { key:'fake', title:'伪造解除', action:'verify', id:a.id, stopped:true })
        assert.equal(claim(other), undefined)
        const released = verify(other, a.id)
        assert.equal(released.status, reason === 'cancelled' ? 'cancelled' : 'interrupted')
        const check = detail(store, a.id)
        assert.ok(check.dispatch.released)
        assert.equal(check.dispatch.basis, 'verified')
        assert.equal(check.dispatch.reason, '已核对进程及工作目录')
        assert.equal(check.dispatch.disconnected, held.dispatch.disconnected)
        const recent = executionMonitor(store).recent.find(r=>r.kind==='job' && r.id===a.id)
        assert.equal(recent.verified,check.dispatch.released)
        assert.equal(recent.finished,held.dispatch.disconnected)
        assert.doesNotMatch(recent.error,/请核实/)
        assert.throws(()=>verify(store, a.id), /待核实/)
        assert.equal(claim(store).id, b.id)
        assert.equal(claim(other), undefined)
        settle(store, a.id, 'succeeded', '迟到的错误结果')
        assert.deepEqual(detail(other, a.id), check)
        assert.equal(store.job(b.id).status, 'running')
      } finally { other.close() }
    })
  }
}

test('后台在目标检查期间退出，未提交许可的任务不会挡住同一目录或被重放', t => {
  const {store, home}=fixture(t)
  saveSpace(store,{id:'dev',ssh:'test.invalid',container:'worker',root:'/project'})
  const a=queue(store,'dev'), b=queue(store,'dev')
  assert.equal(claim(store).id,a.id)
  assert.equal(detail(store,a.id).dispatch.connection,'preparing')
  const restarted=new Store(home)
  try {
    recover(restarted)
    recover(restarted)
    const current=detail(restarted,a.id)
    assert.equal(current.status,'interrupted')
    assert.equal(current.dispatch.basis,'not_sent')
    assert.equal(current.dispatch.dispatched,null)
    assert.equal(executionMonitor(store).unverified.length,0)
    assert.equal(claim(restarted).id,b.id)
  } finally { restarted.close() }
})

test('派发前请求取消后重启，保存首次取消时间，确认未发出后直接取消', t => {
  const { store }=fixture(t)
  saveSpace(store,{id:'dev',ssh:'test.invalid',root:'/project'})
  const a=queue(store,'dev'), b=queue(store,'dev')
  const job=claim(store)
  const first=cancel(store,a.id)
  cancel(store,a.id)
  assert.throws(()=>beginDispatch(store,job,[]),/取消/)
  recover(store)
  const ended=detail(store,a.id)
  assert.equal(ended.status,'cancelled')
  assert.equal(ended.dispatch.cancelRequested,first.updated)
  assert.equal(ended.dispatch.dispatched,null)
  assert.equal(ended.dispatch.basis,'not_sent')
  assert.equal(claim(store).id,b.id)
})

test('遗留运行记录缺少派发明细时只能按未知占用恢复，允许本机核实一次', t => {
  const {store}=fixture(t)
  saveSpace(store,{id:'dev',ssh:'test.invalid',root:'/project'})
  const a=queue(store,'dev'), b=queue(store,'dev')
  claim(store)
  store.run('DELETE FROM job_dispatch WHERE job=?',a.id)
  const stopped=cancel(store,a.id)
  recover(store)
  recover(store)
  const held=detail(store,a.id)
  assert.equal(held.status,'unverified')
  assert.equal(held.dispatch?.outcome,'unknown')
  assert.equal(held.dispatch.dispatched,null)
  assert.equal(held.dispatch.cancelRequested,stopped.updated)
  assert.equal(claim(store),undefined)
  assert.equal(verify(store,a.id).status,'cancelled')
  assert.throws(()=>verify(store,a.id),/待核实/)
  assert.equal(claim(store).id,b.id)
})

test('断开时缺少或损坏的目标快照不能被推断为本机进程正常结束', t => {
  const {store,local}=fixture(t)
  local()
  const a=queue(store,'api'), b=queue(store,'api')
  assert.ok(beginDispatch(store,claim(store),[]))
  store.run("UPDATE jobs SET plan='{}' WHERE id=?",a.id)
  recover(store)
  const held=detail(store,a.id)
  assert.equal(held.status,'unverified')
  assert.equal(held.destination,null)
  assert.equal(held.dispatch.basis,null)
  assert.equal(claim(store),undefined)
  assert.equal(verify(store,a.id).status,'interrupted')
  assert.equal(claim(store).id,b.id)
})

test('异常派发记录不允许重发或作为未发送证据，缺失明细的占用重启后仍可核实',t=>{
  const {store,local}=fixture(t)
  local()
  const a=queue(store,'api'), b=queue(store,'api')
  const job=claim(store)
  store.run('UPDATE job_dispatch SET dispatched=1234 WHERE job=?',a.id)
  assert.throws(()=>beginDispatch(store,job,[]),/已派发/)
  settle(store,a.id,'failed','','','timeout','not_sent')
  assert.equal(detail(store,a.id).status,'unverified')
  store.run('DELETE FROM job_dispatch WHERE job=?',a.id)
  recover(store)
  const {dispatch}=detail(store,a.id)
  assert.equal(dispatch.connection,'unknown')
  assert.equal(dispatch.dispatched,null)
  assert.equal(dispatch.disconnected,null)
  assert.equal(dispatch.released,null)
  assert.equal(claim(store),undefined)
  verify(store,a.id)
  assert.equal(claim(store).id,b.id)
})

test('输出、工作区摘要和核实依据中的控制字符不能绕过凭据处理',t=>{
  const {store}=fixture(t)
  const secret='to\x01ken=example-not-a-real-credential'
  const space=saveSpace(store,{id:'dev',root:'/project',ssh:'host',summary:secret})
  assert.doesNotMatch(space.summary,/example/)
  const a=queue(store,'dev')
  assert.ok(beginDispatch(store,claim(store),[]))
  settle(store,a.id,'succeeded',secret)
  assert.doesNotMatch(store.job(a.id).result,/example/)
  const b=queue(store,'dev')
  assert.ok(beginDispatch(store,claim(store),[]))
  recover(store)
  assert.throws(()=>perform(store,'verify',{id:b.id,stopped:true,reason:secret}),/凭据/)
  assert.equal(store.job(b.id).status,'unverified')
  verify(store,b.id)
})

test('自定义执行器没有返回内容时，不能当作远端已经正常退出',async t=>{
  const {store,result,a,task}=scene(t,'ssh')
  result.resolve()
  await task
  assert.equal(store.job(a.id).status,'unverified')
  assert.equal(detail(store,a.id).dispatch.released,null)
})

test('后台在发送后异常退出，重启只保留资源，不会重放，迟到结果不能替代核实', async t => {
  const { store, home, result, a, b, c, task } = scene(t, 'ssh')
  const restarted = new Store(home)
  try {
    recover(restarted)
    recover(restarted)
    assert.equal(store.job(a.id).status, 'unverified')
    assert.equal(claim(store).id, c.id)
    assert.equal(store.job(b.id).status, 'queued')
    result.resolve('迟到结果')
    await task
    assert.equal(store.job(a.id).status, 'unverified')
    assert.equal(store.job(a.id).result, '')
    assert.equal(claim(restarted), undefined)
    verify(restarted, a.id)
    assert.equal(claim(restarted).id, b.id)
  } finally { restarted.close() }
})

test('已经提交派发标记后，迟到的未发送错误不能擦除时间或释放占用', async t => {
  const { store, result, a, b, c, task } = scene(t, 'docker')
  const before=detail(store,a.id).dispatch.dispatched
  result.reject(Object.assign(new Error('客户端错误'),{evidence:'not_sent'}))
  await task
  const after=detail(store,a.id)
  assert.equal(after.dispatch.dispatched,before)
  assert.equal(after.status,'unverified')
  assert.equal(after.dispatch.released,null)
  assert.equal(claim(store).id,c.id)
  assert.equal(store.job(b.id).status,'queued')
})

test('普通执行器抛出的错误字段不能冒充传输层退出证据', async t=>{
  const {store,result,a,b,c,task}=scene(t,'ssh')
  result.reject(Object.assign(new Error('模拟连接错误'),{evidence:'target_exit'}))
  await task
  const held=detail(store,a.id)
  assert.equal(held.status,'unverified')
  assert.equal(held.dispatch.basis,null)
  assert.equal(held.dispatch.outcome,'unknown')
  assert.equal(claim(store).id,c.id)
  assert.equal(store.job(b.id).status,'queued')
})

test('取消意图与可靠完成竞争，保留真实结果、取消记录和自动解除依据', async t => {
  const { store, result, task, a, b } = scene(t, 'docker')
  cancel(store, a.id)
  result.resolve('已完成')
  await task
  const job = detail(store, a.id)
  assert.equal(job.status, 'succeeded')
  assert.equal(job.result, '已完成')
  assert.ok(job.dispatch.cancelRequested)
  assert.equal(job.dispatch.basis, 'target_exit')
  assert.equal(job.dispatch.outcome, 'succeeded')
  assert.throws(()=>cancel(store, a.id), /结束/)
  assert.throws(()=>verify(store, a.id))
  assert.equal(claim(store).id, b.id)
})

test('目标返回时另一个客户端持有取消事务，写锁释放后只重试结算，不重放任务', async t=>{
  const {store,home,result,a,b,task}=scene(t,'ssh')
  const writer=new Store(home)
  store.db.exec('PRAGMA busy_timeout=5')
  writer.db.exec('BEGIN IMMEDIATE')
  const stopped=cancel(writer,a.id)
  const unlock=setTimeout(()=>writer.db.exec('COMMIT'),80)
  try {
    result.resolve('唯一一次执行的结果')
    await task
    const done=detail(store,a.id)
    assert.equal(done.status,'succeeded')
    assert.equal(done.dispatch.cancelRequested,stopped.updated)
    assert.equal(done.dispatch.basis,'target_exit')
    assert.equal(done.result,'唯一一次执行的结果')
    assert.equal(store.one("SELECT count(*) n FROM events WHERE source='agent' AND job=?",a.id).n,1)
    assert.equal(claim(store).id,b.id)
  } finally {
    clearTimeout(unlock)
    writer.close()
  }
})

test('智能气泡只提示待核实数量，已读后仍可进入监控，不传递目标或核实依据', async t => {
  const { store, result, a, task } = scene(t, 'ssh')
  perform(store,'smartBubbles',{ enabled:true, tone:'warm', agent:'codex', packs:{} })
  result.reject(new Error('连接中断'))
  await task
  const state = snapshot(store)
  assert.equal(state.mood,'waiting')
  assert.equal(state.bubble.target,'monitor')
  assert.match(state.bubble.hover,/1 个任务待核实/)
  assert.doesNotMatch(JSON.stringify(state.bubble),/dev|parent|code|检查工程|中断/)
  perform(store,'seen',{id:'all'})
  assert.equal(snapshot(store).bubble.target,'monitor')
  verify(store,a.id)
  assert.doesNotMatch(JSON.stringify(snapshot(store).bubble),/待核实|已核对进程/)
})

test('发送前 Docker 引擎检查明确失败，不遗留占用', async t => {
  const { store } = fixture(t)
  saveSpace(store, { id:'container', kind:'docker', target:'dev', root:'/code' })
  const a = queue(store, 'container'), b = queue(store, 'container')
  const old = process.env.DOCKER_HOST, context = process.env.DOCKER_CONTEXT
  try {
    delete process.env.DOCKER_CONTEXT
    process.env.DOCKER_HOST = 'tcp://forbidden.invalid:2375'
    const workers = new Workers(store)
    workers.tick()
    await workers.active.get(a.id).task
    const failed = detail(store, a.id)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.dispatch.dispatched, null)
    assert.equal(failed.dispatch.basis, 'not_sent')
    assert.equal(claim(store).id, b.id)
    assert.equal(executionMonitor(store).unverified.length, 0)
  } finally {
    if (old === undefined) delete process.env.DOCKER_HOST
    else process.env.DOCKER_HOST = old
    if (context === undefined) delete process.env.DOCKER_CONTEXT
    else process.env.DOCKER_CONTEXT = context
  }
})
