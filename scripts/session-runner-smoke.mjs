// Exercise the normal controller, durable receipt, node authorization and
// second native turn. Only transports provided by the isolated fixtures run.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { Store } from '../src/store.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { saveConfig } from '../src/settings.mjs'
import { newSession, sendMessage, sessionDetail, answerRequest } from '../src/sessions.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { runnerRpc } from '../src/runner-client.mjs'
import { until } from '../test/fixture.mjs'

export async function runnerSessionSmoke(f,place,spawnChild,{input='ask',answer='accept',follow='第二轮',
  final='收到 第二轮',permission=true,checkAfter}={}) {
  const store=new Store(join(f.base,'session-controller'))
  let daemon
  try {
    saveConfig(store,{timeoutSeconds:45})
    saveSpace(store,place)
    const rpc=(where,msg,opts)=>runnerRpc(where,msg,{...opts,spawnChild})
    daemon=startDaemon(store,{headless:true,pollMs:60,runnerRpc:rpc})
    const {id}=newSession(store,{space:place.id,text:input})
    const wait=async status=>until(()=>{
      const d=sessionDetail(store,{id})
      if (d.status==='failed') throw new Error(d.error)
      if (d.status==='disconnected') throw new Error('未能核实执行 · '+d.turns.at(-1).error)
      return d.status===status && d
    },50000)
    if(permission) {
      const before=await wait('waiting_approval')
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
    await checkAfter?.({store,id,wait})
  } finally {
    await daemon?.close()
    store.close()
  }
}
