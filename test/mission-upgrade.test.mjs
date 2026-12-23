import test from 'node:test'
import assert from 'node:assert/strict'
import { project } from './environment-fixture.mjs'
import { asV7, until } from './fixture.mjs'
import { installHarness, logAt } from './session-harness.mjs'
import { Store } from '../src/store.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { answerRequest, newSession, sessionDetail } from '../src/sessions.mjs'
import { Planner, requestPlan, getPlan } from '../src/plans.mjs'
import { WorkflowEngine } from '../src/workflow-engine.mjs'

test('控制库 v7 → v8，保留独立工作树、成果、历史会话、原生审批和逐项确认的旧分工',async t=>{
  const {store:db,home,root}=project(t)
  const old={...process.env}
  const opts={mode:'worktree',agent:'codex',space:'api'}
  const preview=await perform(db,'environmentPreview',opts)
  const env=await perform(db,'environmentCreate',{...opts,stamp:preview.stamp})
  installHarness(root,'codex')
  process.env.PATH=root+':'+old.PATH
  process.env.HOME=root
  let daemon,upgraded,engine
  try {
    const plan=requestPlan(db,{planner:'pi',spaces:['api'],goal:'旧分工保持人工确认'})
    const planner=new Planner(db,async()=>JSON.stringify({steps:[
      {space:'api',why:'实现',prompt:'开启登录',acceptance:'返回成功'},
      {space:'api',why:'验证',prompt:'验证开关',acceptance:'核对结果',after:1},
    ]}))
    planner.tick()
    await planner.current.task
    await planner.close()
    daemon=startDaemon(db,{headless:true,pollMs:30})
    const {id}=newSession(db,{space:'api',environment:env.id,text:'ask'})
    const session=()=>sessionDetail(db,{id})
    const request=await until(()=>session().requestId,10000)
    answerRequest(db,{id:request,decision:'allow'})
    const artifact=await until(()=>perform(db,'artifacts')[0],12000)
    await perform(db,'artifactAccept',{id:artifact.id})
    await daemon.close()
    daemon=null
    const calls=logAt(env.resources.work)
    const history=store=>['jobs','job_dispatch','execution_runs','plans','plan_items','managed_sessions','session_turns',
      'session_messages','session_requests','artifacts','environments','environment_operations'].map(table=>{
      const rows=store.many('SELECT * FROM '+table+' ORDER BY rowid')
      assert.ok(rows.length,table)
      return rows
    })
    const original=history(db)
    asV7(db)
    assert.equal(db.one('PRAGMA user_version').user_version,7)
    upgraded=new Store(home)
    assert.equal(upgraded.one('PRAGMA user_version').user_version,8)
    assert.equal(upgraded.one('PRAGMA foreign_key_check'),undefined)
    assert.deepEqual(history(upgraded),original)
    assert.deepEqual(getPlan(upgraded,plan.id).steps.map(s=>s.status),['proposed','proposed'])
    assert.equal(perform(upgraded,'approval',{id:request}).decision,'allow')
    assert.equal(perform(upgraded,'artifacts')[0].id,artifact.id)
    assert.ok(perform(upgraded,'artifacts')[0].accepted)
    assert.equal(snapshot(upgraded).plans.length,1)
    assert.deepEqual(snapshot(upgraded).missions.items,[])
    engine=new WorkflowEngine(upgraded)
    engine.tick()
    engine.tick()
    assert.deepEqual(history(upgraded),original)
    assert.deepEqual(logAt(env.resources.work),calls)
    assert.equal(upgraded.one('SELECT count(*) n FROM effect_queue').n,0)
  } finally {
    await daemon?.close()
    await engine?.close()
    upgraded?.close()
    process.env.HOME=old.HOME
    process.env.PATH=old.PATH
  }
})

