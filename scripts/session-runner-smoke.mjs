// Exercise the normal controller, durable receipt, node authorization and
// second native turn. Only transports provided by the isolated fixtures run.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { perform } from '../src/app.mjs'
import { Store } from '../src/store.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { saveConfig } from '../src/settings.mjs'
import { newSession, sendMessage, sessionDetail, answerRequest, changeSession } from '../src/sessions.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { runnerRpc } from '../src/runner-client.mjs'
import { until } from '../test/fixture.mjs'

// Prove real overlap using two outstanding native requests as a barrier.
// The loopback service asks both CLIs for a different edit to one filename.
export async function parallelSessionSmoke(f,{prepare,checkAfter,input,answer,contentFor,name}) {
  const store=new Store(join(f.base,'parallel-controller'))
  const rpc=(place,msg,opts)=>runnerRpc(place,msg,{...opts,spawnChild:f.spawnChild})
  const threads=[]
  let daemon
  try {
    saveConfig(store,{parallel:2,timeoutSeconds:60})
    saveSpace(store,f.space)
    store.environmentRpc=rpc
    for (const owner of ['codex','claude']) {
      const environment=await prepare(store,owner)
      const record=await perform(store,'environmentDetail',{id:environment})
      threads.push({owner,environment,path:join(record.resources.work,name),baseline:record.baseline})
    }
    const [left,right]=threads
    assert.match(left.baseline,/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/)
    assert.equal(left.baseline,right.baseline)
    assert.notEqual(left.path,right.path)
    daemon=startDaemon(store,{headless:true,pollMs:60,runnerRpc:rpc})
    for (const row of threads) {
      row.id=newSession(store,{space:f.space.id,agent:row.owner,environment:row.environment,text:input}).id
      row.detail=()=>sessionDetail(store,{id:row.id})
      row.wait=(status,count)=>until(()=>{
        const d=row.detail()
        if (d.status==='failed') throw new Error(row.owner+' '+d.error)
        return d.status===status && d.turns.length===count && d
      },45000)
    }
    const pending=await Promise.all(threads.map(row=>row.wait('waiting_approval',1)))
    assert.notEqual(pending[0].requestId,pending[1].requestId)
    for (const [i,row] of threads.entries()) {
      const request=pending[i].turns[0].requests[0]
      assert.equal(request.environment,row.environment)
      assert.deepEqual(request.options,['allow','deny'])
      assert.ok(!existsSync(row.path))
      assert.equal(row.detail().status,'waiting_approval')
    }
    for (const [i,row] of threads.entries()) {
      answerRequest(store,{id:pending[i].requestId,decision:'allow'})
      const first=await row.wait('idle',1)
      assert.ok(first.nativeId)
      row.nativeId=first.nativeId
      assert.equal(first.turns[0].messages.at(-1).body,answer)
      assert.equal(readFileSync(row.path,'utf8').trim(),contentFor(row.owner))
      if (i===0) {
        assert.equal(right.detail().status,'waiting_approval')
        assert.ok(!existsSync(right.path))
      }
      assert.equal(readFileSync(join(f.space.root,name),'utf8'),'not tracked')
    }
    assert.notEqual(left.nativeId,right.nativeId)
    console.log('✓ 两个真实 CLI 同时等待原生审批，逐个批准后相同路径对应不同内容，源文件与另一份工作树均受保护')
    for (const row of threads) sendMessage(store,{id:row.id,text:'回环后续问题'})
    for (const [i,row] of threads.entries()) {
      const second=await row.wait('idle',2)
      assert.equal(second.nativeId,row.nativeId)
      assert.equal(second.turns[1].messages.at(-1).body,answer)
      await checkAfter({store,...row,remaining:2-i})
    }
    const runs=store.many('SELECT proof FROM runner_runs')
    assert.equal(runs.length,4)
    assert.ok(runs.every(row=>{
      const proof=JSON.parse(row.proof)
      return proof.kind==='process_group' && proof.outcome==='succeeded'
    }))
  } finally {
    for (const row of threads) {
      if (!row.id) continue
      try { changeSession(store,{id:row.id,action:'interrupt'}) } catch { /* already stopped */ }
    }
    await daemon?.close()
    store.close()
  }
}

export async function runnerSessionSmoke(f,place,spawnChild,{input='ask',answer='accept',follow='第二轮',
  final='收到 第二轮',permission=true,prepare,checkAfter}={}) {
  const store=new Store(join(f.base,'session-controller'))
  let daemon
  try {
    saveConfig(store,{timeoutSeconds:45})
    saveSpace(store,place)
    const rpc=(where,msg,opts)=>runnerRpc(where,msg,{...opts,spawnChild})
    store.environmentRpc=rpc
    const environment=await prepare?.(store)
    daemon=startDaemon(store,{headless:true,pollMs:60,runnerRpc:rpc})
    const {id}=newSession(store,{space:place.id,text:input,environment})
    const wait=async status=>until(()=>{
      const d=sessionDetail(store,{id})
      if (d.status==='failed') throw new Error(d.error)
      if (d.status==='disconnected') throw new Error('未能核实执行 · '+d.turns.at(-1).error)
      return d.status===status && d
    },50000)
    if(permission) {
      const before=await wait('waiting_approval')
      if (environment) assert.equal(before.turns[0].requests[0].environment,environment)
      assert.deepEqual(before.turns[0].requests[0].options,['allow','deny'])
      answerRequest(store,{id:before.requestId,decision:'allow'})
    }
    const first=await wait('idle')
    assert.equal(first.turns[0].messages.at(-1).body,answer)
    assert.ok(first.nativeId && first.nativeId!==id)
    sendMessage(store,{id,text:follow})
    const second=await wait('idle')
    assert.equal(second.nativeId,first.nativeId)
    assert.equal(second.turns.length,2)
    assert.equal(second.turns[1].messages.at(-1).body,final)
    const rows=store.many('SELECT proof,session_revision FROM runner_runs')
    assert.equal(rows.length,2)
    for(const row of rows) {
      const proof=JSON.parse(row.proof)
      assert.equal(proof.kind,place.container?'container_group':'process_group')
      assert.equal(proof.outcome,'succeeded')
      assert.ok(row.session_revision>=3)
    }
    await checkAfter?.({store,id,wait,environment})
  } finally {
    await daemon?.close()
    store.close()
  }
}
