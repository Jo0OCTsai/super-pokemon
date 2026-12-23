// Two actual resident CLI requests coexist. Only this private fixture decides
// their prearranged approvals. The real workbench always waits for the user.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { environmentRow } from '../src/environment-ledger.mjs'
import { perform } from '../src/app.mjs'
import { createMission, saveWorkflow } from '../src/missions.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { templateWorkflow } from '../src/workflow-templates.mjs'
import { requestList, answerRequest } from '../src/sessions.mjs'
import { until } from '../test/fixture.mjs'
import { git } from '../test/environment-fixture.mjs'
import { controller, spec } from '../test/mission-fixture.mjs'

export async function compareAgents({db,root,input,name,contentFor,reviewRoot}) {
  const m=createMission(db,{...spec,title:'实机并行方案',goal:input,acceptance:['候选说明符合随机摘要']})
  const plan=templateWorkflow(db,'compare',m.spec)
  const pair=plan.steps.filter(s=>s.kind==='implementation')
  assert.deepEqual(pair.map(s=>s.agent),['codex','claude'])
  for (const s of pair) s.interactive=true
  const f=controller(db,m.id)
  await saveWorkflow(db,m.id,{generation:0,workflow:plan})
  const prepared=id=>environmentRow(db,f.attempt(id).environment)
  reviewRoot(()=>prepared('option2').resources.work)
  f.approve()
  f.act('start')
  const daemon=f.start({pollMs:60})
  try {
    const questions=await until(()=>{
      const list=requestList(db).filter(q=>q.valid)
      for (const s of pair) {
        const state=f.cursor(s.id)
        if (['failed','blocked','unverified','awaiting_artifact'].includes(state.status)) throw Error(s.id+' '+state.status+' '+state.reason)
      }
      return list.length===2 && list
    },60000)
    const paths=pair.map(s=>join(prepared(s.id).resources.work,name))
    assert.notEqual(...paths)
    assert.equal(questions.length,2)
    assert.notEqual(questions[0].sessionId,questions[1].sessionId)
    assert.equal(db.one("SELECT count(*) n FROM jobs WHERE status='running'").n,2)
    assert.equal(prepared('option1').resources.baseline,prepared('option2').resources.baseline)
    for (const [i,s] of pair.entries()) {
      const a=f.attempt(s.id)
      const q=questions.find(item=>item.agent===s.agent)
      assert.equal(q.sessionId,a.session)
      assert.equal(q.environment,a.environment)
      assert.deepEqual(q.options,['allow','deny'])
      assert.ok(!existsSync(paths[i]))
      answerRequest(db,{id:q.id,decision:'allow'})
      await f.waitFor(s.id,'awaiting_artifact',45000)
      assert.equal(readFileSync(paths[i],'utf8').trim(),contentFor(s.agent))
      if (!i) {
        assert.ok(!existsSync(paths[1]))
        assert.ok(requestList(db).some(item=>item.valid && item.agent==='claude'))
      }
      assert.equal(readFileSync(join(root,name),'utf8'),'untracked\n')
    }
    await Promise.all(pair.map(s=>f.acceptArtifact(s.id)))
    await Promise.all(['check1','check2'].map(f.allow))
    await f.waitFor('choose','awaiting_decision',45000)
    const [g]=perform(db,'mission',{id:m.id}).comparison.groups
    assert.equal(g.decision,null)
    assert.equal(g.revision,git(root,'rev-parse','HEAD'))
    assert.deepEqual(g.options.map(o=>o.test.exit),[0,1])
    assert.deepEqual(g.options.map(o=>o.test.passed),[true,false])
    const ids=new Set()
    for (const [i,o] of g.options.entries()) {
      assert.equal(o.test.tree,o.tree)
      const a=f.attempt(o.id)
      assert.equal(o.finished,db.one('SELECT released FROM job_dispatch WHERE job=?',a.job).released)
      assert.ok(o.finished>=o.started)
      if (o.usage) assert.ok(Object.entries(o.usage).every(([,value])=>Number.isSafeInteger(value) && value>=0))
      const env=prepared('check'+(i+1))
      ids.add(env.id)
      ids.add(o.environment)
      assert.equal(readFileSync(join(env.resources.work,name),'utf8').trim(),contentFor(o.agent))
    }
    assert.equal(ids.size,4)
    assert.notEqual(g.options[0].tree,g.options[1].tree)
    assert.notEqual(g.options[0].artifact,g.options[1].artifact)
    f.act('decide',{step:'choose',choice:'option1',stepGeneration:f.cursor('choose').generation,seal:f.version().seal})
    await f.waitFor(null,'awaiting_acceptance')
    const {report,digest}=missionReport(db,m.id)
    assert.equal(report.comparison.groups[0].decision,'option1')
    assert.ok(report.risks.some(s=>s.includes('未通过')))
    f.act('accept',{report:digest})
    const [kept,released]=g.options.map(o=>o.environment)
    await perform(db,'environmentRetain',{id:kept,retain:true})
    await perform(db,'changeSession',{id:f.attempt('option2').session,action:'archive'})
    const preview=await perform(db,'environmentCleanup',{id:released,dryRun:true})
    await perform(db,'environmentCleanup',{id:released,confirm:preview.stamp})
    assert.equal(environmentRow(db,released).cleanup,'cleaned')
    assert.equal(environmentRow(db,kept).retained,1)
    assert.equal(readFileSync(paths[0],'utf8').trim(),contentFor('codex'))
    assert.ok(!existsSync(paths[1]))
    assert.equal(git(root,'status','--porcelain'),'?? '+name)
    assert.equal(readFileSync(join(root,name),'utf8'),'untracked\n')
    console.log(JSON.stringify({revision:g.revision,copies:ids.size,agents:db.many('SELECT agent,version FROM managed_sessions'),
      options:g.options.map(o=>({agent:o.agent,tree:o.tree,exit:o.test.exit,usage:o.usage})),choice:'option1',unchanged:true}))
  } finally {await daemon.close()}
}
