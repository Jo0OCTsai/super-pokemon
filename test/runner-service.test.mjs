import test from 'node:test'
import assert from 'node:assert/strict'
import { binary, nodeFixture, setupNode, startListener } from './runner-fixture.mjs'
import { containerId, endpoint, installTransport } from './transport-fixture.mjs'
import { fixture, until } from './fixture.mjs'
import { Store } from '../src/store.mjs'
import { initRunner, RunnerStore } from '../src/runner-store.mjs'
import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { spawnSync } from 'node:child_process'
import { chmodSync, statSync, writeFileSync, readFileSync, existsSync, renameSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { serveRunner } from '../src/runner-service.mjs'
import { contract, limits } from '../src/runner-contract.mjs'
import { Readable } from 'node:stream'
import { frames, encode, nextFrame } from '../src/runner-wire.mjs'
import { quote } from '../src/transport.mjs'

test('Runner 服务握手、登记、进程组证据、重复派发和指纹冲突',async t=>{
  const f = await nodeFixture(t)
  const start = f.start()
  const {hello,frame} = await f.rpc(f.space,{op:'probe',target:start.target})
  assert.equal(hello.instance,f.policy.instance)
  assert.equal(frame.report.version,process.versions.node)
  const receipt = await f.rpc(f.space,start,{permit:()=> 'hello'})
  const {runId,fingerprint,ticket} = receipt.frame
  assert.equal(receipt.frame.type,'registered')
  const query = {op:'query',runId,fingerprint,ticket,after:0}
  const result = await until(async()=>{
    const {frame} = await f.rpc(f.space,query)
    return frame.proof && frame
  })
  assert.equal(result.answer,'received')
  assert.equal(result.proof.kind,'process_group')
  assert.equal(result.proof.exitCode,0)
  assert.equal(result.proof.groupStopped,true)
  const existing = await f.rpc(f.space,start,{permit:(hello,r)=>{assert.equal(r.type,'existing')}})
  assert.equal(existing.frame.ticket,ticket)
  await assert.rejects(f.rpc(f.space,f.start('changed',runId)),{code:'conflict'})
  assert.equal(f.launched().length,1)
  const db = new RunnerStore(f.home)
  try {
    assert.equal(db.used(),0)
    assert.doesNotMatch(db.one('SELECT request FROM runs').request,/hello/)
  } finally {db.close()}
})

const request = ({runId,fingerprint,ticket},after=0)=>({op:'query',runId,fingerprint,ticket,after})
async function dispatch(f,input='hello',start=f.start(input)) {
  return (await f.rpc(f.space,start,{permit:()=>input})).frame
}
async function finished(f,ticket) {
  return until(async()=>{
    const {frame} = await f.rpc(f.space,request(ticket))
    return frame.phase==='stopped' && frame
  })
}

test('Runner 目录必须是独立的绝对路径，初始化与控制库不能共用数据目录',t=>{
  const {root,home}=fixture(t)
  const init=path=>spawnSync(process.execPath,[binary,'init','lab'],{
    cwd:root,encoding:'utf8',timeout:3000,env:{HOME:root,SUPER_POKEMON_RUNNER_HOME:path},
  })
  const relative=init('project/runner')
  assert.equal(relative.status,1)
  assert.match(relative.stderr,/绝对路径/)
  assert.ok(!existsSync(join(root,'project')))
  assert.throws(()=>initRunner(home,'lab'),/控制机/)
  assert.ok(!existsSync(join(home,'runner.sqlite')))
  const separate=join(root,'node')
  assert.equal(init(separate).status,0)
  assert.throws(()=>new Store(separate),/Runner/)
  assert.ok(!existsSync(join(separate,'state.sqlite')))
})

test('私有 Unix 套接字单实例、空策略、命令与输入白名单，拒绝身份或执行参数漂移',async t=>{
  const f = await nodeFixture(t)
  const {space,rpc,home} = f
  assert.equal(statSync(join(home,'runner.sock')).mode&0o777,0o600)
  assert.throws(()=>initRunner(home,'new'),/覆盖/)
  await assert.rejects(serveRunner(home),/正在运行/)
  const start = f.start()
  const probe = {op:'probe',target:start.target}
  for (const patch of [{runnerId:randomUUID()},{runner:'other'}])
    await assert.rejects(rpc({...space,...patch},probe),{code:'identity'})
  for (const patch of [{mode:'work'},{output:'text'},{version:'1.2.3'},{root:'/tmp'}])
    await assert.rejects(rpc(space,{...probe,target:{...start.target,...patch}}),{code:'policy'})
  for (const patch of [{command:'a'.repeat(64)},{protocol:'pi'}])
    await assert.rejects(rpc(space,{...probe,target:{...start.target,...patch}}),{code:'command'})
  for (const patch of [{op:'exec'},{op:'verify'},{args:['-c','echo']},{bin:'/bin/sh'},{env:{PRIVATE:'do not send'}}])
    await assert.rejects(rpc(space,{...probe,...patch}),{code:'protocol'})
  await assert.rejects(dispatch(f,'tampered',start),{code:'conflict'})
  await f.service.close()
  f.policy.targets = []
  f.write()
  f.service = await serveRunner(home)
  await assert.rejects(rpc(space,probe),{code:'policy'})
  assert.equal(f.launched().length,0)
})

test('节点真实版本、执行用户、物理路径与程序帮助不符，禁止自动调整或重跑',async t=>{
  const f = await nodeFixture(t,{structured:true})
  const target = f.start().target
  const probe = patch=>f.rpc(f.space,{op:'probe',target:{...target,...patch}})
  assert.equal((await probe()).frame.report.capabilities.toolEvents,true)
  await f.service.close()
  f.rule.version='0.2.1'
  f.write()
  f.service=await serveRunner(f.home)
  await assert.rejects(probe({version:'0.2.1'}),{code:'version'})
  await f.service.close()
  f.rule.version=f.space.agentVersion
  f.rule.uid=process.getuid()+1
  f.write()
  f.service=await serveRunner(f.home)
  await assert.rejects(probe(),{code:'directory'})
  await f.service.close()
  delete f.rule.uid
  f.write()
  f.service=await serveRunner(f.home)
  renameSync(f.space.root,f.space.root+'-old')
  await assert.rejects(probe(),{code:'directory'})
  mkdirSync(f.space.root)
  writeFileSync(join(f.base,'codex'),'#!/bin/sh\necho '+f.rule.version+'\n')
  await assert.rejects(probe(),{code:'command'})
  assert.equal(f.launched().length,0)
})

test('授权后到启动前更换同名工作目录，监督进程拒绝交付并记录未启动依据',async t=>{
  const f = await nodeFixture(t)
  const {frame} = await f.rpc(f.space,f.start(),{permit:()=>{
    renameSync(f.space.root,f.space.root+'-old')
    mkdirSync(f.space.root)
    return 'hello'
  }})
  const result = await finished(f,frame)
  assert.equal(result.proof.kind,'not_started')
  assert.equal(result.proof.outcome,'failed')
  assert.equal(f.launched().length,0)
})

test('节点原子限制并发、同一请求竞争、重启监听与持久取消回执',async t=>{
  const f = await nodeFixture(t,{limit:1,script:"setTimeout(()=>console.log('late'),10000)"})
  const start = f.start()
  const receipts = await Promise.allSettled([dispatch(f,'hello',start),dispatch(f,'hello',start)])
  const ticket = receipts.find(r=>r.value?.type==='registered')?.value
  assert.ok(ticket)
  assert.equal(receipts.filter(r=>r.value?.type==='registered').length,1)
  await until(()=>f.launched().length)
  await assert.rejects(dispatch(f),{code:'capacity'})
  const boot = f.service.boot
  await f.service.close()
  f.service = await serveRunner(f.home)
  assert.notEqual(f.service.boot,boot)
  assert.equal((await dispatch(f,'hello',start)).type,'existing')
  const stop = {...request(ticket),op:'cancel'}
  const ack = (await f.rpc(f.space,stop)).frame
  assert.ok(ack.cancelAck)
  assert.equal(ack.proof,null)
  const closed = await finished(f,ticket)
  assert.equal(closed.proof.outcome,'cancelled')
  assert.equal(closed.proof.groupStopped,true)
  assert.equal((await f.rpc(f.space,stop)).frame.cancelAck,ack.cancelAck)
  assert.equal(f.launched().length,1)
})

test('Runner 已登记但在启动前崩溃，重启不补启动，未知进程只能核实',async t=>{
  const f = await nodeFixture(t)
  const {op,fingerprint,...descriptor} = f.start()
  const ticket = randomUUID()
  const {frame} = await f.rpc(f.space,{op:'probe',target:descriptor.target})
  const db = new RunnerStore(f.home)
  try {
    db.register(descriptor,fingerprint,ticket,frame.report,'')
    await f.service.close()
    f.service = await serveRunner(f.home)
    const key = {runId:descriptor.runId,ticket,fingerprint}
    const run = async()=> (await f.rpc(f.space,request(key))).frame
    assert.equal((await run()).phase,'registered')
    assert.equal((await dispatch(f,'hello',{op,fingerprint,...descriptor})).type,'existing')
    assert.throws(()=>db.verify(descriptor.runId))
    db.run('UPDATE runs SET heartbeat=0')
    assert.equal((await run()).phase,'stale')
    assert.equal(db.used(),1)
    assert.equal((await run()).proof,null)
    db.verify(descriptor.runId)
    assert.throws(()=>db.take(descriptor.runId,fingerprint,ticket))
    assert.equal((await run()).phase,'verified')
    assert.equal(db.used(),0)
    assert.equal(f.launched().length,0)
  } finally { db.close() }
})

test('监督进程必须出示非空原票据，两个领取者只能有一个成功',async t=>{
  const f=await nodeFixture(t)
  const {op,fingerprint,...descriptor}=f.start()
  const ticket=randomUUID()
  const {frame}=await f.rpc(f.space,{op:'probe',target:descriptor.target})
  const db=new RunnerStore(f.home), peer=new RunnerStore(f.home)
  try {
    db.register(descriptor,fingerprint,ticket,frame.report,'')
    for (const bad of ['',null,undefined,randomUUID()])
      assert.throws(()=>peer.take(descriptor.runId,fingerprint,bad),{code:'conflict'})
    assert.equal(db.take(descriptor.runId,fingerprint,ticket).ticket,ticket)
    assert.throws(()=>peer.take(descriptor.runId,fingerprint,ticket),{code:'conflict'})
    assert.equal(f.launched().length,0)
  } finally {peer.close();db.close()}
})

async function blockedLaunch(t,cancel) {
  const f=await nodeFixture(t)
  await f.service.close()
  const bin=join(f.base,'guarded')
  writeFileSync(bin,[
    '#!/bin/sh',
    'if [ "$1" = --version ] && [ -e wait ]; then',
    '  touch probing',
    '  while [ ! -e resume ]; do sleep 0.01; done',
    'fi',
    'exec '+quote(process.execPath)+' "$@"',
  ].join('\n'),{mode:0o700})
  f.agents.mock.bin=bin
  f.write()
  f.service=await serveRunner(f.home)
  const db=new RunnerStore(f.home)
  const file=name=>join(f.space.root,name)
  try {
    const {frame}=await f.rpc(f.space,f.start(),{permit:()=>{
      writeFileSync(file('wait'),'')
      return 'hello'
    }})
    await until(()=>existsSync(file('probing')))
    db.db.exec('BEGIN IMMEDIATE')
    if (cancel) {
      db.run('UPDATE runs SET cancel=? WHERE id=?',Date.now(),frame.runId)
      db.checkpoint(frame.runId)
    }
    writeFileSync(file('resume'),'')
    await delay(300)
    if (!cancel) {
      renameSync(bin,bin+'-original')
      writeFileSync(bin,'#!/bin/sh\ntouch replaced\necho changed\n',{mode:0o700})
    }
    db.db.exec('COMMIT')
    const ended=await finished(f,frame)
    assert.equal(ended.proof.kind,'not_started')
    assert.equal(ended.proof.outcome,cancel?'cancelled':'failed')
    assert.equal(db.one('SELECT pid FROM runs').pid,null)
    assert.ok(!existsSync(file('replaced')))
    assert.equal(f.launched().length,0)
  } finally {db.close()}
}
test('启动事务等待写锁时已落盘的取消优先，监督进程不启动 Agent',t=>blockedLaunch(t,true))
test('启动事务等待写锁期间程序被替换，不向新程序交付正文',t=>blockedLaunch(t,false))

test('节点数据库缺行、独立登记簿回退或实例丢失均不能再次启动',async t=>{
  const f = await nodeFixture(t)
  const start = f.start()
  const ticket = await dispatch(f,'hello',start)
  await finished(f,ticket)
  const db = new RunnerStore(f.home)
  try {
    const saved=db.one('SELECT request,report FROM runs')
    for (const field of ['request','report']) {
      db.run('UPDATE runs SET '+field+'=?','{')
      await assert.rejects(dispatch(f,'hello',start),{code:'inconsistent'})
      await assert.rejects(f.rpc(f.space,request(ticket)),{code:'inconsistent'})
      db.run('UPDATE runs SET '+field+'=?',saved[field])
    }
    db.run('UPDATE registry.claims SET claimed=0')
    await assert.rejects(dispatch(f,'hello',start),{code:'inconsistent'})
    db.run('UPDATE registry.claims SET claimed=1')
    db.run('DELETE FROM runs')
    await assert.rejects(f.rpc(f.space,request(ticket)),{code:'inconsistent'})
    await assert.rejects(dispatch(f,'hello',start),{code:'inconsistent'})
    await assert.rejects(f.rpc(f.space,{...request(ticket),runId:randomUUID()}),{code:'missing'})
  } finally { db.close() }
  await f.service.close()
  renameSync(join(f.home,'registry.sqlite'),join(f.home,'saved.sqlite'))
  await assert.rejects(serveRunner(f.home),/丢失/)
  assert.equal(f.launched().length,1)
})

test('服务运行中两库的节点身份发生分歧，停止握手、查询、确认与新执行',async t=>{
  const f=await nodeFixture(t,slowStream())
  const receipt=await dispatch(f)
  const page=await finished(f,receipt)
  const db=new RunnerStore(f.home)
  try {
    db.run('UPDATE registry.meta SET instance=?',randomUUID())
    await assert.rejects(f.rpc(f.space,{op:'probe',target:f.start().target}),{code:'identity'})
    await assert.rejects(f.rpc(f.space,request(receipt,page.high)),{code:'identity'})
    await assert.rejects(dispatch(f),{code:'identity'})
    assert.equal(db.one('SELECT ack FROM runs').ack,0)
    db.run('UPDATE registry.meta SET instance=?',f.policy.instance)
    const ok=await f.rpc(f.space,request(receipt,page.high))
    assert.equal(ok.frame.ack,page.high)
    assert.equal(f.launched().length,1)
  } finally { db.close() }
})

test('有界协议拒绝异常 UTF8、超量、截断、额外帧及命令形状',async()=>{
  const read = async chunks=>Array.fromAsync(frames(Readable.from(chunks),30,1))
  const b = Buffer.from('{"a":"你好"}\n')
  assert.deepEqual(await read([b.subarray(0,7),b.subarray(7)]),[{a:'你好'}])
  for (const bad of [Buffer.alloc(40),Buffer.from([123,34,255,34,125,10]),b.subarray(0,-1),Buffer.concat([b,b]),Buffer.from('[]\n')])
    await assert.rejects(read([bad]),{code:'protocol'})
  assert.throws(()=>encode({input:'x'.repeat(limits.request)},limits.request))
})

async function pendingStart(t,f) {
  const start=f.start()
  const socket=createConnection(join(f.home,'runner.sock'))
  t.after(()=>socket.destroy())
  const reader=frames(socket,limits.response,3)
  assert.equal((await nextFrame(reader)).instance,f.policy.instance)
  socket.write(encode(start,limits.request))
  const ready=await nextFrame(reader)
  assert.equal(ready.type,'ready')
  const permit=encode({op:'permit',ticket:ready.ticket,input:'hello'},limits.request)
  return {socket,reader,ready,permit,start}
}

test('私有套接字收到多余或截断的许可帧时不得登记、启动或执行取消',async t=>{
  const f=await nodeFixture(t)
  for (const suffix of ['{}\n','{']) {
    const {socket,reader,permit}=await pendingStart(t,f)
    socket.end(permit+suffix)
    assert.deepEqual(await nextFrame(reader),{type:'error',code:'protocol'})
  }
  assert.equal(f.launched().length,0)
  const ticket=await dispatch(f)
  await finished(f,ticket)
  const socket=createConnection(join(f.home,'runner.sock'))
  t.after(()=>socket.destroy())
  const reader=frames(socket,limits.response,2)
  await nextFrame(reader)
  socket.end(encode({...request(ticket),op:'cancel'},limits.request)+'{}\n')
  assert.deepEqual(await nextFrame(reader),{type:'error',code:'protocol'})
  assert.equal((await f.rpc(f.space,request(ticket))).frame.cancelAck,null)
})

test('取消先于已放行的完整输入抵达，登记时保留取消并由监督进程证明未启动',async t=>{
  const f=await nodeFixture(t)
  const {socket,reader,ready,permit,start}=await pendingStart(t,f)
  const stop={...request(ready),op:'cancel'}
  await assert.rejects(f.rpc(f.space,stop),{code:'missing'})
  socket.end(permit)
  assert.equal((await nextFrame(reader)).type,'registered')
  const result=await finished(f,ready)
  assert.ok(result.cancelAck)
  assert.equal(result.proof.kind,'not_started')
  assert.equal(result.proof.outcome,'cancelled')
  assert.equal((await dispatch(f,'hello',start)).ticket,ready.ticket)
  assert.equal(f.launched().length,0)
})

test('超时必须等到子进程组退出，成功回答和继承的后台子进程不能代替停止依据',async t=>{
  const f = await nodeFixture(t,{script:`
    import {spawn} from 'node:child_process'
    if (prompt==='timeout') await new Promise(resolve=>setTimeout(resolve,5000))
    else spawn(process.execPath,['-e','setTimeout(()=>{},1700)'],{stdio:'ignore'}).unref()
    console.log('提前声称完成')
  `})
  const target = contract(f.policy,f.space,f.space.agent)
  const first = await dispatch(f,'timeout',f.start('timeout',randomUUID(),target,1))
  const timeout = await finished(f,first)
  assert.equal(timeout.proof.issue,'timeout')
  assert.equal(timeout.proof.groupStopped,true)
  const second = await dispatch(f)
  const frame = await until(async()=>{
    const {frame} = await f.rpc(f.space,request(second))
    return frame.phase==='unknown' && frame
  })
  assert.equal(frame.answer,null)
  assert.equal(frame.proof,null)
  await delay(1300)
  assert.equal((await f.rpc(f.space,request(second))).frame.phase,'unknown')
})

test('监督进程崩溃后不能按 PID 收养或补启动，孤儿自行结束仍需管理员核实',async t=>{
  const f=await nodeFixture(t,{script:`
    import {writeFileSync} from 'node:fs'
    writeFileSync('parent',String(process.ppid))
    await new Promise(resolve=>setTimeout(resolve,1300))
    writeFileSync('finished','yes')
  `})
  const start=f.start()
  const receipt=await dispatch(f,'hello',start)
  const db=new RunnerStore(f.home)
  try {
    const parent=join(f.space.root,'parent')
    await until(()=>existsSync(parent) && readFileSync(parent,'utf8'))
    const {supervisor,pid,phase}=db.one('SELECT * FROM runs')
    assert.equal(phase,'running')
    assert.equal(pid,f.launched()[0])
    assert.ok(supervisor>1 && supervisor!==process.pid)
    assert.equal(supervisor,Number(readFileSync(parent,'utf8')))
    process.kill(supervisor,'SIGKILL')
    await f.service.close()
    f.service=await serveRunner(f.home)
    db.run('UPDATE runs SET heartbeat=0')
    const ask=request(receipt)
    const lost=(await f.rpc(f.space,{...ask,op:'cancel'})).frame
    assert.equal(lost.phase,'stale')
    assert.ok(lost.cancelAck)
    assert.equal(lost.proof,null)
    assert.equal((await dispatch(f,'hello',start)).type,'existing')
    await assert.rejects(dispatch(f),{code:'capacity'})
    await until(()=>existsSync(join(f.space.root,'finished')))
    await until(()=>{
      try { process.kill(pid,0) } catch(e) {return e.code==='ESRCH'}
    })
    assert.equal((await f.rpc(f.space,ask)).frame.phase,'stale')
    assert.equal(db.used(),1)
    db.verify(ask.runId)
    assert.equal(db.used(),0)
    assert.equal((await f.rpc(f.space,ask)).frame.proof,null)
    assert.equal(f.launched().length,1)
  } finally { db.close() }
})

const slowStream=(ms=450)=>({structured:true,script:`
  const emit=e=>console.log(JSON.stringify(e))
  emit({type:'thread.started',thread_id:'secret-session'})
  emit({type:'turn.started'})
  await new Promise(resolve=>setTimeout(resolve,${ms}))
  emit({type:'item.completed',item:{type:'agent_message',phase:'final_answer',id:'result',text:'done'}})
  emit({type:'turn.completed'})
`})

test('离线跨多个写入批次时保留前缀，过期清理后仍可查证退出并拒绝补启动',async t=>{
  const f=await nodeFixture(t,slowStream())
  const start=f.start()
  const receipt=await dispatch(f,'hello',start)
  const db=new RunnerStore(f.home)
  try {
    await until(()=>db.one('SELECT high FROM runs').high===2)
    const result=await finished(f,receipt)
    assert.equal(result.first,1)
    assert.deepEqual(result.events.map(e=>e.seq),[1,2,3,4,5])
    assert.equal(result.answer,'done')
    db.prune(Date.now()+1000)
    const expired=(await f.rpc(f.space,request(receipt))).frame
    assert.equal(expired.first,result.high+1)
    assert.deepEqual(expired.events,[])
    assert.equal(expired.proof.issue,'expired')
    assert.equal(expired.proof.outcome,'failed')
    assert.equal(expired.answer,null)
    assert.equal((await dispatch(f,'hello',start)).type,'existing')
    assert.equal(f.launched().length,1)
  } finally { db.close() }
})

test('节点丢失活动前缀或恢复了不同时间的终态，禁止跳号、伪造成功或确认',async t=>{
  const f=await nodeFixture(t,slowStream())
  const receipt=await dispatch(f)
  const result=await finished(f,receipt)
  const db=new RunnerStore(f.home)
  try {
    const page=()=>f.rpc(f.space,request(receipt,1))
    db.run("UPDATE runs SET answer='corrupt'")
    await assert.rejects(page(),{code:'inconsistent'})
    db.run('UPDATE runs SET answer=?',result.answer)
    db.run('DELETE FROM activities WHERE seq=1')
    await assert.rejects(page(),{code:'inconsistent'})
    assert.equal(db.one('SELECT ack FROM runs').ack,0)
  } finally { db.close() }
})

test('节点活动缺行时仍须持久接收原票据的取消，拒绝推进确认和交付',async t=>{
  const f=await nodeFixture(t,slowStream(5000))
  const receipt=await dispatch(f)
  const db=new RunnerStore(f.home)
  try {
    await until(()=>db.one('SELECT high FROM runs').high===2)
    db.run('DELETE FROM activities WHERE seq=2')
    const stop={...request(receipt,1),op:'cancel'}
    await assert.rejects(f.rpc(f.space,{...stop,ticket:randomUUID()}),{code:'conflict'})
    assert.equal(db.one('SELECT cancel FROM runs').cancel,null)
    await assert.rejects(f.rpc(f.space,stop),{code:'inconsistent'})
    const {cancel,ack}=db.one('SELECT cancel,ack FROM runs')
    assert.ok(cancel)
    assert.equal(ack,0)
    await until(()=>db.one('SELECT phase FROM runs').phase==='stopped')
    assert.equal(JSON.parse(db.one('SELECT proof FROM runs').proof).outcome,'cancelled')
    await assert.rejects(f.rpc(f.space,stop),{code:'inconsistent'})
    assert.equal(db.one('SELECT cancel FROM runs').cancel,cancel)
    assert.equal(f.launched().length,1)
  } finally { db.close() }
})

test('策略编辑禁止继续按旧权限探测或派发，未知字段与重复授权不得忽略',async t=>{
  const f=await nodeFixture(t)
  const probe={op:'probe',target:f.start().target}
  f.rule.mode='work'
  f.write()
  await assert.rejects(f.rpc(f.space,probe),{code:'policy'})
  await assert.rejects(dispatch(f),{code:'policy'})
  await f.service.close()
  f.rule.extraFlags=['--write']
  f.write()
  await assert.rejects(serveRunner(f.home),{code:'policy'})
  delete f.rule.extraFlags
  for (const key of ['container','containerId','resource']) {
    f.rule[key]=null
    f.write()
    assert.throws(()=>new RunnerStore(f.home),{code:'policy'})
    delete f.rule[key]
  }
  f.policy.targets.push({...f.rule})
  f.write()
  await assert.rejects(serveRunner(f.home),{code:'policy'})
  assert.equal(f.launched().length,0)
})

test('节点已接收许可但连接未读登记回执就断开，用原票据找回同一次执行',async t=>{
  const f=await nodeFixture(t)
  const start=f.start('first')
  const socket=createConnection(join(f.home,'runner.sock'))
  t.after(()=>socket.destroy())
  const reader=frames(socket,limits.response,3)
  const hello=await nextFrame(reader)
  assert.equal(hello.instance,f.policy.instance)
  socket.write(encode(start,limits.request))
  const ready=await nextFrame(reader)
  assert.equal(ready.type,'ready')
  await new Promise(resolve=>socket.end(encode({op:'permit',ticket:ready.ticket,input:'first'},limits.request),resolve))
  socket.destroy()
  await until(()=>f.launched().length)
  const result=await finished(f,ready)
  assert.equal(result.answer,'received')
  const {ticket,type}=await dispatch(f,'first',start)
  assert.equal(type,'existing')
  assert.equal(ticket,ready.ticket)
  const status=spawnSync(process.execPath,[binary,'status',start.runId],{env:f.env,encoding:'utf8'})
  assert.equal(status.status,0,status.stderr)
  const detail=JSON.parse(status.stdout)
  assert.equal(detail.execution.runId,start.runId)
  assert.equal(detail.execution.pid,f.launched()[0])
  assert.deepEqual(detail.execution.proof,result.proof)
  assert.doesNotMatch(status.stdout,/received|first|ticket|fingerprint/)
  assert.equal(f.launched().length,1)
})

test('宿主目标不能包含 Runner 账本，工作模式在放行前检查实际写权限',async t=>{
  const f=await nodeFixture(t)
  const probe=async()=>{
    await f.service.close()
    f.write()
    f.service=await serveRunner(f.home)
    const target=contract(f.policy,{...f.space,root:f.rule.root,mode:f.rule.mode},f.space.agent)
    return f.rpc(f.space,{op:'probe',target})
  }
  f.rule.root=f.base
  await assert.rejects(probe(),{code:'directory'})
  f.rule.root=f.space.root
  chmodSync(f.space.root,0o555)
  try {
    assert.equal((await probe()).frame.report.mode,'plan')
    f.rule.mode='work'
    if (process.getuid()!==0) await assert.rejects(probe(),{code:'directory'})
  } finally { chmodSync(f.space.root,0o700) }
  assert.equal((await probe()).frame.report.mode,'work')
  assert.equal(f.launched().length,0)
})

async function mockBox(t) {
  const f=setupNode()
  const mock=installTransport(f.base,{dockerOnly:true})
  const target={root:'/work',container:'test',containerId}
  Object.assign(f.space,target)
  Object.assign(f.rule,target,{uid:1001})
  f.write()
  mock.configure({runner:true})
  t.after(async()=>{await f.service?.close(); f.close()})
  f.service=await startListener(f,{DOCKER_HOST:endpoint})
  return {f,...mock}
}

test('容器版本检查后、放行前发生同 ID 重启，新进程组收不到许可和输入',async t=>{
  const {f,commands}=await mockBox(t)
  const ticket=await dispatch(f)
  const result=await until(async()=>{
    const {frame}=await f.rpc(f.space,request(ticket))
    return ['unknown','stopped'].includes(frame.phase) && frame
  })
  assert.ok(existsSync(join(f.base,'restarted')))
  assert.ok(!commands().some(c=>c.received))
  assert.equal(result.proof.kind,'not_started')
  assert.equal(result.answer,null)
})

test('容器挂载不得通过引擎套接字的父目录或符号链接暴露节点私有文件',async t=>{
  const {f,configure,commands}=await mockBox(t)
  const link=join(f.base,'alias')
  symlinkSync(f.home,link)
  for (const Source of ['/run',link]) {
    configure({runner:true,mounts:[{Source,Destination:'/shared'}]})
    await assert.rejects(f.rpc(f.space,{op:'probe',target:f.start().target}),{code:'container'})
  }
  assert.ok(!commands().some(c=>c.args?.[0]==='exec'))
})

test('不同控制机派发时节点保护嵌套映射和旧策略中的共享资源，独立目录可并行',async t=>{
  const f=await nodeFixture(t,{limit:2,script:
    "if (prompt==='busy') await new Promise(r=>setTimeout(r,10000)); console.log('ok')"})
  const mirror=join(f.base,'mirror')
  const independent=join(f.base,'independent')
  mkdirSync(mirror)
  mkdirSync(independent)
  await f.service.close()
  const sub=join(f.space.root,'src')
  f.policy.targets.push({...f.rule,root:mirror,resource:'mirror'},{...f.rule,root:independent},
    {...f.rule,root:sub,resource:'tree'},{...f.rule,root:join(sub,'lib'),resource:'mirror'})
  f.write()
  f.service=await serveRunner(f.home)
  const busy=await dispatch(f,'busy')
  await until(()=>f.launched().length===1)
  const send=root=>dispatch(f,'hello',f.start('hello',randomUUID(),{...f.start().target,root}))
  await assert.rejects(send(mirror),{code:'capacity'})
  await f.service.close()
  // Even removing the nested declarations does not revoke the original hold.
  f.policy.targets.length=3
  f.write()
  f.service=await serveRunner(f.home)
  await assert.rejects(send(mirror),{code:'capacity'})
  await f.service.close()
  // Renaming the resource on a second mount must not make its old path
  // available, even to a newly declared alias of that same mount.
  const alias=join(f.base,'another')
  mkdirSync(alias)
  f.policy.targets[1].resource='renamed'
  f.policy.targets.push({...f.rule,root:alias,resource:'renamed'})
  f.write()
  f.service=await serveRunner(f.home)
  await assert.rejects(send(mirror),{code:'capacity'})
  await assert.rejects(send(alias),{code:'capacity'})
  const result=await finished(f,await send(independent))
  assert.equal(result.answer,'ok')
  await f.rpc(f.space,{...request(busy),op:'cancel'})
  assert.equal((await finished(f,busy)).proof.outcome,'cancelled')
  assert.equal((await finished(f,await send(mirror))).answer,'ok')
  assert.equal(f.launched().length,3)
})
