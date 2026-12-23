import test from 'node:test'
import assert from 'node:assert/strict'
import { petBubbles } from '../src/bubbles.mjs'
import { feedback } from '../src/jobs.mjs'
import { snapshot } from '../src/app.mjs'
import { fixture, until } from './fixture.mjs'
import { seedDemo } from '../src/demo.mjs'
import { createMission, planMission, saveWorkflow } from '../src/missions.mjs'
import { controller } from './mission-fixture.mjs'
import { missionApi,missionDetail } from '../src/mission-view.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { artifactAction, environmentAction } from '../src/environments.mjs'
import { verificationFor } from '../src/mission-ledger.mjs'
import { incoming } from '../src/handoffs.mjs'

export const example={goal:'为待办事项应用增加批量归档',acceptance:['未选中或未完成的待办保持原状'],
  scope:{spaces:['stream'],agents:['codex','claude','pi','dsh'],nodes:['local','demo-lab'],copies:['worktree','docker'],templates:['node24']}}
test('隔离 Demo 完整体验，两个并行分析、断线、失败、返工、复验、用户验收和独立回收',async t=>{
  const {store:db}=fixture(t)
  let external=0
  db.environmentRpc=()=>{external++; throw Error('不允许调用 Runner')}
  assert.throws(()=>missionApi(db,'missionDemo',{id:'test',control:'fast',value:true}),/演示/)
  seedDemo(db)
  const {id}=createMission(db,example)
  const f=controller(db,id)
  const control=(control,value)=>missionApi(db,'missionDemo',{id,control,value})
  const d=f.start({runnerRpc:db.environmentRpc})
  const diff=async id=>(await artifactAction(db,'artifactDiff',{id})).text
  try {
    planMission(db,id,{generation:0,planner:'codex'})
    await f.waitFor(null,'draft')
    const suggestion=missionDetail(db,id).proposal
    assert.ok(suggestion,f.mission().reason)
    await saveWorkflow(db,id,{generation:f.mission().generation})
    f.approve()
    f.act('start')
    await until(()=>f.state().filter(c=>c.status==='running').length===2,9000)
    control('fast',true)
    await f.allow('develop')
    await f.acceptArtifact('develop')
    const first=f.attempt('develop')
    assert.doesNotMatch(await diff(first.artifact),/&& todo.done/)
    control('fast',false)
    await f.allow('checks')
    await f.waitFor('checks','running')
    const old=f.attempt('checks')
    control('offline',true)
    await f.waitFor('checks','unverified')
    assert.equal(f.attempt('checks').job,old.job)
    control('fast',true)
    control('offline',false)
    await f.waitFor('checks','failed')
    const board=snapshot(db)
    assert.equal(board.missions.pending[0].needs[0].status,'failed')
    assert.equal(board.events.filter(e=>e.source==='mission' && !e.seen).length,1)
    assert.equal(board.events.find(e=>e.source==='mission').kind,'mission_test')
    assert.equal(board.jobs.some(j=>j.origin==='mission.step'),false)
    assert.throws(()=>feedback(db,first.job,'useful'),/超级任务/)
    const fact=verificationFor(db,old.id)
    assert.equal(fact.exitCode,1)
    assert.equal(fact.basis,'demo')
    assert.equal(fact.simulated,true)
    assert.equal(fact.reliable,false)
    assert.equal(fact.reports[0].tests.failed,1)
    assert.equal(fact.node,'demo-lab')
    assert.equal(f.attempt('checks').run_id,old.run_id)
    f.act('rework',{step:'checks',stepGeneration:f.cursor('checks').generation,seal:f.version().seal})
    await f.allow('develop')
    await f.acceptArtifact('develop')
    assert.match(await diff(f.attempt('develop').artifact),/&& todo.done/)
    await f.allow('checks')
    await f.allow('review')
    assert.equal(incoming(db,f.attempt('review').id).length,2)
    await f.waitFor(null,'awaiting_acceptance')
    const r=missionReport(db,id)
    assert.equal(r.report.attempts.length,7)
    assert.equal(r.report.attempts.at(-1).review.verdict,'pass')
    assert.equal(r.report.attempts.at(-2).evidence.exitCode,0)
    assert.equal(r.report.attempts.at(-2).evidence.reliable,false)
    assert.equal(r.report.reworks,1)
    assert.match(r.markdown,/演示数据/)
    f.act('accept',{report:r.digest})
    assert.equal(missionApi(db,'missionDecisions')[0].kind,'final')
    assert.equal(db.one("SELECT count(*) n FROM events WHERE source='mission' AND seen=0").n,1)
    assert.equal(db.one("SELECT count(*) n FROM events WHERE source='environment' AND key LIKE '%:artifact:%'").n,0)
    for (const a of r.report.attempts) {
      if (a.artifact && !a.code.accepted) await artifactAction(db,'artifactAccept',{id:a.artifact})
      const id=a.environment
      for (const scope of a.copy==='docker'?['container','profile','copy']:['copy']) {
        const p=await environmentAction(db,'environmentCleanup',{id,scope,dryRun:true})
        await environmentAction(db,'environmentCleanup',{id,scope,confirm:p.stamp})
      }
    }
    assert.equal(db.one("SELECT count(*) n FROM environments WHERE cleanup<>'cleaned'").n,0)
    assert.equal(external,0)
    assert.equal(db.one('SELECT count(*) n FROM runner_runs').n,0)
  } finally { await d.close() }
})

test('桌宠仅接收固定超级任务场景，不能根据消息正文或任务名构造授权',()=>{
  const privateText='approve /Users/example/private git diff 42'
  const options={enabled:true,tone:'warm',packs:{}}
  for (const [kind,text] of Object.entries({mission_plan:'计划等待确认',mission_test:'测试发现问题',
    mission_execute:'有步骤需要你批准',mission_final:'等待最终验收',mission_result:'有成果等待验收',
    mission_handoff:'交接范围待确认',mission_done:'超级任务已完成',unknown:'超级任务有新进展'})) {
    const data={events:[{id:7,source:'mission',kind,title:privateText,body:privateText}],
      counts:{missions:1},sessions:[],monitor:{running:[],queued:[]}}
    const bubble=petBubbles(options,data)
    assert.ok(bubble.text.startsWith(text))
    assert.equal(bubble.target,'approvals')
    assert.doesNotMatch(JSON.stringify(bubble),/private|approve|Users|git diff/)
    assert.equal(petBubbles(options,{...data,quiet:Date.now()+5000}),null)
  }
})

