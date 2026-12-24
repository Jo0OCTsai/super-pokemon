import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Store } from '../src/store.mjs'
import { RunnerStore } from '../src/runner-store.mjs'
import { cli } from '../src/common.mjs'
import { saveConfig } from '../src/settings.mjs'
import { fixtureClient, until } from './fixture.mjs'
import { installBridge, setupNode, startListener } from './runner-fixture.mjs'

async function isolated(t) {
  const f=setupNode({structured:true,script:`
    import {existsSync} from 'node:fs'
    import {setTimeout as delay} from 'node:timers/promises'
    const emit=e=>console.log(JSON.stringify(e))
    emit({type:'thread.started',thread_id:'private-id'})
    emit({type:'turn.started'})
    const finish=prompt.includes('第二次')?'finish-b':'finish-a'
    for(let i=0;i<800 && !existsSync(finish);i++) await delay(25)
    emit({type:'item.completed',item:{type:'agent_message',phase:'final_answer',id:'result',
      text:'离线恢复成功\\nSUPER_POKEMON_NOTE {"kind":"memory","body":"重连只处理缺失序号"}'}})
    emit({type:'turn.completed'})
  `})
  installBridge(f)
  const client=fixtureClient(f.base,['ssh'])
  const store=new Store(join(f.base,'controller'))
  saveConfig(store,{parallel:1,timeoutSeconds:30,agents:{echo:{bin:'/bin/cat',args:[]}}})
  const env={HOME:f.base,PATH:f.env.PATH,SUPER_POKEMON_HOME:store.home}
  const run=(args,expected=0)=>{
    const r=spawnSync(client,[cli,...args],{cwd:f.base,env,timeout:6500,encoding:'utf8'})
    assert.equal(r.status,expected,r.stderr+' '+r.stdout.slice(0,180))
    return expected?r.stderr:r.stdout?JSON.parse(r.stdout):null
  }
  let daemon,listener
  async function startClient() {
    const last=store.services().daemon?.owner
    const c=spawn(client,[cli,'start','--headless'],{cwd:f.base,env,stdio:['ignore','ignore','pipe']})
    const exit=once(c,'exit')
    let error=''
    c.stderr.on('data',s=>{error+=s})
    daemon={async close(signal='SIGTERM') {
      c.kill(signal)
      const [code,sig]=await exit
      assert.equal(signal==='SIGTERM'?code:sig,signal==='SIGTERM'?0:signal,error)
      assert.doesNotMatch(error,/private-id|离线恢复成功/)
      daemon=null
    }}
    await until(()=>{
      assert.ok(c.exitCode==null && !c.signalCode,error)
      const current=store.services().daemon?.owner
      return current && current!==last
    },7000)
    return daemon
  }
  const startNode=async()=>{
    listener=await startListener(f)
    return listener
  }
  t.after(async()=>{
    writeFileSync(join(f.space.root,'finish-a'),'')
    writeFileSync(join(f.space.root,'finish-b'),'')
    try { await daemon?.close() }
    finally {
      await listener?.close()
      store.close()
      f.close()
    }
  })
  const node=await startNode()
  const {runner,runnerId,agentVersion,root,ssh}=f.space
  const result=run(['space','add','remote',root,'--ssh',ssh,'--runner',runner,'--runner-id',runnerId,
    '--agent-version',agentVersion,'--agent','codex','--resource','shared'])
  assert.equal(result.transport,'runner')
  assert.equal(result.runnerId,runnerId)
  for(const id of ['mirror','independent']) {
    const path=join(f.base,id)
    mkdirSync(path)
    run(['space','add',id,path,'--agent','echo',...(id==='mirror'?['--resource','shared']:[])])
  }
  const remote=new RunnerStore(f.home)
  t.after(()=>remote.close())
  return {f,store,node,remote,run,startNode,startClient}
}

test('CLI、本机 daemon 与节点服务先后 SIGKILL，独立进程离线交付，重启只补未确认序号', {timeout:40000},async t=>{
  const {f,store,node,remote,run,startNode,startClient}=await isolated(t)
  assert.match(run(['runner','probe','remote','--run'],1),/不支持额外执行选项/)
  assert.equal(store.one('SELECT count(*) AS n FROM runner_checks').n,0)
  const checked=run(['runner','probe','remote'])
  assert.equal(checked.report.capabilities.toolEvents,true)
  assert.equal(checked.report.instance,f.policy.instance)
  assert.match(run(['ask','指令','--runner','extra'],1),/登记/)
  const prompt='中断恢复测试'
  const preview=run(['preview','remote',prompt])
  assert.ok(preview.runnerCheck.checked)
  assert.equal(preview.destination.runnerId,f.policy.instance)
  const a=run(['ask',prompt,'--space','remote','--run','--stamp',preview.stamp])
  assert.match(run(['ask',prompt,'--space','remote','--run','--stamp',preview.stamp],1),/确认已处理/)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
  const b=run(['ask','同一资源','--space','mirror','--run'])
  const c=run(['ask','独立工作','--space','independent','--run'])
  const daemon=await startClient()
  const local=()=>store.one('SELECT * FROM runner_runs WHERE job=?',a.id)
  await until(()=>local()?.cursor>=2,9500)
  assert.equal(f.launched().length,1)
  const page=run(['events',String(a.id)])
  assert.equal(page.runner.cursor,2)
  assert.equal(page.lastSeq,4)
  await daemon.close('SIGKILL')
  await node.close('SIGKILL')
  // Both listeners are down. Only the detached supervisor can observe exit.
  writeFileSync(join(f.space.root,'finish-a'),'')
  await until(()=>remote.one('SELECT phase FROM runs').phase==='stopped')
  const old=local()
  await startClient()
  await until(()=>store.job(c.id).status==='succeeded',9000)
  assert.equal(store.job(a.id).status,'unverified')
  assert.equal(store.job(b.id).status,'queued')
  const held=run(['monitor']).unverified[0]
  assert.equal(held.runner.cursor,2)
  assert.ok(held.runner.reason)
  assert.equal(held.runner.instance,f.policy.instance)
  const again=await startNode()
  assert.notEqual(again.hello.boot,node.hello.boot)
  await until(()=>store.job(a.id).status==='succeeded' && store.job(b.id).status==='succeeded',13000)
  await until(()=>local().acked===local().high,5000)
  const detail=run(['job',String(a.id)])
  assert.equal(detail.runner.runId,old.run_id)
  assert.equal(detail.runner.boot,again.hello.boot)
  assert.equal(detail.runner.proof.outcome,'succeeded')
  assert.equal(detail.runner.cursor,detail.runner.acked)
  assert.equal(detail.feedback,null)
  assert.equal(detail.result,'离线恢复成功')
  const after=run(['events',String(a.id),'--after',String(page.lastSeq)])
  assert.deepEqual(after.events.filter(e=>e.remoteSeq).map(e=>e.remoteSeq),[3,4,5])
  assert.equal(after.events.at(-1).type,'run_completed')
  assert.equal(f.launched().length,1)
  assert.equal(store.one('SELECT count(*) n FROM notes WHERE job=?',a.id).n,1)
  assert.equal(store.one("SELECT count(*) n FROM events WHERE job=? AND kind='success'",a.id).n,1)
  assert.equal(remote.one('SELECT ack FROM runs').ack,5)
})

test('节点先崩溃，再重启本机，离线取消持久化，收到监督进程证据后才能释放', {timeout:40000},async t=>{
  const {f,store,node,remote,run,startNode,startClient}=await isolated(t)
  const {id}=run(['ask','第二次执行','--space','remote','--run'])
  const first=await startClient()
  await until(()=>f.launched().length,8000)
  await node.close('SIGKILL')
  await until(()=>store.job(id).status==='unverified',6500)
  const intent=run(['cancel',String(id)])
  assert.equal(intent.stop,1)
  assert.equal(run(['job',String(id)]).runner.cancelAck,null)
  await first.close('SIGKILL')
  await startNode()
  await startClient()
  await until(()=>store.job(id).status==='cancelled',10000)
  const result=run(['job',String(id)])
  assert.ok(result.runner.cancelAck)
  assert.equal(result.runner.proof.groupStopped,true)
  assert.equal(result.runner.proof.outcome,'cancelled')
  assert.equal(result.dispatch.basis,'runner_exit')
  assert.equal(result.result,'')
  assert.equal(f.launched().length,1)
  assert.equal(remote.used(),0)
  assert.equal(store.one('SELECT count(*) n FROM notes').n,0)
})

test('本机崩溃后配置损坏仍可启动后台取回原结果，修复配置前不派发新任务',{timeout:30000},async t=>{
  const {f,store,run,startClient}=await isolated(t)
  const a=run(['ask','配置损坏恢复','--space','remote','--run'])
  const b=run(['ask','未发送工作','--space','independent','--run'])
  const first=await startClient()
  await until(()=>f.launched().length,8000)
  await first.close('SIGKILL')
  const path=join(store.home,'config.json')
  const config=readFileSync(path)
  writeFileSync(path,'invalid private-config')
  writeFileSync(join(f.space.root,'finish-a'),'')
  await startClient()
  await until(()=>store.job(a.id).status==='succeeded',8000)
  const load=run(['monitor'])
  assert.ok(load.blocked && load.online)
  assert.equal(store.job(b.id).status,'queued')
  assert.doesNotMatch(JSON.stringify(load),/private-config/)
  assert.equal(run(['job',String(a.id)]).dispatch.basis,'runner_exit')
  writeFileSync(path,config)
  await until(()=>store.job(b.id).status==='succeeded',7000)
  assert.equal(f.launched().length,1)
})
