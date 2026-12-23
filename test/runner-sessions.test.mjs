import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { installHarness, logAt } from './session-harness.mjs'
import { setupNode, startListener } from './runner-fixture.mjs'
import { until } from './fixture.mjs'
import { verify } from '../src/jobs.mjs'
import { blockingJob } from '../src/scheduler.mjs'
import { Store } from '../src/store.mjs'
import { saveConfig } from '../src/settings.mjs'
import { RunnerStore, upgradeRunner } from '../src/runner-store.mjs'
import { digest, RunnerError } from '../src/runner-contract.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { probeSpace } from '../src/runner-sync.mjs'
import { newSession, sendMessage, sessionOptions, sessionDetail, requestList, answerRequest, changeSession } from '../src/sessions.mjs'

async function setup(t,{sessions=true,invoke}={}) {
  const f=setupNode({structured:true})
  const root=f.space.root
  installHarness(f.base)
  f.space.mode=f.rule.mode='work'
  f.rule.sessions=sessions
  f.write()
  const store=new Store(join(f.base,'controller'))
  saveConfig(store,{timeoutSeconds:30})
  saveSpace(store,f.space)
  const remote=new RunnerStore(f.home)
  const log=[]
  const rpc=async(place,message,opts)=>{
    log.push(message)
    if (invoke) return invoke(f,place,message,opts)
    return f.rpc(place,message,opts)
  }
  let node,daemon
  const listen=async()=>node=await startListener(f)
  const start=()=>daemon=startDaemon(store,{headless:true,pollMs:50,runnerRpc:rpc})
  t.after(async()=>{
    await daemon?.close()
    try {
      remote.run('UPDATE runs SET heartbeat=heartbeat WHERE 1')
      for (const r of remote.all("SELECT * FROM runs WHERE finished IS NULL AND phase<>'unknown'")) {
        try {
          remote.page({runId:r.id,ticket:r.ticket,fingerprint:r.fingerprint,after:0,cancel:true,since:{revision:0,seal:null}})
          await until(()=>remote.one('SELECT finished FROM runs WHERE id=?',r.id)?.finished,3500)
        } catch { /* Explicitly damaged test records stay unknown. */ }
      }
    } finally { await node?.close(); remote.close(); store.close(); f.close() }
  })
  await listen()
  start()
  const detail=id=>sessionDetail(store,{id})
  const begin=text=>newSession(store,{space:'remote',text}).id
  const wait=async(id,status,timeout=11000)=>{
    try { return await until(()=>{const d=detail(id);return d.status===status && d},timeout) }
    catch { const d=detail(id); assert.fail(JSON.stringify({status:d.status,expected:status,error:d.error,turn:d.turns.at(-1),ops:log.map(m=>m.op)}).slice(0,2500)) }
  }
  return {f,store,remote,root,log,begin,wait,detail,listen,start,daemon,node,calls:()=>logAt(root)}
}

test('会话 v2 · 离线期间请求审批，双端重启后补发、追加、允许、下一轮原生恢复', {timeout:40000},async t=>{
  const {store,remote,root,begin,wait,listen,start,daemon,node,calls,log}=await setup(t)
  const id=begin('offline')
  const current=await wait(id,'running')
  const firstRun=current.runId
  await daemon.close()
  await node.close('SIGKILL')
  writeFileSync(join(root,'request'),'')
  await until(()=>JSON.parse(remote.one('SELECT snapshot FROM runs WHERE id=?',firstRun).snapshot)?.requests.length)
  assert.equal(requestList(store).length,0)
  const next=await listen()
  assert.notEqual(node.hello.boot,next.hello.boot)
  start()
  const d=await wait(id,'waiting_approval')
  assert.equal(d.nativeId,current.nativeId)
  const a=requestList(store)[0]
  assert.equal(a.valid,true)
  assert.equal(a.sessionId,id)
  const cmd={id,text:'补充要求',clientKey:'unique'}
  sendMessage(store,cmd)
  assert.equal(sendMessage(store,cmd).duplicate,true)
  await until(()=>calls().find(c=>c.method==='turn/steer'),6000)
  answerRequest(store,{id:a.id,decision:'allow'})
  const finish=await wait(id,'idle')
  assert.equal(finish.turns[0].messages.at(-1).body,'accept 补充要求')
  assert.equal(finish.turns[0].requests[0].deliveryStatus,'resolved')
  assert.equal(finish.turns[0].events.filter(e=>e.type==='tool_started').length,1)
  assert.equal(store.job(d.jobId).result,'')
  assert.equal(remote.used(),0)
  sendMessage(store,{id,text:'第二次'})
  const again=await wait(id,'idle')
  assert.equal(again.nativeId,d.nativeId)
  assert.equal(again.turns.length,2)
  assert.notEqual(again.turns[1].runId,firstRun)
  assert.equal(calls().filter(c=>c.method==='turn/start').length,2)
  assert.equal(calls().filter(c=>c.method==='turn/steer').length,1)
  assert.equal(calls().filter(c=>c.method==='thread/resume').length,1)
  assert.equal(calls().filter(c=>c.result?.decision==='accept').length,1)
  assert.ok(log.some(c=>c.op==='query' && c.since.revision>0))
  assert.equal(log.filter(c=>c.op==='start').length,2)
  changeSession(store,{id,action:'close'})
  assert.equal(store.one('SELECT lifecycle FROM managed_sessions WHERE id=?',id).lifecycle,'closed')
})

test('会话 v2 · 决策已送达但回执丢失，查询原命令，不重复批准',async t=>{
  let lost=false
  const {store,begin,wait,calls,f,log}=await setup(t,{invoke:async(f,place,m,opts)=>{
    const result=await f.rpc(place,m,opts)
    if (m.op==='control' && !lost) { lost=true; throw new RunnerError('connection') }
    return result
  }})
  const id=begin('ask')
  const d=await wait(id,'waiting_approval')
  answerRequest(store,{id:d.requestId,decision:'deny'})
  const held=await wait(id,'disconnected')
  assert.equal(held.canSend,false)
  assert.throws(()=>answerRequest(store,{id:d.requestId,decision:'allow'}))
  const finished=await wait(id,'idle')
  assert.equal(finished.turns[0].requests[0].deliveryStatus,'resolved')
  const requests=log.filter(x=>x.op==='control')
  assert.equal(requests.length,1)
  const receipt=await f.rpc(f.space,requests[0],{permit:()=>assert.fail('不应重发正文')})
  assert.equal(receipt.frame.status,'written')
  await assert.rejects(f.rpc(f.space,{...requests[0],commandHash:digest('changed')}),{code:'conflict'})
  assert.equal(calls().filter(c=>c.result?.decision==='decline').length,1)
})

test('会话 v2 · 远端中断保留原会话，必须收到进程组退出证据',async t=>{
  const {store,begin,wait,calls,remote}=await setup(t)
  const id=begin('hang')
  const d=await wait(id,'running')
  changeSession(store,{id,action:'interrupt',expectedRun:d.runId})
  const done=await wait(id,'idle')
  assert.equal(done.turns[0].status,'cancelled')
  assert.equal(calls().filter(c=>c.method==='turn/interrupt').length,1)
  assert.equal(JSON.parse(remote.one('SELECT proof FROM runs WHERE id=?',d.runId).proof).groupStopped,true)
  sendMessage(store,{id,text:'恢复'})
  assert.equal((await wait(id,'idle')).nativeId,d.nativeId)
})

test('会话 v2 · 节点默认不授权、旧协议拒绝，不回落到单次执行',async t=>{
  const {begin,wait,calls,remote}=await setup(t,{sessions:false})
  assert.match((await wait(begin('hello'),'failed')).error,/会话协议/)
  assert.equal(remote.used(),0)
  assert.deepEqual(calls(),[])
})
test('会话 v2 · 旧桥仅识别 v1，协商前不发送正文',async t=>{
  const {begin,wait,log}=await setup(t,{invoke:()=>{throw new RunnerError('protocol')}})
  assert.match((await wait(begin('hello'),'failed')).error,/升级 Runner/)
  assert.deepEqual(log,[{op:'negotiate',versions:[2]}])
})
test('会话 v2 · 替换物理目录后不能在同一路径恢复，旧历史不覆盖',async t=>{
  const {store,begin,wait,root,calls}=await setup(t)
  const id=begin('first')
  const prior=await wait(id,'idle')
  renameSync(root,root+'-old')
  mkdirSync(root)
  sendMessage(store,{id,text:'do not send'})
  const d=await wait(id,'failed')
  assert.equal(d.nativeId,prior.nativeId)
  assert.match(d.error,/绑定|目标/)
  assert.deepEqual(calls(),[])
})

test('会话 v2 · 旧节点只能在停服且无未决执行时升级，身份与历史不变',async t=>{
  const f=setupNode()
  t.after(f.close)
  const service=await startListener(f)
  const request=f.start('history')
  const original=await f.rpc(f.space,request,{permit:()=>'history'})
  const query={op:'query',runId:request.runId,fingerprint:request.fingerprint,ticket:original.frame.ticket,after:0}
  const first=await until(async()=>{const {frame}=await f.rpc(f.space,query);return frame.proof && frame})
  try { assert.throws(()=>upgradeRunner(f.home),/先停止/) } finally { await service.close() }
  const db=new RunnerStore(f.home)
  db.db.exec('DROP TABLE artifacts;DROP TABLE environment_operations;DROP TABLE environments;DROP TABLE registry.environments;DROP TABLE environment_withdrawals;DROP TABLE registry.environment_withdrawals;DROP INDEX session_order;'+['session_id','turn_position','session_binding','native_id','snapshot','inbox','test_output']
    .map(name=>'ALTER TABLE runs DROP COLUMN '+name+';').join('')+'PRAGMA user_version=1; PRAGMA registry.user_version=1;')
  db.close()
  assert.throws(()=>new RunnerStore(f.home),/upgrade/)
  const report=upgradeRunner(f.home)
  assert.equal(report.from,1)
  assert.equal(report.instance,f.space.runnerId)
  assert.equal(upgradeRunner(f.home).from,4)
  const upgraded=new RunnerStore(f.home)
  try {
    const {op,...args}=query
    assert.deepEqual(upgraded.page({...args,cancel:false}),first)
    assert.equal(upgraded.used(),0)
  } finally { upgraded.close() }
})

test('会话 v2 · Codex 只允许取消时拒绝并结束本轮，仍可恢复上下文',async t=>{
  const {store,begin,wait,calls}=await setup(t)
  const id=begin('cancelOnly')
  const d=await wait(id,'waiting_approval')
  assert.equal(d.turns[0].requests[0].onDeny,'interrupt')
  answerRequest(store,{id:d.requestId,decision:'deny'})
  const done=await wait(id,'idle')
  assert.equal(done.turns[0].issue,'declined')
  assert.equal(done.turns[0].status,'cancelled')
  assert.equal(calls().filter(c=>c.result?.decision==='cancel').length,1)
  sendMessage(store,{id,text:'继续分析'})
  const resumed=await wait(id,'idle')
  assert.equal(resumed.nativeId,d.nativeId)
  assert.equal(resumed.turns[1].status,'succeeded')
})

test('会话 v2 · 节点策略在审批期间收紧，禁止批准并安全停止',async t=>{
  const {store,begin,wait,f,calls}=await setup(t)
  const id=begin('ask')
  const d=await wait(id,'waiting_approval')
  f.rule.sessions=false
  f.write()
  answerRequest(store,{id:d.requestId,decision:'allow'})
  const end=await wait(id,'failed')
  const a=end.turns[0].requests[0]
  assert.ok(['withdrawn','rejected'].includes(a.deliveryStatus))
  assert.equal(calls().filter(c=>c.result?.decision==='accept').length,0)
  assert.equal(blockingJob(store,store.requireSpace('remote')),undefined)
})

test('会话 v2 · 本机关机期间远端请求过期，不会出现可操作的迟到批准',async t=>{
  const {store,begin,wait,remote,daemon,start,log}=await setup(t)
  const id=begin('shortOffline')
  const d=await wait(id,'waiting_input')
  await daemon.close()
  assert.equal(requestList(store)[0]?.valid,false)
  await until(()=>remote.one('SELECT finished FROM runs WHERE id=?',d.runId)?.finished,6000)
  start()
  const end=await wait(id,'idle')
  assert.equal(end.turns[0].requests[0].status,'expired')
  assert.throws(()=>answerRequest(store,{id:d.requestId,decision:'answer',answers:['中文']}))
  assert.equal(log.filter(m=>m.op==='control').length,0)
})

test('会话 v2 · 监督进程意外退出，即使 CLI 已结束也继续保留两端占用',async t=>{
  const {store,remote,begin,wait,root,calls,log}=await setup(t)
  const id=begin('ask')
  const d=await wait(id,'waiting_approval')
  const {pid,supervisor}=remote.one('SELECT pid,supervisor FROM runs WHERE id=?',d.runId)
  assert.ok(pid>1 && supervisor>1 && supervisor!==process.pid)
  assert.equal(+readFileSync(join(root,'test-parent'),'utf8'),supervisor)
  assert.equal(+readFileSync(join(root,'test-child'),'utf8'),pid)
  process.kill(supervisor,'SIGKILL')
  await until(()=>{try {process.kill(pid,0)} catch(e) {return e.code==='ESRCH'}},5000)
  remote.run('UPDATE runs SET heartbeat=0 WHERE id=?',d.runId)
  const held=await wait(id,'disconnected')
  assert.match(held.turns[0].error,/监督/)
  assert.equal(requestList(store)[0].valid,false)
  assert.throws(()=>answerRequest(store,{id:d.requestId,decision:'allow'}))
  assert.equal(remote.used(),1)
  assert.equal(blockingJob(store,store.requireSpace('remote')).id,d.jobId)
  assert.equal(calls().filter(x=>x.method==='turn/start').length,1)
  assert.equal(log.filter(m=>m.op==='control').length,0)
  assert.throws(()=>changeSession(store,{id,action:'resume'}))
  remote.verify(d.runId)
  verify(store,d.jobId,{stopped:true})
  const end=await wait(id,'failed')
  assert.equal(end.turns[0].requests[0].status,'revoked')
})

test('会话 v2 · 新版本缺失已见请求时回滚整页，核实原快照后才允许答复',async t=>{
  let damaged=false
  const {store,remote,begin,wait,calls}=await setup(t,{invoke:async(f,place,m,opts)=>{
    const result=await f.rpc(place,m,opts)
    if (m.op==='query' && damaged) {
      const snap=JSON.parse(remote.one('SELECT snapshot FROM runs WHERE id=?',m.runId).snapshot)
      snap.revision++
      snap.requests=[]
      result.frame.session={...result.frame.session,revision:snap.revision,seal:digest(snap),state:snap}
    }
    return result
  }})
  const id=begin('ask')
  const d=await wait(id,'waiting_approval')
  const before=store.one('SELECT session_revision,session_seal FROM runner_runs WHERE job=?',d.jobId)
  damaged=true
  const held=await wait(id,'disconnected')
  assert.equal(held.turns[0].requests[0].valid,false)
  assert.equal(blockingJob(store,store.requireSpace('remote')).id,d.jobId)
  assert.deepEqual(store.one('SELECT session_revision,session_seal FROM runner_runs WHERE job=?',d.jobId),before)
  assert.throws(()=>answerRequest(store,{id:d.requestId,decision:'allow'}))
  damaged=false
  const restored=await wait(id,'waiting_approval')
  assert.equal(restored.requestId,d.requestId)
  answerRequest(store,{id:d.requestId,decision:'deny'})
  const done=await wait(id,'idle')
  assert.equal(done.turns[0].requests[0].deliveryStatus,'resolved')
  assert.equal(calls().filter(c=>c.method==='turn/start').length,1)
  assert.equal(calls().filter(c=>c.result?.decision==='accept').length,0)
})

for (const support of ['enabled','disabled','old']) test('主动检查 · '+support+' 节点会话独立于 v1 单次策略，无原生启动或内容',async t=>{
  const {f,store,remote,calls}=await setup(t,{sessions:support!=='disabled'})
  const seen=[]
  const result=await probeSpace(store,'remote',async(place,msg,opts)=>{
    seen.push(msg)
    if (msg.op==='negotiate' && support==='old') throw new RunnerError('protocol')
    return f.rpc(place,msg,opts)
  })
  assert.equal(result.status,'ready')
  assert.equal(result.report.capabilities.approvals,false)
  assert.equal(result.interaction.available,support==='enabled')
  assert.equal(result.interaction.version,support==='enabled'?2:null)
  assert.equal(sessionOptions(store,'remote').find(a=>a.agent==='codex').available,support==='enabled')
  assert.deepEqual(seen.map(m=>m.op),['probe','negotiate'])
  assert.deepEqual(Object.keys(seen[1]).sort(),['adapter','op','target','versions'])
  assert.equal(remote.used(),0)
  assert.equal(remote.one('SELECT count(*) n FROM runs').n,0)
  assert.deepEqual(calls(),[])
})

test('会话 v2 · 首轮发送已固定探测结果，排队期间重新检查不能改投替换目录',async t=>{
  const {f,store,root,begin,detail,wait,log,remote,calls}=await setup(t)
  store.set('paused',true)
  assert.equal((await probeSpace(store,'remote',f.rpc)).interaction.available,true)
  const id=begin('不会提供给替换目录')
  const view=detail(id)
  const binding=JSON.parse(store.job(view.jobId).plan).targetBinding
  assert.match(binding,/^[a-f0-9]{64}$/)
  assert.equal(view.status,'queued')
  renameSync(root,root+'-old')
  mkdirSync(root)
  await probeSpace(store,'remote',f.rpc)
  assert.equal(detail(id).canSend,false)
  assert.throws(()=>sendMessage(store,{id,text:'同样不能发送'}),/目标/)
  store.set('paused',false)
  await wait(id,'failed')
  assert.ok(!log.some(m=>m.op==='start'))
  assert.equal(remote.used(),0)
  assert.equal(calls().length,0)
  const next=begin('新授权')
  const done=await wait(next,'idle')
  assert.equal(done.turns[0].messages.at(-1).body,'收到 新授权')
})

test('会话 v2 · 申请新文件后父目录被替换，监督进程主动撤回，不能批准旧路径',async t=>{
  const {root,store,begin,wait,calls}=await setup(t)
  const parent=join(root,'src')
  mkdirSync(parent)
  const id=begin('nested')
  const pending=await wait(id,'waiting_approval')
  assert.deepEqual(pending.turns[0].requests[0].options,['allow','deny'])
  renameSync(parent,parent+'-old')
  mkdirSync(parent)
  const done=await wait(id,'failed')
  assert.equal(done.turns[0].requests[0].status,'revoked')
  assert.throws(()=>answerRequest(store,{id:pending.requestId,decision:'allow'}))
  assert.equal(calls().filter(c=>c.result?.decision==='accept').length,0)
})

test('会话 v2 · 清理本机历史和节点快照后仍能确认末页，不会再交付消息',async t=>{
  let blocked=true
  const {store,remote,begin,wait,daemon,start,calls}=await setup(t,{invoke:async(f,place,m,opts)=>{
    if (m.op==='query') {
      // Keep all activities on one page, then lose the final acknowledgment.
      if (m.after && blocked) throw new RunnerError('connection')
      await until(()=>remote.one('SELECT finished FROM runs WHERE id=?',m.runId)?.finished,5000)
    }
    return f.rpc(place,m,opts)
  }})
  const id=begin('仅留在会话里的内容')
  const d=await wait(id,'idle')
  const {jobId,runId}=d.turns[0]
  const receipt=()=>store.one('SELECT * FROM runner_runs WHERE job=?',jobId)
  assert.ok(receipt().cursor>0 && receipt().acked===0)
  await daemon.close()
  changeSession(store,{id,action:'archive'})
  changeSession(store,{id,action:'clear'})
  assert.equal(store.one('SELECT count(*) n FROM session_messages').n,0)
  const retained=remote.one('SELECT * FROM runs WHERE id=?',runId)
  assert.equal(retained.native_id,d.nativeId)
  assert.ok(retained.answer && retained.snapshot)
  remote.prune(Date.now()+1)
  const pruned=remote.one('SELECT * FROM runs WHERE id=?',runId)
  assert.ok(pruned.expired && !pruned.snapshot && !pruned.answer && !pruned.inbox)
  assert.equal(pruned.native_id,d.nativeId)
  blocked=false
  start()
  await until(()=>receipt().acked===receipt().cursor,7500)
  assert.equal(store.job(jobId).status,'succeeded')
  assert.equal(store.one('SELECT count(*) n FROM session_turns').n,0)
  assert.equal(store.one('SELECT count(*) n FROM session_messages').n,0)
  assert.doesNotMatch(JSON.stringify(store.job(jobId)),/仅留在会话里的内容/)
  assert.equal(calls().filter(c=>c.method==='turn/start').length,1)
})
