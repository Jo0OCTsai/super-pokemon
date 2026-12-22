import test from 'node:test'
import assert from 'node:assert/strict'
import { asV4, fixture, until } from './fixture.mjs'
import { nodeFixture } from './runner-fixture.mjs'
import { Workers } from '../src/execution.mjs'
import { saveConfig } from '../src/settings.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cli } from '../src/common.mjs'
import { mkdirSync, readFileSync, copyFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { Store, acquire } from '../src/store.mjs'
import { RunnerStore } from '../src/runner-store.mjs'
import { digest, RunnerError, wire, limits } from '../src/runner-contract.mjs'
import { encode, frames, nextFrame } from '../src/runner-wire.mjs'
import { buildPrompt, contextFor } from '../src/memory.mjs'
import { runnerCheck, probeSpace, applyRunnerPage } from '../src/runner-sync.mjs'
import { destination } from '../src/targets.mjs'
import { launchSpec } from '../src/harness.mjs'
import { executionEvents } from '../src/activity.mjs'
import { approve, submit, beginDispatch, cancel, claim, dispatchRecord, recover, retry, settle, verify } from '../src/jobs.mjs'

const queue = (store,space='remote',prompt='检查远端项目')=>approve(store,submit(store,{space,prompt}).id)
const job = (store,id)=>perform(store,'job',{id})
async function setup(t,options={}) {
  const local = fixture(t)
  const node = await nodeFixture(t,options)
  const {store} = local
  saveConfig(store,{agents:node.agents})
  saveSpace(store,node.space)
  const workers = new Workers(store,undefined,node.rpc)
  t.after(()=>workers.close())
  const wait = (fn,timeout=8000)=>until(()=>{workers.tick();return fn()},timeout)
  return {...local,node,workers,wait}
}

test('批准到 Runner 交付全程只启动一次，结果、候选与人工验收独立',async t=>{
  const {store,node,wait} = await setup(t,{script:`
    console.log('交付成功')
    console.log('SUPER_POKEMON_NOTE {"kind":"knowledge","body":"保留回归用例"}')
  `})
  const {id} = queue(store)
  await wait(()=>store.job(id).status==='succeeded')
  const result = job(store,id)
  assert.equal(result.destination.transport,'runner')
  assert.equal(result.runner.instance,node.policy.instance)
  assert.equal(result.dispatch.basis,'runner_exit')
  assert.equal(result.result,'交付成功')
  assert.equal(result.feedback,null)
  assert.equal(node.launched().length,1)
  assert.equal(store.one('SELECT count(*) n FROM notes WHERE job=?',id).n,1)
  assert.equal(store.one("SELECT count(*) n FROM events WHERE job=? AND source='agent'",id).n,1)
})

const receipt = (store,id)=>store.one('SELECT * FROM runner_runs WHERE job=?',id)
const status = (store,id)=>store.job(id).status
const remotePage = async (node,row,after=row.cursor,op='query')=>node.rpc(node.space,{
  op,runId:row.run_id,fingerprint:row.fingerprint,ticket:row.ticket,after})
const register = async (workers,id)=>{
  workers.tick()
  await workers.active.get(id).task
}
const remoteDone = async (node,row)=>until(async()=>{
  const result=await remotePage(node,row)
  return result.frame.phase==='stopped' && result
})

test('v4 升级保留旧审批、执行时间线、待核实锁与线程互斥，不默认选择 Runner',t=>{
  const {store,home,local}=fixture(t)
  local()
  const first=queue(store,'api')
  const active=claim(store)
  beginDispatch(store,active,[])
  settle(store,first.id,'succeeded','原答案')
  const unknown=queue(store,'api')
  const lost=claim(store)
  beginDispatch(store,lost,[])
  recover(store)
  const pending=queue(store,'api')
  const before=executionEvents(store,{id:first.id})
  asV4(store)
  const release=acquire(store)
  try {assert.throws(()=>new Store(home),/旧版/)} finally {release()}
  const migrated=new Store(home)
  try {
    assert.equal(migrated.one('PRAGMA user_version').user_version,5)
    assert.deepEqual(migrated.many('PRAGMA foreign_key_check'),[])
    assert.equal(migrated.requireSpace('api').transport,'local')
    assert.equal(migrated.job(first.id).result,'原答案')
    assert.deepEqual(executionEvents(migrated,{id:first.id}),before)
    assert.equal(migrated.job(pending.id).plan,pending.plan)
    assert.equal(claim(migrated),undefined)
    assert.equal(migrated.job(unknown.id).status,'unverified')
    verify(migrated,unknown.id,{stopped:true})
    assert.equal(claim(migrated).id,pending.id)
  } finally {migrated.close()}
})

test('Runner 工作区固定节点与版本，直连与旧快照不沿用新连接，预览不请求网络',async t=>{
  const {store,node}=await setup(t)
  const {space}=node
  for (const patch of [{ssh:''},{runner:''},{runnerId:''},{runnerId:'bad'},{runner:'bad\nhost'},
    {transport:'ssh'},{container:'missing-pin'},{agentVersion:'latest'},{agentVersion:'1.0.0 --arg'}])
    assert.throws(()=>destination({...space,...patch}))
  assert.throws(()=>launchSpec(store.config,space,'mock','不能走直连'),/Runner/)
  const before=perform(store,'context',{space:space.id,prompt:'任务'})
  assert.equal(before.space.runnerId,node.policy.instance)
  assert.equal(runnerCheck(store,space.id),null)
  assert.throws(()=>saveSpace(store,{id:space.id,runnerId:randomUUID()},true),/目标变更/)
  assert.throws(()=>approve(store,submit(store,{space:space.id,prompt:'任务'}).id,{agent:'pi'}),/核对/)
  const checked = await probeSpace(store,space.id,node.rpc)
  assert.equal(checked.report.v,wire)
  assert.equal(checked.report.limit,2)
  assert.equal(checked.report.capabilities.approvals,false)
  assert.equal(snapshot(store).spaces[0].runnerCheck.report.uid,process.getuid())
  saveSpace(store,{id:space.id,agentVersion:'1.0.0'},true)
  assert.throws(()=>perform(store,'dispatch',{space:space.id,prompt:'任务',stamp:before.stamp}),/预览/)
  assert.equal(runnerCheck(store,space.id),null)
  assert.equal(node.launched().length,0)
})

test('授权后配置或执行参数变化在传递正文之前退回本机确认',async t=>{
  const {store,node,workers}=await setup(t)
  const task=queue(store)
  const changed = {mock:{...node.agents.mock,args:['changed']}}
  workers.remote.rpc=(space,msg,options)=>node.rpc(space,msg,{...options,permit(...args){
    saveConfig(store,{agents:changed})
    return options.permit(...args)
  }})
  await register(workers,task.id)
  assert.equal(status(store,task.id),'proposed')
  assert.equal(job(store,task.id).dispatch,null)
  assert.equal(receipt(store,task.id),undefined)
  assert.equal(node.launched().length,0)
  assert.doesNotMatch(JSON.stringify(snapshot(store)),/helper\.mjs/)
})

test('执行中的 Agent 不能通过控制机 CLI 读取其他任务、改变调度或向 Runner 发送取消',async t=>{
  const {store,home,node}=await setup(t)
  const {id}=queue(store)
  const env={...node.env,SUPER_POKEMON_WORKER:'1',SUPER_POKEMON_HOME:home}
  for (const args of [['job',String(id)],['events',String(id)],['pause'],['cancel',String(id)],
    ['runner','probe','remote'],['space','edit','remote','--mode','work']]) {
    const result=spawnSync(process.execPath,[cli,...args],{env,encoding:'utf8',timeout:3000})
    assert.equal(result.status,1,args.join(' '))
    assert.match(result.stderr,/无权/)
    assert.equal(result.stdout,'')
  }
  assert.equal(store.get('paused',false),false)
  assert.equal(status(store,id),'queued')
  assert.equal(store.requireSpace('remote').mode,'plan')
  assert.equal(node.launched().length,0)
})

test('回执丢失时先查原执行，独立任务可领取，恢复后只交付一次',async t=>{
  const {store,node,workers,local}=await setup(t,{script:`
    console.log("已核对")
    console.log('SUPER_POKEMON_NOTE {"kind":"memory","body":"只有确认退出后才可采用"}')
  `})
  saveConfig(store,{parallel:1})
  saveSpace(store,{id:node.space.id,resource:'shared'},true)
  local('blocked',{resource:'shared'})
  local('free')
  const a=queue(store), b=queue(store,'blocked'), c=queue(store,'free')
  const seen=[]
  workers.remote.rpc=async (space,msg,options)=>{
    seen.push(msg.op)
    const response=await node.rpc(space,msg,options)
    if (msg.op==='start') throw new RunnerError('timeout')
    return response
  }
  await register(workers,a.id)
  assert.equal(status(store,a.id),'unverified')
  assert.equal(receipt(store,a.id).link,'lost')
  assert.equal(dispatchRecord(store,a.id).released,null)
  assert.equal(claim(store).id,c.id)
  settle(store,c.id,'succeeded','独立结果')
  assert.equal(claim(store),undefined)
  assert.throws(()=>retry(store,a.id),/仍占用/)
  assert.throws(()=>saveSpace(store,{id:'blocked',resource:''},true),/核实/)
  const load=perform(store,'monitor')
  assert.equal(load.unverified[0].runner.phase,'pending')
  assert.ok(load.queued[0].reasons.some(r=>r.job===a.id))
  // A crash while disconnected must not issue a new start.
  recover(store)
  const first=receipt(store,a.id)
  await remoteDone(node,first)
  await workers.remote.poll(first,new AbortController().signal)
  assert.deepEqual(seen,['start','query'])
  assert.equal(status(store,a.id),'succeeded')
  assert.equal(job(store,a.id).runner.runId,first.run_id)
  const repeat=await remotePage(node,first)
  applyRunnerPage(store,a.id,repeat.hello,repeat.frame)
  assert.equal(node.launched().length,1)
  assert.equal(store.one('SELECT count(*) n FROM notes WHERE job=?',a.id).n,1)
  assert.equal(store.one("SELECT count(*) n FROM events WHERE job=? AND kind='success'",a.id).n,1)
  assert.equal(claim(store).id,b.id)
})

test('未收到许可与回执、查询缺失时不得推断未启动，取消意图、通用成功回调不能解锁',async t=>{
  const {store,node,workers}=await setup(t)
  const a=queue(store), b=queue(store)
  workers.remote.rpc=(space,msg,options)=>node.rpc(space,msg,{...options,permit(...args) {
    options.permit(...args)
    throw new RunnerError('connection')
  }})
  await register(workers,a.id)
  assert.equal(status(store,a.id),'unverified')
  const row=receipt(store,a.id)
  assert.ok(row.ticket)
  assert.ok(dispatchRecord(store,a.id).dispatched)
  workers.remote.rpc=node.rpc
  cancel(store,a.id)
  await workers.remote.poll(row,new AbortController().signal)
  assert.match(job(store,a.id).runner.reason,/未找到同一执行/)
  assert.equal(job(store,a.id).runner.cancelAck,null)
  settle(store,a.id,'succeeded','伪造完成',null,null,'target_exit')
  assert.equal(status(store,a.id),'unverified')
  assert.equal(claim(store),undefined)
  assert.equal(node.launched().length,0)
  verify(store,a.id,{stopped:true,reason:'测试已检查无任何进程'})
  assert.equal(status(store,a.id),'cancelled')
  assert.equal(claim(store).id,b.id)
})

test('未发出不能作为 Runner 成功依据，拼入其他事务的停止证明也不能结算解锁',async t=>{
  const {store,node,workers}=await setup(t)
  const first=queue(store)
  assert.equal(claim(store).id,first.id)
  settle(store,first.id,'succeeded','错误的本机回调','',null,'not_sent')
  assert.equal(status(store,first.id),'unverified')
  assert.equal(dispatchRecord(store,first.id).released,null)
  assert.equal(store.job(first.id).result,'')
  verify(store,first.id,{stopped:true})
  const {id}=queue(store)
  await register(workers,id)
  const {frame}=await remoteDone(node,receipt(store,id))
  store.run("UPDATE runner_runs SET phase='stopped',link='closed',proof=? WHERE job=?",JSON.stringify(frame.proof),id)
  assert.equal(job(store,id).runner.proof,null)
  assert.equal(job(store,id).runner.link,'unknown')
  settle(store,id,'succeeded','伪造的结果','',null,'runner_exit')
  assert.equal(status(store,id),'unverified')
  assert.equal(dispatchRecord(store,id).released,null)
  assert.equal(store.job(id).result,'')
  queue(store)
  assert.equal(claim(store),undefined)
})

test('取消回执先于进程组退出，离线取消重连后确认，重复取消不制造新执行',async t=>{
  const {store,workers,node,wait}=await setup(t,{script:`
    process.on('SIGTERM',()=>setTimeout(()=>process.exit(0),600))
    console.log('假答案不能解除占用')
    await new Promise(resolve=>setTimeout(resolve,12000))
  `})
  const a=queue(store)
  await register(workers,a.id)
  await until(()=>node.launched().length)
  const row=receipt(store,a.id)
  workers.remote.rpc=async()=>{throw new RunnerError('connection')}
  await workers.remote.poll(row,new AbortController().signal)
  assert.equal(status(store,a.id),'unverified')
  cancel(store,a.id)
  const first=dispatchRecord(store,a.id).cancelRequested
  cancel(store,a.id)
  assert.equal(first,dispatchRecord(store,a.id).cancelRequested)
  assert.equal(receipt(store,a.id).cancel_ack,null)
  workers.remote.rpc=node.rpc
  await workers.remote.poll(receipt(store,a.id),new AbortController().signal)
  assert.ok(receipt(store,a.id).cancel_ack)
  assert.equal(dispatchRecord(store,a.id).released,null)
  assert.equal(store.job(a.id).result,'')
  await wait(()=>status(store,a.id)==='cancelled')
  assert.equal(dispatchRecord(store,a.id).basis,'runner_exit')
  assert.equal(job(store,a.id).runner.proof.outcome,'cancelled')
  assert.equal(node.launched().length,1)
})

test('连接失效、损坏或过期终态、执行键错配与人工核实后的迟到回执不交付',async t=>{
  const {store,workers,node}=await setup(t)
  const {id}=queue(store)
  await register(workers,id)
  const row=receipt(store,id)
  const {hello,frame}=await remoteDone(node,row)
  const apply=(h,p)=>applyRunnerPage(store,id,h,p)
  assert.throws(()=>apply({...hello,instance:randomUUID()},frame),{code:'identity'})
  for (const change of [{runId:randomUUID()},{ticket:randomUUID()},{fingerprint:'f'.repeat(64)},{proof:null},
    {proof:{...frame.proof,groupStopped:false}},{phase:'running'},{proof:{...frame.proof,exitCode:1}},
    {proof:{...frame.proof,agent_completed:true}},{answer:'x'.repeat(48001)}])
    assert.throws(()=>apply(hello,{...frame,...change}))
  assert.equal(status(store,id),'running')
  assert.equal(dispatchRecord(store,id).released,null)
  settle(store,id,'succeeded','伪造成功',null,null,'target_exit')
  assert.equal(status(store,id),'unverified')
  verify(store,id,{stopped:true})
  apply(hello,frame)
  assert.equal(dispatchRecord(store,id).basis,'verified')
  assert.equal(store.job(id).result,'')
  assert.equal(status(store,id),'interrupted')
})

const sample = readFileSync(new URL('./fixtures/codex.jsonl',import.meta.url),'utf8')
const structured = {structured:true,script:'process.stdout.write('+JSON.stringify(sample)+')'}

test('已观察到运行或活动后，未启动证明不能解除占用，监督心跳中断也不能撤销运行记录',async t=>{
  const {store,node,workers}=await setup(t,structured)
  const {id}=queue(store)
  await register(workers,id)
  const {hello,frame}=await remoteDone(node,receipt(store,id))
  const apply=page=>applyRunnerPage(store,id,hello,page)
  const contradiction={...frame,answer:null,proof:{...frame.proof,kind:'not_started',exitCode:null,outcome:'failed',issue:'changed'}}
  assert.throws(()=>apply(contradiction),{code:'inconsistent'})
  assert.throws(()=>apply({...frame,first:frame.high+1,events:[]}),{code:'inconsistent'})
  assert.throws(()=>apply({...frame,first:2,events:frame.events.slice(1)}),{code:'inconsistent'})
  assert.equal(receipt(store,id).cursor,0)
  assert.equal(receipt(store,id).gaps,0)
  const running={...frame,phase:'running',high:0,events:[],proof:null,answer:null}
  apply(running)
  apply({...running,phase:'stale'})
  assert.equal(job(store,id).runner.phase,'stale')
  assert.throws(()=>apply({...running,phase:'registered'}),{code:'inconsistent'})
  assert.throws(()=>apply({...contradiction,high:0,events:[]}),{code:'inconsistent'})
  // A partially restored phase must not erase the launch observation.
  store.run("UPDATE runner_runs SET phase='registered' WHERE job=?",id)
  assert.throws(()=>apply({...contradiction,high:0,events:[]}),{code:'inconsistent'})
  store.run("UPDATE runner_runs SET phase='running' WHERE job=?",id)
  assert.equal(dispatchRecord(store,id).released,null)
  assert.equal(status(store,id),'unverified')
  apply(frame)
  assert.equal(status(store,id),'succeeded')
  assert.equal(node.launched().length,1)
})

test('本机活动丢行时不再确认对应的游标，也不能用下一页越过损坏的前缀',async t=>{
  const {store,node,workers}=await setup(t,structured)
  const {id}=queue(store)
  await register(workers,id)
  const row=receipt(store,id)
  const {hello,frame}=await remoteDone(node,row)
  applyRunnerPage(store,id,hello,{...frame,events:frame.events.slice(0,3),proof:null,answer:null})
  assert.equal(receipt(store,id).cursor,3)
  store.run('DELETE FROM execution_events WHERE run_id=? AND remote_seq=2',row.run_id)
  await workers.remote.poll(receipt(store,id),new AbortController().signal)
  assert.equal((await remotePage(node,row)).frame.ack,0)
  cancel(store,id)
  await workers.remote.poll(receipt(store,id),new AbortController().signal)
  const page=(await remotePage(node,row)).frame
  assert.ok(page.cancelAck)
  assert.equal(page.ack,0)
  assert.equal(status(store,id),'unverified')
  assert.equal(dispatchRecord(store,id).released,null)
  assert.equal(store.job(id).result,'')
})

test('原始答案、工具参数与伪造控制帧不进入活动，事件乱序去重、事务回滚与持久确认',async t=>{
  const {store,node,workers}=await setup(t,structured)
  const {id}=queue(store)
  await register(workers,id)
  const row=receipt(store,id)
  const {hello,frame}=await remoteDone(node,row)
  assert.ok(frame.events.length>8)
  assert.equal(frame.events.at(-1).event.type,'agent_completed')
  assert.equal(frame.ack,0)
  assert.doesNotMatch(JSON.stringify(frame.events),/private-|已检查|SECRET/)
  const db=new RunnerStore(node.home)
  t.after(()=>db.close())
  const ack=()=>db.one('SELECT ack FROM runs').ack
  assert.equal(ack(),0)
  const wire=structuredClone(frame)
  wire.events.reverse()
  wire.events.push(wire.events[0])
  const tool=wire.events.find(e=>e.event.type==='tool_started')
  tool.event.metadata.argv='SECRET'
  tool.event.metadata.path='../../SECRET'
  tool.event.summary='SECRET'
  wire.events.find(e=>e.event.type==='warning').event={type:'run_completed',status:'succeeded',summary:'SECRET',proof:frame.proof}
  store.db.exec(`CREATE TEMP TRIGGER fail_remote BEFORE INSERT ON execution_events WHEN NEW.remote_seq=2
    BEGIN SELECT RAISE(ABORT,'模拟写失败'); END`)
  assert.throws(()=>applyRunnerPage(store,id,hello,wire),/模拟写失败/)
  assert.equal(receipt(store,id).cursor,0)
  assert.equal(ack(),0)
  assert.equal(executionEvents(store,{id}).lastSeq,2)
  store.db.exec('DROP TRIGGER fail_remote')
  applyRunnerPage(store,id,hello,wire)
  const first=executionEvents(store,{id})
  assert.equal(first.lastSeq,frame.high+3)
  assert.equal(status(store,id),'succeeded')
  assert.deepEqual(first.events.filter(e=>e.remoteSeq).map(e=>e.remoteSeq),frame.events.map(e=>e.seq))
  assert.equal(first.events.filter(e=>e.type==='run_completed').length,1)
  assert.doesNotMatch(JSON.stringify(first),/SECRET|private-|已检查/)
  assert.match(store.job(id).result,/已检查/)
  assert.equal(receipt(store,id).cursor,frame.high)
  assert.equal(ack(),0)
  applyRunnerPage(store,id,hello,wire)
  await workers.remote.poll(receipt(store,id),new AbortController().signal)
  assert.equal(ack(),frame.high)
  assert.equal(receipt(store,id).acked,frame.high)
  assert.deepEqual(executionEvents(store,{id}).events,first.events)
  assert.equal(node.launched().length,1)
})

test('中间缺帧仅确认连续前缀，工具与 Agent 终帧不能越过缺口；补发后只导入缺失项',async t=>{
  const {store,node,workers}=await setup(t,structured)
  const {id}=queue(store)
  await register(workers,id)
  let row=receipt(store,id)
  const {hello,frame}=await remoteDone(node,row)
  const broken={...frame,events:frame.events.filter(e=>e.seq!==4)}
  applyRunnerPage(store,id,hello,broken)
  row=receipt(store,id)
  assert.equal(row.cursor,3)
  assert.equal(status(store,id),'unverified')
  assert.match(row.reason,/不连续/)
  assert.equal(store.job(id).result,'')
  assert.equal(dispatchRecord(store,id).released,null)
  const response=await remotePage(node,row)
  assert.equal(response.frame.events[0].seq,4)
  assert.equal(response.frame.ack,3)
  applyRunnerPage(store,id,response.hello,response.frame)
  assert.equal(status(store,id),'succeeded')
  assert.equal(receipt(store,id).cursor,frame.high)
  assert.equal(executionEvents(store,{id}).events.filter(e=>e.remoteSeq).length,frame.high)
})

test('事件保留窗口过期只提示真实缺口，跨页重连不重复、游标后退不得结算',async t=>{
  const {store,node,workers}=await setup(t,{...structured,script:`
    for (let n=0;n<1400;n++) console.log(JSON.stringify({type:'item.completed',
      item:{type:'agent_message',phase:'commentary',id:'m'+n,text:'private-' + n}}))
    ${structured.script}
  `})
  const {id}=queue(store)
  await register(workers,id)
  const original=receipt(store,id)
  const {hello,frame}=await remoteDone(node,original)
  assert.ok(frame.high>limits.retained && frame.first>1)
  assert.equal(frame.events.length,limits.page)
  assert.equal(frame.proof,null)
  assert.equal(frame.answer,null)
  applyRunnerPage(store,id,hello,frame)
  const first=receipt(store,id)
  assert.equal(first.gaps,frame.first-1)
  assert.equal(first.cursor,frame.events.at(-1).seq)
  assert.match(executionEvents(store,{id,after:2}).events[0].summary,/保留窗口/)
  assert.throws(()=>applyRunnerPage(store,id,hello,{...frame,after:first.cursor,high:first.cursor,ack:first.cursor}),
    {code:'inconsistent'})
  assert.equal(status(store,id),'running')
  // A new controller must resume at the committed cursor, including after
  // the remote retention prefix advanced past the first unobserved event.
  recover(store)
  const other=new Store(store.home)
  const resumed=new Workers(other,undefined,node.rpc)
  try {
    for(let count=0;count<24 && status(other,id)!=='succeeded';count++) {
      const before=receipt(other,id)
      const result=await resumed.remote.poll(before,new AbortController().signal)
      assert.notEqual(result,'retry')
      assert.ok(receipt(other,id).cursor>before.cursor)
    }
    assert.equal(status(other,id),'succeeded')
    assert.equal(receipt(other,id).cursor,frame.high)
    await resumed.remote.poll(receipt(other,id),new AbortController().signal)
    assert.equal(receipt(other,id).acked,frame.high)
    assert.equal(job(other,id).runner.gaps,frame.first-1)
    const page=executionEvents(other,{id,limit:100})
    assert.equal(page.truncated,true)
    assert.equal(page.events.at(-1).type,'run_completed')
    assert.doesNotMatch(JSON.stringify(page),/private-/)
    assert.equal(node.launched().length,1)
  } finally {await resumed.close();other.close()}
})

test('Runner 节点限额和共享路径等待原因与领取一致，不阻塞独立工作',async t=>{
  const {store,node,local,workers}=await setup(t,{limit:1,script:"await new Promise(r=>setTimeout(r,1500)); console.log('ok')"})
  const second=join(node.base,'second')
  mkdirSync(second)
  saveSpace(store,{...node.space,id:'second',root:second,ssh:'alias.invalid'})
  saveSpace(store,{...node.space,id:'nested',root:join(node.space.root,'nested'),ssh:'alias.invalid'})
  saveSpace(store,{id:'direct',ssh:'alias.invalid',root:join(node.space.root,'other')})
  local('independent')
  const a=queue(store),b=queue(store,'second'),c=queue(store,'nested'),d=queue(store,'direct'),e=queue(store,'independent')
  const active=claim(store)
  assert.equal(active.id,a.id)
  assert.equal(claim(store).id,e.id)
  const reasons=id=>perform(store,'monitor').queued.find(row=>row.id===id).reasons
  assert.ok(reasons(b.id).some(r=>r.code==='runner_capacity'))
  assert.ok(reasons(c.id).some(r=>r.code==='directory'))
  assert.ok(reasons(d.id).some(r=>r.code==='directory'))
  settle(store,e.id,'succeeded','done')
  assert.equal(claim(store),undefined)
  await workers.work(active,new AbortController().signal)
  const done=await remoteDone(node,receipt(store,a.id))
  applyRunnerPage(store,a.id,done.hello,done.frame)
  assert.equal(claim(store).id,b.id)
})

test('其他控制机占满节点时保持排队，明确拒绝前未发送正文、未改授权、可取消',async t=>{
  const {store,node,workers}=await setup(t,{limit:1,script:"await new Promise(r=>setTimeout(r,1100));console.log('ok')"})
  const {frame}=await node.rpc(node.space,node.start(),{permit:()=> 'hello'})
  const a=queue(store)
  await register(workers,a.id)
  assert.equal(status(store,a.id),'queued')
  assert.equal(store.job(a.id).plan,a.plan)
  assert.equal(receipt(store,a.id),undefined)
  assert.equal(job(store,a.id).dispatch,null)
  assert.equal(claim(store),undefined)
  assert.ok(perform(store,'monitor').queued[0].reasons.some(r=>r.code==='runner_capacity'))
  cancel(store,a.id)
  assert.equal(job(store,a.id).attempts[0].status,'cancelled')
  assert.equal(job(store,a.id).dispatch.basis,'not_sent')
  await remoteDone(node,{run_id:frame.runId,fingerprint:frame.fingerprint,ticket:frame.ticket,cursor:0})
  assert.equal(node.launched().length,1)
})

test('节点已结算但本机持久快照不一致，仅保护原占用，不查询其他节点',async t=>{
  const {store,node,workers}=await setup(t)
  const {id}=queue(store)
  await register(workers,id)
  const row=receipt(store,id)
  await remoteDone(node,row)
  store.run("UPDATE runner_runs SET ssh='other.invalid' WHERE job=?",id)
  let reads=0
  workers.remote.rpc=()=>{reads++;throw new Error()}
  await workers.remote.poll(receipt(store,id),new AbortController().signal)
  assert.equal(reads,0)
  assert.equal(status(store,id),'unverified')
  assert.match(job(store,id).runner.reason,/不一致/)
  assert.equal(store.job(id).result,'')
  assert.equal(node.launched().length,1)
})

function queuedCopy(store,root) {
  const snapshot=join(root,'restored')
  mkdirSync(snapshot,{mode:0o700})
  copyFileSync(join(store.home,'config.json'),join(snapshot,'config.json'))
  store.db.prepare('VACUUM INTO ?').run(join(snapshot,'state.sqlite'))
  return snapshot
}

test('还原已批准的旧队列快照获取原回执，既不重送输入也不另建执行',async t=>{
  const {store,root,node,workers}=await setup(t,structured)
  const {id}=queue(store)
  const snapshot=queuedCopy(store,root)
  await register(workers,id)
  const row=receipt(store,id)
  const {hello,frame}=await remoteDone(node,row)
  applyRunnerPage(store,id,hello,frame)
  await workers.remote.poll(receipt(store,id),new AbortController().signal)
  assert.equal(status(store,id),'succeeded')
  const other=new Store(snapshot)
  const seen=[]
  const resumed=new Workers(other,undefined,async (place,msg,opts)=>{
    const result=await node.rpc(place,msg,opts)
    seen.push(result.frame.type)
    return result
  })
  try {
    assert.equal(status(other,id),'queued')
    await register(resumed,id)
    const restored=receipt(other,id)
    assert.equal(restored.run_id,row.run_id)
    assert.equal(restored.ticket,row.ticket)
    assert.equal(restored.fingerprint,row.fingerprint)
    assert.equal(restored.cursor,0)
    await resumed.remote.poll(restored,new AbortController().signal)
    assert.deepEqual(seen,['existing','page'])
    const events=executionEvents(other,{id}).events
    assert.equal(events.filter(e=>e.type==='runner_found').length,1)
    assert.equal(events.filter(e=>e.type==='input_permitted').length,0)
    assert.equal(other.job(id).result,store.job(id).result)
    assert.equal(receipt(other,id).cursor,frame.high)
    assert.equal(receipt(other,id).acked,frame.high)
    assert.equal(node.launched().length,1)
  } finally {await resumed.close();other.close()}
})

test('还原队列发出请求摘要后连接中断，原执行键和占用必须保留，恢复后只查询',async t=>{
  const {store,node,workers,root}=await setup(t)
  const {id}=queue(store)
  const snapshot=queuedCopy(store,root)
  await register(workers,id)
  const original=receipt(store,id)
  const {hello}=await remoteDone(node,original)
  // Drop the bridge immediately after the request, before the controller
  // can learn whether the response was ready or existing.
  const bridge=(reply,code=0)=>(_bin,_args,options)=>spawn(process.execPath,['-e',
    'process.stdout.write('+JSON.stringify(encode(hello,limits.response))+');'+
    'process.stdin.once("data",()=>process.stdout.end('+JSON.stringify(reply)+',()=>process.exit('+code+')))'],options)
  const refusal=encode({type:'error',code:'policy'},limits.response)
  const other=new Store(snapshot)
  const ops=[]
  const resumed=new Workers(other,undefined,(place,message,options)=>{
    ops.push(message.op)
    return node.rpc(place,message,ops.length===1?{...options,spawnChild:bridge('')}:options)
  })
  try {
    await register(resumed,id)
    assert.equal(status(other,id),'unverified')
    assert.equal(dispatchRecord(other,id).released,null)
    assert.equal(job(other,id).runner.runId,original.run_id)
    const {request}=JSON.parse(other.one('SELECT lookup FROM runner_keys WHERE job=?',id).lookup)
    const denied=(reply,code)=>node.rpc(node.space,{op:'start',...request},{spawnChild:bridge(reply,code)})
    await assert.rejects(denied(refusal),{code:'policy'})
    await assert.rejects(denied(refusal,1),{code:'lookup'})
    await assert.rejects(denied(encode({type:'error',code:['capacity']},limits.response)),{code:'lookup'})
    for (const tail of ['{}\n','{']) await assert.rejects(denied(refusal+tail),{code:'lookup'})
    queue(other)
    assert.equal(claim(other),undefined)
    await until(()=>{resumed.tick(true);return status(other,id)==='succeeded'})
    assert.deepEqual(ops,['start','lookup','query'])
    assert.equal(receipt(other,id).ticket,original.ticket)
    assert.equal(node.launched().length,1)
  } finally {await resumed.close();other.close()}
})

test('还原队列与同一执行的登记竞争时，保留共享占用并只查原票据',async t=>{
  const {store,node,local,root}=await setup(t)
  saveSpace(store,{id:'remote',resource:'repo'},true)
  local('mirror',{resource:'repo'})
  const {id}=queue(store)
  const mirror=queue(store,'mirror')
  const backup=queuedCopy(store,root)
  const original=claim(store)
  const space=store.requireSpace('remote')
  const input=buildPrompt(original,space,contextFor(store,space,original.prompt).payload)
  const {request}=JSON.parse(store.one('SELECT lookup FROM runner_keys WHERE job=?',id).lookup)
  const socket=createConnection(join(node.home,'runner.sock'))
  const reader=frames(socket,limits.response,3)
  const other=new Store(backup)
  const ops=[]
  const resumed=new Workers(other,undefined,(place,message,options)=>{
    ops.push(message.op)
    return node.rpc(place,message,options)
  })
  try {
    await nextFrame(reader)
    socket.write(encode({op:'start',...request},limits.request))
    const ready=await nextFrame(reader)
    assert.equal(ready.type,'ready')
    await register(resumed,id)
    assert.equal(status(other,id),'unverified')
    assert.equal(claim(other),undefined)
    assert.equal(dispatchRecord(other,id).released,null)
    socket.end(encode({op:'permit',ticket:ready.ticket,input},limits.request))
    assert.equal((await nextFrame(reader)).type,'registered')
    await until(()=>{resumed.tick(true);return status(other,id)==='succeeded'})
    assert.deepEqual(ops.slice(0,3),['start','lookup','query'])
    assert.equal(ops.filter(op=>op==='start').length,1)
    assert.equal(receipt(other,id).ticket,ready.ticket)
    assert.equal(node.launched().length,1)
    assert.equal(claim(other).id,mirror.id)
  } finally {socket.destroy();await resumed.close();other.close()}
})

test('早期快照的回执可继续同步，首次有效观测后绑定任务编号和执行阶段',async t=>{
  const {store,node,workers}=await setup(t)
  const {id}=queue(store)
  await register(workers,id)
  const j=store.job(id)
  const old=r=>digest([j.plan,j.prompt,j.space,j.agent,r.run_id,r.ticket,r.fingerprint,
    r.report,r.cursor,r.acked,r.high,r.gaps,r.cancel_ack,r.proof])
  const row=receipt(store,id)
  store.run('UPDATE runner_runs SET approval=? WHERE job=?',old(row),id)
  const {hello,frame}=await remoteDone(node,row)
  applyRunnerPage(store,id,hello,frame)
  const saved=receipt(store,id)
  assert.notEqual(saved.approval,old(saved))
  assert.equal(job(store,id).runner.proof.outcome,'succeeded')
  assert.equal(node.launched().length,1)
})

test('本机游标与上次事务不符时不发送错误确认，保留待核实占用',async t=>{
  const {store,node,workers}=await setup(t,structured)
  const {id}=queue(store)
  await register(workers,id)
  const row=receipt(store,id)
  await remoteDone(node,row)
  store.run('UPDATE runner_runs SET cursor=1,high=1 WHERE job=?',id)
  let attempts=0
  workers.remote.rpc=async()=>{attempts++;throw new Error()}
  await workers.remote.poll(receipt(store,id),new AbortController().signal)
  assert.equal(attempts,0)
  assert.equal(status(store,id),'unverified')
  assert.equal(dispatchRecord(store,id).released,null)
  const actual=await remotePage(node,row)
  assert.equal(actual.frame.ack,0)
  assert.equal(node.launched().length,1)
})

test('Runner 请求超过上限时在本机退回确认，未发送且不占用名额',async t=>{
  const {store,node,workers}=await setup(t)
  const {id}=queue(store)
  const active=claim(store)
  let calls=0
  workers.remote.rpc=async()=>{calls++;throw new Error()}
  await workers.remote.start(active,store.requireSpace('remote'),active.plan,[],'汉'.repeat(45000),new AbortController().signal)
  assert.equal(calls,0)
  assert.equal(status(store,id),'proposed')
  assert.match(store.job(id).reason,/长度上限/)
  assert.equal(dispatchRecord(store,id),null)
  assert.equal(node.launched().length,0)
})

test('节点满载后 CLI 跟随仍等待同一执行，恢复名额后不重复记录尝试',{timeout:20000},async t=>{
  const {store,node,workers,wait,home}=await setup(t,{limit:1,script:
    "if (prompt==='occupy') await new Promise(r=>setTimeout(r,9500)); console.log('delivered')"})
  const {frame:other}=await node.rpc(node.space,node.start('occupy'),{permit:()=> 'occupy'})
  await until(()=>node.launched().length===1)
  const {id}=queue(store)
  await register(workers,id)
  assert.equal(status(store,id),'queued')
  const {runId}=executionEvents(store,{id})
  const follow=spawn(process.execPath,[cli,'events',String(id),'--follow','--run-id',runId],{
    env:{...node.env,SUPER_POKEMON_HOME:home},stdio:['ignore','pipe','pipe']})
  const end=once(follow,'close')
  t.after(()=>follow.kill())
  let output='',err=''
  follow.stdout.on('data',chunk=>{output+=chunk})
  follow.stderr.on('data',chunk=>{err+=chunk})
  await until(()=>output.includes('runner_waiting'))
  const peer={run_id:other.runId,fingerprint:other.fingerprint,ticket:other.ticket,cursor:0}
  await remotePage(node,peer,0,'cancel')
  await remoteDone(node,peer)
  store.run('UPDATE runner_checks SET retry=0')
  await wait(()=>status(store,id)==='succeeded')
  assert.equal((await end)[0],0,err)
  const events=output.trim().split('\n').map(JSON.parse)
  assert.equal(events.at(-1).type,'run_completed')
  assert.ok(events.every(e=>e.runId===runId))
  assert.equal(job(store,id).attempts.length,1)
  assert.equal(node.launched().length,2)
})

test('已确认的能力和时间在探测失败时不被伪装成新的成功检查',async t=>{
  const {store,node}=await setup(t)
  const prior=await probeSpace(store,node.space.id,node.rpc)
  const failed=await probeSpace(store,node.space.id,async()=>{throw new RunnerError('identity')})
  assert.equal(failed.status,'identity')
  assert.equal(failed.confirmed,prior.checked)
  assert.ok(failed.checked>=prior.checked)
  assert.deepEqual(failed.report,prior.report)
  assert.equal(node.launched().length,0)
})

test('另一实例或另一权限的检查记录不能用于审批、显示能力或增加并发',async t=>{
  const {store,node}=await setup(t)
  saveSpace(store,{...node.space,id:'other',root:join(node.base,'other')})
  const first=queue(store),second=queue(store,'other')
  await probeSpace(store,'remote',node.rpc)
  const {report}=store.one("SELECT report FROM runner_checks WHERE space='remote'")
  assert.equal(claim(store).id,first.id)
  for (const mismatch of [{instance:randomUUID()},{node:'another'},{mode:'work'},{version:'8.8.8'}]) {
    const bad={...JSON.parse(report),...mismatch}
    store.run("UPDATE runner_checks SET report=? WHERE space='remote'",JSON.stringify(bad))
    const state=runnerCheck(store,'remote')
    assert.equal(state.status,'inconsistent')
    assert.equal(state.report,null)
    assert.equal(state.confirmed,null)
    assert.throws(()=>perform(store,'context',{space:'remote',prompt:'预览'}),/不一致/)
    assert.equal(claim(store),undefined)
    assert.equal(status(store,second.id),'queued')
  }
  await probeSpace(store,'remote',node.rpc)
  assert.equal(claim(store).id,second.id)
  assert.equal(node.launched().length,0)
})

function cancelOnRequest(node,workers,id) {
  return (...args)=>{
    const child=node.spawnChild(...args)
    const send=child.stdin.write.bind(child.stdin)
    child.stdin.write=(...parts)=>{
      const result=send(...parts)
      cancel(workers.store,id)
      workers.tick(true)
      return result
    }
    return child
  }
}

test('已请求检查但尚未就绪时取消，收到新票据也不得传递输入',async t=>{
  const {store,node,workers}=await setup(t)
  const {id}=queue(store)
  workers.remote.rpc=(place,msg,opts)=>node.rpc(place,msg,{...opts,spawnChild:cancelOnRequest(node,workers,id)})
  await register(workers,id)
  assert.equal(status(store,id),'cancelled')
  assert.equal(dispatchRecord(store,id).basis,'not_sent')
  assert.equal(receipt(store,id),undefined)
  assert.equal(node.launched().length,0)
})

test('未放行就取消时没有伪造失联或取消回执，执行仍能明确标注未发出',async t=>{
  const {store,node,workers}=await setup(t)
  const {id}=queue(store)
  workers.remote.rpc=async (place,msg,{signal})=>{
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    throw new RunnerError('connection')
  }
  workers.tick()
  const task=workers.active.get(id).task
  cancel(store,id)
  workers.tick()
  await task
  assert.equal(status(store,id),'cancelled')
  assert.equal(receipt(store,id),undefined)
  assert.equal(dispatchRecord(store,id).basis,'not_sent')
  assert.equal(runnerCheck(store,'remote'),null)
  assert.equal(node.launched().length,0)
})

test('输入已放行但登记回执被阻塞，取消仍立即按持久票据发出，迟到回执不能覆盖终态',async t=>{
  const {store,node,workers,wait}=await setup(t,{script:"setTimeout(()=>console.log('late'),9000)"})
  const {id}=queue(store)
  const {promise,resolve}=Promise.withResolvers()
  const ops=[]
  workers.remote.rpc=async (place,msg,opts)=>{
    ops.push(msg.op)
    const response=await node.rpc(place,msg,opts)
    if (msg.op==='start') await promise
    return response
  }
  workers.tick()
  const task=workers.active.get(id).task
  try {
    await until(()=>node.launched().length)
    cancel(store,id)
    workers.tick(true)
    assert.deepEqual(ops,['start','cancel'])
    await wait(()=>status(store,id)==='cancelled')
  } finally {resolve();await task}
  assert.equal(dispatchRecord(store,id).basis,'runner_exit')
  assert.equal(receipt(store,id).phase,'stopped')
  assert.equal(receipt(store,id).link,'closed')
  assert.ok(receipt(store,id).cancel_ack)
  assert.equal(node.launched().length,1)
})

test('末页提交后确认丢失只补确认，过期后保留本机已验证的交付',async t=>{
  const {store,node,workers}=await setup(t,structured)
  const {id}=queue(store)
  await register(workers,id)
  const {hello,frame}=await remoteDone(node,receipt(store,id))
  applyRunnerPage(store,id,hello,frame)
  const result=store.job(id).result
  workers.remote.rpc=async()=>{throw new RunnerError('connection')}
  await workers.remote.poll(receipt(store,id),new AbortController().signal)
  assert.equal(status(store,id),'succeeded')
  assert.match(receipt(store,id).reason,/最后一页尚未确认/)
  const db=new RunnerStore(node.home)
  try { db.prune(Date.now()+1000) } finally { db.close() }
  workers.remote.rpc=node.rpc
  await workers.remote.poll(receipt(store,id),new AbortController().signal)
  const last=receipt(store,id)
  assert.equal(last.reason,'')
  assert.equal(last.acked,frame.high)
  assert.equal(store.job(id).result,result)
  assert.equal(JSON.parse(last.proof).outcome,'succeeded')
  assert.equal(store.one("SELECT count(*) n FROM events WHERE job=? AND kind='success'",id).n,1)
  assert.equal(node.launched().length,1)
})

test('Runner 失联时桌宠仅收到聚合提示，损坏的缓存不阻塞独立任务或暴露原始字段',async t=>{
  const {store,node,workers,local}=await setup(t)
  store.set('smartBubbles',{enabled:true,tone:'warm',agent:'codex'})
  local('other')
  const {id}=queue(store)
  await register(workers,id)
  const row=receipt(store,id)
  await remoteDone(node,row)
  const second=queue(store,'other')
  store.run("UPDATE runner_checks SET report=? WHERE space='remote'",'{"private_token":"never-share"')
  const report={...JSON.parse(row.report),args:['never-share'],ticket:row.ticket}
  store.run('UPDATE runner_runs SET report=?,phase=?,node=? WHERE job=?',JSON.stringify(report),'never-share',row.ticket,id)
  let queries=0
  workers.remote.rpc=async()=>{queries++;throw new Error()}
  await workers.remote.poll(receipt(store,id),new AbortController().signal)
  assert.equal(queries,0)
  assert.equal(status(store,id),'unverified')
  const state=snapshot(store)
  assert.ok(state.bubble)
  const selected=state.spaces.find(s=>s.id==='remote')
  assert.equal(selected.runnerCheck.status,'inconsistent')
  assert.match(state.monitor.unverified[0].runner.reason,/持久记录不一致/)
  assert.ok(!JSON.stringify(state).includes(row.ticket))
  assert.doesNotMatch(JSON.stringify(state),/never-share|private_token|helper\.mjs/)
  const pet=JSON.stringify([state.bubble,state.counts])
  for (const secret of [row.run_id,row.instance,row.fingerprint,row.ticket,row.ssh,node.space.root,'检查远端项目','持久记录'])
    assert.ok(!pet.includes(secret))
  assert.equal(claim(store).id,second.id)
  assert.equal(dispatchRecord(store,id).released,null)
  assert.equal(node.launched().length,1)
})

test('预览和审批固定上次核对的物理身份，目录换名替换后不能发送正文',async t=>{
  const {store,node,workers,wait}=await setup(t)
  const {space}=node
  await probeSpace(store,space.id,node.rpc)
  saveSpace(store,{id:space.id,label:'更新显示名称',summary:'只修改说明'},true)
  assert.equal(runnerCheck(store,space.id).status,'ready')
  const {id}=queue(store)
  assert.ok(JSON.parse(store.job(id).plan).targetBinding)
  const input={space:space.id,prompt:'确认后变更',agent:'mock'}
  const preview=perform(store,'context',input)
  renameSync(space.root,space.root+'-old')
  mkdirSync(space.root)
  await register(workers,id)
  assert.equal(status(store,id),'proposed')
  assert.match(store.job(id).reason,/上次核对不符/)
  assert.equal(receipt(store,id),undefined)
  assert.equal(node.launched().length,0)
  const checked=await probeSpace(store,space.id,node.rpc)
  assert.equal(checked.status,'ready')
  assert.throws(()=>perform(store,'dispatch',{...input,stamp:preview.stamp}),/预览/)
  approve(store,id)
  await wait(()=>status(store,id)==='succeeded')
  assert.equal(node.launched().length,1)
  assert.equal(job(store,id).attempts.length,2)
})

test('首次探测前已批准的两个任务保留原指纹，顺序执行不会因学习节点信息而失效',async t=>{
  const {store,node,wait}=await setup(t)
  const first=queue(store),second=queue(store)
  const prior=job(store,second.id).runner
  assert.equal(prior.link,'waiting')
  assert.equal(prior.confirmed,null)
  await wait(()=>status(store,second.id)==='succeeded')
  assert.equal(status(store,first.id),'succeeded')
  assert.equal(store.job(second.id).plan,second.plan)
  assert.equal(receipt(store,second.id).run_id,prior.runId)
  assert.equal(node.launched().length,2)
})

test('找回旧队列已有的远端执行时同时取消，保留原票据并发送取消，不能标为未发出',async t=>{
  const {store,node,workers,root}=await setup(t,{script:
    "await new Promise(r=>setTimeout(r,9000));console.log('late')"})
  const {id}=queue(store)
  const backup=queuedCopy(store,root)
  await register(workers,id)
  await until(()=>node.launched().length)
  const restored=new Store(backup)
  const ops=[]
  const resumed=new Workers(restored,undefined,(place,msg,opts)=>{
    ops.push(msg.op)
    if (msg.op!=='start') return node.rpc(place,msg,opts)
    return node.rpc(place,msg,{...opts,spawnChild:cancelOnRequest(node,resumed,id),permit(hello,frame) {
      assert.equal(frame.type,'existing')
      assert.ok(opts.signal.aborted)
      saveConfig(restored,{timeoutSeconds:99})
      assert.equal(opts.permit(hello,frame),undefined)
    }})
  })
  try {
    await register(resumed,id)
    assert.equal(receipt(restored,id).ticket,receipt(store,id).ticket)
    assert.equal(dispatchRecord(restored,id).released,null)
    await until(()=>{resumed.tick();return status(restored,id)==='cancelled'})
    assert.equal(dispatchRecord(restored,id).basis,'runner_exit')
    assert.ok(receipt(restored,id).cancel_ack)
    assert.equal(ops[1],'cancel')
    assert.equal(node.launched().length,1)
  } finally {await resumed.close();restored.close()}
})

function checkSnapshot(store,root) {
  const backup=join(root,'checking')
  mkdirSync(backup,{mode:0o700})
  store.db.prepare('VACUUM INTO ?').run(join(backup,'state.sqlite'))
  // Deliberately restore neither the custom agent nor the original vault.
  // This controller only has authority to retrieve a matching registration.
  const restored=new Store(backup)
  recover(restored)
  return restored
}

test('还原领取后放行前的快照，仅凭持久摘要找回原执行和引用，暂停分发时仍可结算',async t=>{
  const {store,root,node,workers,note}=await setup(t)
  const memory=note('remote','这是一段不能进入查询的私人记忆')
  const {id}=queue(store)
  const active=claim(store)
  const key=store.one('SELECT * FROM runner_keys WHERE job=?',id)
  assert.doesNotMatch(key.lookup,/私人记忆|检查远端项目|helper\.mjs/)
  const restored=checkSnapshot(store,root)
  const calls=[]
  const resumed=new Workers(restored,undefined,(place,msg,opts)=>{
    calls.push(msg.op)
    assert.ok(!opts.permit && !msg.input)
    assert.doesNotMatch(JSON.stringify(msg),/私人记忆|检查远端项目|helper\.mjs/)
    return node.rpc(place,msg,opts)
  })
  try {
    assert.equal(status(restored,id),'unverified')
    assert.equal(dispatchRecord(restored,id).released,null)
    await workers.work(active,new AbortController().signal)
    const prior=receipt(store,id)
    await remoteDone(node,prior)
    restored.set('paused',true)
    await until(()=>{resumed.tick(true);return status(restored,id)==='succeeded'})
    const actual=receipt(restored,id)
    assert.deepEqual(calls,['lookup','query'])
    assert.equal(actual.ticket,prior.ticket)
    assert.equal(actual.run_id,active.runId)
    assert.equal(restored.one('SELECT lookup FROM runner_keys WHERE job=?',id).lookup,null)
    assert.equal(restored.one('SELECT hits FROM notes WHERE id=?',memory.id).hits,1)
    assert.equal(JSON.parse(restored.job(id).inputs)[0].id,memory.id)
    assert.equal(executionEvents(restored,{id}).events.filter(e=>e.type==='runner_found').length,1)
    assert.equal(node.launched().length,1)
  } finally {await resumed.close();restored.close()}
})

test('检查中断且节点未登记，查无记录不能释放、启动程序或增加引用命中',async t=>{
  const {store,node,workers,local,note}=await setup(t)
  local('separate')
  const memory=note('remote','待核实期间不记命中')
  const a=queue(store),b=queue(store)
  const first=claim(store)
  recover(store)
  cancel(store,a.id)
  const calls=[]
  workers.remote.rpc=(place,msg,opts)=>{
    calls.push(msg.op)
    assert.equal(msg.runId,first.runId)
    assert.equal(opts.permit,undefined)
    return node.rpc(place,msg,opts)
  }
  await until(()=>{workers.tick(true);return store.job(a.id).error.includes('未找到同一执行')})
  assert.deepEqual(calls,['lookup'])
  assert.equal(status(store,a.id),'unverified')
  assert.equal(dispatchRecord(store,a.id).released,null)
  assert.equal(receipt(store,a.id),undefined)
  assert.equal(store.one('SELECT hits FROM notes WHERE id=?',memory.id).hits,0)
  const db=new RunnerStore(node.home)
  try { assert.equal(db.one('SELECT count(*) AS n FROM runs').n,0) } finally { db.close() }
  assert.equal(node.launched().length,0)
  assert.equal(claim(store),undefined)
  const c=queue(store,'separate')
  assert.equal(claim(store).id,c.id)
  verify(store,a.id,{stopped:true,reason:'已核对临时节点的进程与登记'})
  assert.equal(status(store,a.id),'cancelled')
  assert.equal(claim(store).id,b.id)
})

test('本机找回请求与原审批不一致时拒绝向网络发送查询',async t=>{
  const {store,workers,node}=await setup(t)
  const {id}=queue(store)
  claim(store)
  store.run("UPDATE runner_keys SET lookup='{}' WHERE job=?",id)
  recover(store)
  let attempts=0
  workers.remote.rpc=async()=>{attempts++;throw new Error()}
  await until(()=>{workers.tick();return store.job(id).error.includes('持久记录不一致')})
  assert.equal(attempts,0)
  assert.equal(status(store,id),'unverified')
  assert.equal(dispatchRecord(store,id).released,null)
  assert.equal(node.launched().length,0)
})

test('本机找回原登记期间收到取消，先保存票据再请求停止，收到组退出证据后才结束',async t=>{
  const {store,root,node,workers}=await setup(t,{script:
    "await new Promise(r=>setTimeout(r,9000));console.log('late')"})
  const {id}=queue(store)
  const active=claim(store)
  const restored=checkSnapshot(store,root)
  const ops=[]
  const resumed=new Workers(restored,undefined,async (place,msg,opts)=>{
    ops.push(msg.op)
    const result=await node.rpc(place,msg,opts)
    if (msg.op==='lookup') {
      assert.equal(result.frame.type,'existing')
      cancel(restored,id)
      assert.equal(dispatchRecord(restored,id).released,null)
    }
    return result
  })
  try {
    await workers.work(active,new AbortController().signal)
    await until(()=>node.launched().length)
    await until(()=>{resumed.tick();return status(restored,id)==='cancelled'})
    assert.deepEqual(ops.slice(0,2),['lookup','cancel'])
    const row=receipt(restored,id)
    assert.equal(row.ticket,receipt(store,id).ticket)
    assert.ok(row.cancel_ack)
    assert.equal(JSON.parse(row.proof).groupStopped,true)
    assert.equal(dispatchRecord(restored,id).basis,'runner_exit')
    assert.equal(node.launched().length,1)
  } finally {await resumed.close();restored.close()}
})

test('排队快照拼入另一执行键时不允许另起一次执行，损坏标识不能用于取消或显示',async t=>{
  const {store,node,workers,local}=await setup(t)
  local('elsewhere')
  const first=queue(store),second=queue(store),other=queue(store,'elsewhere')
  const different=randomUUID()
  store.run('UPDATE runner_keys SET run_id=? WHERE job=?',different,first.id)
  let calls=0
  workers.remote.rpc=async()=>{calls++;throw new Error()}
  workers.tick()
  const held=job(store,first.id)
  assert.equal(held.status,'unverified')
  assert.equal(held.runner.runId,null)
  assert.match(held.runner.reason,/不一致/)
  assert.equal(held.dispatch.released,null)
  assert.equal(claim(store).id,other.id)
  assert.equal(claim(store),undefined)
  assert.equal(calls,0)
  assert.equal(node.launched().length,0)
  verify(store,first.id,{stopped:true})
  assert.equal(claim(store).id,second.id)
})
