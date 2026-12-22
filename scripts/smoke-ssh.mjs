// Private client/server pair over stdio only. No listening port, real host, user SSH config or user keys.
import { mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { defaults } from '../src/common.mjs'
import { privateSSH } from '../test/ssh/fixture.mjs'
import { installTransport, containerId } from '../test/transport-fixture.mjs'
import { launchSpec, runProcess, Workers } from '../src/execution.mjs'
import { Store } from '../src/store.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { approve, submit, claim, recover } from '../src/jobs.mjs'
import { executionEvents } from '../src/activity.mjs'
import { runnerRpc } from '../src/runner-client.mjs'
import { setupNode, startListener } from '../test/runner-fixture.mjs'
import { runnerSessionSmoke } from './session-runner-smoke.mjs'
import { installHarness, logAt } from '../test/session-harness.mjs'
import { until } from '../test/fixture.mjs'

const dir=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-ssh-')))
const root=join(dir,"空 格与'标点")

// Use the actual OpenSSH bridge for both sides of a controller rollback.
// The snapshot predates the ticket. Neither an unavailable listener nor a
// new boot permits another start or a second copy of the task body.
async function restoredController(f,place,spawnChild,restart) {
  const backup=join(dir,'snapshot')
  mkdirSync(backup,{mode:0o700})
  const rpc=(s,msg,opts)=>runnerRpc(s,msg,{...opts,spawnChild})
  const live=new Store(join(dir,'controller'))
  const first=new Workers(live,undefined,rpc)
  const before=f.launched().length
  let task,ticket
  try {
    saveSpace(live,place)
    approve(live,submit(live,{space:place.id,prompt:'离线核实现有登记'}).id)
    task=claim(live)
    live.db.prepare('VACUUM INTO ?').run(join(backup,'state.sqlite'))
    await first.work(task,new AbortController().signal)
    ticket=live.one('SELECT ticket FROM runner_runs WHERE job=?',task.id).ticket
    await until(()=>f.launched().length===before+1)
  } finally { await first.close(); live.close() }
  const restored=new Store(backup)
  const calls=[]
  const workers=new Workers(restored,undefined,(s,msg,opts)=>{
    calls.push(msg.op)
    assert.ok(!opts.permit && !msg.input && ['lookup','query'].includes(msg.op))
    return rpc(s,msg,opts)
  })
  try {
    recover(restored)
    assert.equal(restored.job(task.id).status,'unverified')
    const boot=await restart(async()=>{
      workers.tick(true)
      await workers.remote.active.get(task.id).task
      assert.match(restored.job(task.id).error,/连接中断/)
      assert.equal(restored.one('SELECT released FROM job_dispatch WHERE job=?',task.id).released,null)
    })
    const row=await until(()=>{
      workers.tick(true)
      const r=restored.one('SELECT * FROM runner_runs WHERE job=?',task.id)
      return r?.proof && r.acked===r.high && r
    },14000)
    assert.equal(restored.job(task.id).status,'succeeded')
    assert.equal(row.run_id,task.runId)
    assert.equal(row.ticket,ticket)
    assert.equal(JSON.parse(row.report).boot,boot)
    assert.deepEqual(calls.slice(0,3),['lookup','lookup','query'])
    const events=executionEvents(restored,{id:task.id,limit:100}).events
    assert.equal(events.filter(e=>e.type==='runner_found').length,1)
    assert.equal(events.filter(e=>e.remoteSeq).length,row.high)
    assert.ok(row.high>0 && !events.some(e=>e.type==='input_permitted'))
    assert.equal(f.launched().length,before+1)
    console.log('✓ 私有 OpenSSH 下恢复领取快照，监听离线保留占用，重启只读找回原票据、活动和最终确认。')
  } finally { await workers.close(); restored.close() }
}

try {
  mkdirSync(root)
  const { target,spawnChild,forgetHost }=privateSSH(dir)
  const config=defaults()
  config.agents.probe={bin:'/bin/sh',args:['-c','pwd; echo "$SUPER_POKEMON_WORKER"; cat']}
  const prompt='测试 “多行” \n$HOME `pwd` $(printf X) \'" --flag \n你好。'
  const fake=installTransport(dir,{dockerOnly:true})
  const sent=[]
  const options={signal:new AbortController().signal,agent:'probe',timeoutMs:12000,
    beforeSend:id=>sent.push(id),spawnChild(bin,args,opts) {
      assert.ok(!args.join('').includes(prompt))
      return spawnChild(bin,args,opts)
    }}
  const run=(args={})=>runProcess(launchSpec(config,{ssh:target,root,mode:'plan',...args},'probe',prompt),options)
  assert.equal(await run(),root+'\n1\n'+prompt)
  const container={container:'work',containerId}
  assert.equal(await run(container),root+'\n1\n'+prompt)
  // This executable exists only on the private peer's PATH.
  const sample=readFileSync(new URL('../test/fixtures/codex.jsonl',import.meta.url),'utf8')
  writeFileSync(join(dir,'codex'),'#!/bin/sh\n'+
    'test "$1" = exec && test "$2" = --json && grep -q 你好 || exit 9\ncat <<\'EOF\'\n'+sample+'EOF\n',{mode:0o700})
  for (const extra of [{},container]) {
    const rows=[]
    const spec=launchSpec(config,{ssh:target,root,mode:'plan',...extra},'codex',prompt)
    const answer=await runProcess(spec,{...options,agent:'codex',onEvent:e=>rows.push(e)})
    assert.equal(answer,'已检查 🍃 中文 "引号" & <标记>\n第二行')
    assert.equal(rows.at(-1).type,'agent_completed')
    assert.equal(rows.filter(e=>e.type==='tool_completed').length,2)
    assert.doesNotMatch(JSON.stringify(rows),/private-/)
  }
  assert.ok(fake.commands().every(c=>!c.inputBytes && !c.args.includes(prompt)))
  await assert.rejects(run({...container,root:join(root,'missing')}),/目录/)
  fake.configure({id:'b'.repeat(64)})
  await assert.rejects(run(container),/身份/)
  fake.configure({endpoint:'tcp://forbidden.invalid:2375'})
  await assert.rejects(run(container),/只允许本地 Docker/)
  const fixture=setupNode({dir,structured:true,script:'process.stdout.write('+JSON.stringify(sample)+')'})
  let listener=await startListener(fixture)
  try {
    const place={...fixture.space,ssh:target}
    const start=fixture.start(prompt)
    const rpc=(msg,opts={})=>runnerRpc(place,msg,{spawnChild,...opts})
    const probe=await rpc({op:'probe',target:start.target})
    assert.equal(probe.hello.instance,fixture.policy.instance)
    assert.equal(probe.frame.report.capabilities.toolEvents,true)
    const {frame:first}=await rpc(start,{permit:()=>prompt})
    const {runId,ticket,fingerprint}=first
    const query={op:'query',runId,ticket,fingerprint,after:0}
    const final=await until(async()=>{
      const {frame}=await rpc(query)
      return frame.proof && frame
    },12000)
    assert.equal(final.answer,'已检查 🍃 中文 "引号" & <标记>\n第二行')
    assert.ok(final.events.some(e=>e.event.type==='agent_completed'))
    assert.doesNotMatch(JSON.stringify(final.events),/private-/)
    const {frame:ack}=await rpc({...query,after:final.high})
    assert.equal(ack.ack,final.high)
    assert.deepEqual(ack.events,[])
    assert.equal((await rpc(start,{permit:(_,frame)=>assert.equal(frame.type,'existing')})).frame.ticket,ticket)
    assert.equal(fixture.launched().length,1)
    await restoredController(fixture,place,spawnChild,async offline=>{
      const prior=listener.hello.boot
      await listener.close('SIGKILL')
      await offline()
      listener=await startListener(fixture)
      assert.notEqual(listener.hello.boot,prior)
      return listener.hello.boot
    })
    await listener.close()
    installHarness(dir)
    Object.assign(fixture.rule,{sessions:true,mode:'work'})
    fixture.write()
    listener=await startListener(fixture)
    await runnerSessionSmoke(fixture,{...place,mode:'work'},spawnChild)
    assert.equal(logAt(place.root).filter(frame=>frame.result?.decision==='accept').length,1)
    console.log('✓ 私有 OpenSSH → Runner v2 → 固定协议进程，双向审批、一次写入与第二轮恢复。')
    forgetHost()
    await assert.rejects(rpc(query),{code:'connection'})
    assert.equal(fixture.launched().length,2)
    console.log('✓ 私有 OpenSSH → 固定 bridge → Unix Socket，验证 Runner 身份、能力、启动一次、增量确认及未知主机拒绝。')
  } finally {await listener.close()}
  await assert.rejects(run(),/权限|拒绝/)
  assert.deepEqual(sent,[undefined,containerId,undefined,containerId])
  console.log('✓ 私有管道 OpenSSH 到宿主和模拟 Docker。已验证脱敏 JSONL 夹具、特殊路径、多行 stdin，拒绝主机密钥缺失、异常目录、容器替换和远程引擎。')
} finally {
  rmSync(dir,{recursive:true,force:true})
}
