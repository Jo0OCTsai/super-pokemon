// The only substitution below the desktop is the loopback model endpoint.
// The wrapper runs the real installed Codex under the same network policy as
// smoke-agents. Both the controller home and the native profile are private.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Store } from '../src/store.mjs'
import { root, which } from '../src/common.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { sessionDetail } from '../src/sessions.mjs'
import { quote } from '../src/transport.mjs'
import { until } from '../test/fixture.mjs'
import { git } from '../test/environment-fixture.mjs'
import { perform } from '../src/app.mjs'
import { buildNative } from './build-native.mjs'

export async function sessionWorkbench({temp,env,policy,answer,sentinel,isolated=false,once=false,input}) {
  const testDir=process.env.SPM_UI_SCREEN_DIR || join(root,'.build','screens')
  const binary=once?null:buildNative()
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
    store.set('nickname',isolated?'原生副本会话测试':'原生会话测试')
    let status
    if (isolated) {
      git(project,'init','-q','-b','main')
      writeFileSync(join(project,'login.md'),'initial\n')
      git(project,'add','.')
      git(project,'commit','-qm','Initial')
      writeFileSync(join(project,'login.md'),'draft\n')
      writeFileSync(join(project,'codex-write.md'),'untracked\n')
      status=git(project,'status','--porcelain')
    }
    saveSpace(store,{id:'login',root:project,label:'回环验证 · 临时项目',agent:'codex',mode:'work'})
    if (once) {
      const opts={space:'login',agent:'codex',mode:'worktree'}
      const preview=await perform(store,'environmentPreview',opts)
      const environment=await perform(store,'environmentCreate',{...opts,stamp:preview.stamp})
      const request={space:opts.space,agent:opts.agent,prompt:input,environment:environment.id,direct:true}
      const job=perform(store,'dispatch',{...request,stamp:perform(store,'context',request).stamp})
      app=startDaemon(store,{headless:true,pollMs:90})
      await until(()=>{
        const j=store.job(job.id)
        if (!['queued','running','succeeded'].includes(j.status)) throw new Error(j.status+' '+j.error+' '+j.reason)
        return perform(store,'artifacts').length
      },22000)
      await verify(store,project,status,sentinel)
      return
    }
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
    if (isolated) {
      perform(store,'changeSession',{id:data.id,action:'archive'})
      await verify(store,project,status,sentinel,data)
    } else assert.equal(readFileSync(join(project,'codex-write.md'),'utf8').trim(),sentinel)
    assert.ok(!JSON.stringify(data).includes(sentinel),'补丁内容不进入会话投影')
  } finally {
    await app?.close()
    store?.close()
    reset(saved)
  }
}

async function verify(store,project,before,sentinel,session) {
  const [e]=perform(store,'environments')
  const call=(action,data={})=>perform(store,action,data)
  const {id}=e
  const {resources}=await call('environmentDetail',{id})
  if (session) assert.equal(readFileSync(join(resources.work,'codex-write.md'),'utf8').trim(),sentinel)
  else assert.equal(existsSync(join(resources.work,'codex-write.md')),false,'CLI 不能静默允许交互请求')
  assert.equal(readFileSync(join(resources.work,'login.md'),'utf8'),'initial\n')
  assert.equal(readFileSync(join(project,'login.md'),'utf8'),'draft\n')
  assert.equal(readFileSync(join(project,'codex-write.md'),'utf8'),'untracked\n')
  assert.equal(git(project,'status','--porcelain'),before)
  const artifacts=call('artifacts',{environment:id})
  assert.equal(artifacts.length,session?2:1)
  if (session) {
    assert.equal(artifacts[0].summary.views.turn.files,0)
    assert.equal(artifacts[0].session,session.id)
    assert.equal(artifacts[0].turn,session.turns[1].id)
  }
  const artifact=artifacts[0].id
  const diff=await call('artifactDiff',{id:artifact})
  if (session) {
    assert.ok(diff.text.includes(sentinel))
    const result=await call('artifactExport',{id:artifact})
    assert.equal(readFileSync(result.path,'utf8'),diff.text)
    assert.equal(result.sha256,artifacts[0].summary.views.cumulative.sha256)
  } else {
    assert.equal(diff.text,'')
    assert.equal(artifacts[0].summary.views.cumulative.files,0)
  }
  for (const a of artifacts) await call('artifactAccept',{id:a.id})
  const p=await call('environmentCleanup',{id,dryRun:true})
  await call('environmentCleanup',{id,confirm:p.stamp})
  assert.equal(existsSync(resources.work),false)
  assert.equal(git(project,'status','--porcelain'),before)
  assert.deepEqual(await call('artifactDiff',{id:artifact}),diff)
}
