// The only substitution below the desktop is the loopback model endpoint.
// The wrapper runs the real installed Codex under the same network policy as
// smoke-agents. Both the controller home and the native profile are private.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Store } from '../src/store.mjs'
import { root, which } from '../src/common.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { sessionDetail } from '../src/sessions.mjs'
import { quote } from '../src/transport.mjs'
import { buildNative } from './build-native.mjs'

export async function sessionWorkbench({temp,env,policy,answer,sentinel}) {
  const testDir=process.env.SPM_UI_SCREEN_DIR || join(root,'.build','screens')
  const binary=buildNative()
  const project=join(temp,'login-api')
  const bin=join(temp,'bin')
  for (const path of [bin,project,testDir]) mkdirSync(path,{recursive:true})
  const wrapper=join(bin,'codex')
  const cli=which('codex')
  writeFileSync(wrapper,'#!/bin/sh\nexec /usr/bin/sandbox-exec -p '+quote(policy)+' '+quote(cli)+' "$@"\n',{mode:0o700})
  const saved={...process.env}
  const reset=values=>{
    for (const k of Object.keys(process.env)) delete process.env[k]
    Object.assign(process.env,values)
  }
  let store,app
  try {
    reset({...env,PATH:bin+':'+env.PATH})
    delete process.env.SUPER_POKEMON_WORKER
    assert.equal(which('codex'),wrapper)
    store=new Store(join(temp,'workbench'))
    store.set('nickname','原生会话测试')
    saveSpace(store,{id:'login',root:project,label:'回环验证 · 临时项目',agent:'codex',mode:'work'})
    app=startDaemon(store,{binary,show:true,testDir,pollMs:120})
    assert.equal(await app.done,0,'工作台与真实 Codex 集成')
    const data=sessionDetail(store,store.one('SELECT id FROM managed_sessions'))
    assert.ok(data.nativeId && data.nativeId!==data.id && !data.simulated)
    assert.equal(data.turns.length,2)
    const [a,b]=data.turns
    assert.ok(a.runId && b.runId && a.runId!==b.runId)
    assert.equal(a.requests.length,1)
    assert.equal(a.requests[0].decision,'allow')
    assert.ok(['written','resolved'].includes(a.requests[0].deliveryStatus))
    assert.ok(a.events.some(e=>e.type==='file_changed' && e.metadata.path==='codex-write.md'))
    assert.equal(a.messages.at(-1).body,answer)
    assert.equal(b.status,'succeeded')
    assert.equal(readFileSync(join(project,'codex-write.md'),'utf8').trim(),sentinel)
    assert.ok(!JSON.stringify(data).includes(sentinel),'补丁内容不进入会话投影')
  } finally {
    await app?.close()
    store?.close()
    reset(saved)
  }
}
