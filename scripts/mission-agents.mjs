// A real pair of installed CLI protocols. Only this isolated test driver
// answers the expected file request. Production never answers one for a user.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { which } from '../src/common.mjs'
import { Store } from '../src/store.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { quote } from '../src/transport.mjs'
import { requestList, answerRequest } from '../src/sessions.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { createMission, saveWorkflow, planMission } from '../src/missions.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { until } from '../test/fixture.mjs'
import { git } from '../test/environment-fixture.mjs'
import { controller, spec, workflow } from '../test/mission-fixture.mjs'

export async function runMissionFixture({temp,env,policy,input,sentinel,reviewRoot,mixed,comparing,repairing,contentFor,propose}) {
  const root=join(temp,'api')
  const path=join(temp,'cli')
  mkdirSync(root)
  mkdirSync(path)
  const reset=values=>{
    for (const k of Object.keys(process.env)) delete process.env[k]
    Object.assign(process.env,values)
  }
  const saved={...process.env}
  const lab=mixed && (await import('./docker-lab.mjs')).dockerLab()
  let db,daemon,remote
  try {
    for (const id of ['codex','claude']) {
      const tool=which(id)
      assert.ok(tool)
      writeFileSync(join(path,id),'#!/bin/sh\nexec /usr/bin/sandbox-exec -p '+quote(policy)+' '+quote(tool)+' "$@"\n',{mode:0o700})
    }
    reset({...env,PATH:path+':'+env.PATH})
    delete process.env.SUPER_POKEMON_WORKER
    for (const id of ['codex','claude']) assert.equal(which(id),join(path,id))
    db=new Store(join(temp,'controller'))
    writeFileSync(join(db.home,'config.json'),JSON.stringify({parallel:2,timeoutSeconds:90,
      agents:{verify:{bin:process.execPath,args:['--test','check.test.mjs']}},
      verifications:[{agent:'verify',workspace:'api',node:'local',copy:'worktree'}]}))
    db.config=(await import('../src/common.mjs')).configAt(db.home)
    git(root,'init','-q','-b','main')
    // Use a digest. Only reading the delivered file can return the original
    // randomly generated marker from the Claude tool to the model fixture.
    const {sha}=await import('../src/environment-fs.mjs')
    const name=comparing?'login.md':'codex-write.md'
    const expected=comparing?contentFor('codex'):sentinel
    writeFileSync(join(root,'check.test.mjs'),[
      "import {readFileSync} from 'node:fs'; import assert from 'node:assert/strict'; import {createHash} from 'node:crypto'",
      "const content=readFileSync('"+name+"','utf8').trim()",
      "assert.equal(createHash('sha256').update(content).digest('hex'),'"+sha(expected)+"')",
    ].join('\n'))
    git(root,'add','.')
    git(root,'commit','-qm','temporary fixture')
    writeFileSync(join(root,name),'untracked\n')
    saveSpace(db,{id:'api',root,mode:'work',agent:'codex'})
    if (comparing) {
      const {compareAgents}=await import('./mission-compare-agents.mjs')
      return await compareAgents({db,root,input,name,contentFor,reviewRoot})
    }
    const plan=structuredClone(workflow)
    if (mixed) remote=await (await import('./mission-ssh-lab.mjs')).missionSSH({db,root,temp,plan,lab,expected:sha(sentinel)})
    const m=createMission(db,{...spec,mode:repairing?'auto':'plan',scope:remote?.scope ?? spec.scope,title:'实机 CLI 协作',goal:'新增说明并核实内容',acceptance:['文件与随机摘要一致']})
    const f=controller(db,m.id)
    // The real planner runs in a blank directory. It can propose an input
    // edge, but only the local editor can enable interaction or attachments.
    propose({title:'核实随机标记',summary:'三步分别开发、实测与核对',steps:plan.steps.map(s=>{
      const {reports,interactive,...candidate}=s
      return {...candidate,prompt:'请按验收要求完成 '+s.id}
    })})
    planMission(db,m.id,{generation:0,planner:'codex'})
    daemon=f.start({pollMs:75,runnerRpc:remote?.rpc})
    const draft=await f.waitFor(null,'draft',45000)
    assert.ok(draft.proposal,draft.reason)
    const chosen=JSON.parse(draft.proposal)
    assert.deepEqual(chosen.steps.map(s=>s.id),['dev','test','review'])
    assert.equal(db.one('SELECT count(*) n FROM environments').n,0)
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,0)
    for (const s of [chosen.steps[0],chosen.steps[2]]) {
      assert.ok(!s.interactive)
      Object.assign(s,{interactive:true,prompt:input})
    }
    if (mixed) chosen.steps[1].reports=plan.steps[1].reports
    await saveWorkflow(db,m.id,{generation:draft.generation,workflow:chosen})
    f.approve({autoRework:repairing})
    f.act('start')
    const question=await until(()=>{
      const c=f.cursor('dev')
      if (['failed','blocked','unverified'].includes(c.status)) throw Error(c.reason)
      return requestList(db).find(a=>a.valid)
    },45000)
    const dev=f.attempt('dev')
    assert.equal(question.environment,dev.environment)
    assert.equal(question.sessionId,dev.session)
    assert.equal(question.agent,'codex')
    assert.deepEqual(question.options,['allow','deny'])
    const file=join(environmentRow(db,dev.environment).resources.work,'codex-write.md')
    assert.ok(!existsSync(file))
    answerRequest(db,{id:question.id,decision:'allow'})
    await f.waitFor('dev','awaiting_artifact',45000)
    assert.equal(readFileSync(file,'utf8').trim(),repairing?'invalid-marker':sentinel)
    await f.acceptArtifact('dev')
    await f.waitFor('test','waiting_handoff',60000)
    await f.allow('test')
    if (repairing) {
      const original=f.attempt('test')
      const next=await until(()=>{
        const c=f.cursor('dev')
        if (['failed','blocked','unverified'].includes(c.status)) throw Error(c.reason)
        if (!f.mission().reworks && f.cursor('test').status==='failed') throw Error(f.cursor('test').reason)
        return requestList(db).find(a=>a.valid)
      },45000)
      const fix=f.attempt('dev')
      assert.equal(f.mission().reworks,1)
      assert.equal(next.agent,'codex')
      assert.equal(next.sessionId,dev.session)
      assert.equal(next.environment,dev.environment)
      assert.notEqual(next.id,question.id)
      assert.equal(fix.continued,1)
      assert.equal(fix.previous,dev.id)
      assert.equal(f.cursor('review').attempt,null)
      assert.equal(readFileSync(file,'utf8').trim(),'invalid-marker')
      answerRequest(db,{id:next.id,decision:'allow'})
      await f.waitFor('dev','awaiting_artifact',45000)
      assert.equal(readFileSync(file,'utf8').trim(),sentinel)
      await f.acceptArtifact('dev')
      await f.allow('test')
      assert.notEqual(f.attempt('test').environment,original.environment)
    }
    await f.waitFor('test','succeeded',90000)
    await f.waitFor('review','waiting_handoff')
    const reviewer=environmentRow(db,f.attempt('review').environment)
    assert.equal(reviewer.plan.agentMode,'plan')
    reviewRoot(reviewer.resources.work)
    await f.allow('review')
    await f.waitFor(null,'awaiting_acceptance',45000)
    const {report,digest}=missionReport(db,m.id)
    const [first,check,last]=report.attempts.filter(a=>a.current)
    if (repairing) {
      const [old,failed]=report.attempts.filter(a=>!a.current)
      assert.ok(old.stale && failed.stale && failed.evidence.reliable)
      assert.equal(failed.evidence.exitCode,1)
      assert.equal(failed.evidence.tree,old.code.tree)
      assert.notEqual(failed.evidence.tree,check.evidence.tree)
      assert.equal(first.environment,old.environment)
      assert.notEqual(first.turn,old.turn)
      assert.notEqual(first.artifact,old.artifact)
      console.log(JSON.stringify({before:old.code.tree,failed:failed.evidence.exitCode,reworks:report.reworks,approvals:2}))
    }
    assert.equal(check.evidence.exitCode,0)
    assert.ok(check.evidence.reliable && check.evidence.passed)
    assert.equal(check.evidence.tree,first.code.tree)
    assert.equal(last.inputs[0].tree,first.code.tree)
    assert.equal(last.review.verdict,'pass')
    assert.equal(new Set([first.session,last.session]).size,2)
    assert.equal(db.one('SELECT count(*) n FROM managed_sessions WHERE native_id IS NOT NULL').n,2)
    assert.equal(db.one('SELECT count(*) n FROM handoff_receipts').n,mixed || repairing?3:2)
    assert.doesNotMatch(JSON.stringify(report),/fixture-secret/)
    f.act('accept',{report:digest})
    assert.equal(f.mission().status,'completed')
    assert.equal(git(root,'status','--porcelain'),'?? codex-write.md')
    assert.equal(readFileSync(join(root,'codex-write.md'),'utf8'),'untracked\n')
    await remote?.verifyAndRelease(first,check,last)
    console.log(JSON.stringify({tree:first.code.tree,patch:first.code.sha256,attempts:report.attempts.length,exit:check.evidence.exitCode,
      harnesses:db.many('SELECT agent,version FROM managed_sessions'),review:last.review.verdict,accepted:true}))
  } finally {
    await daemon?.close()
    await remote?.close()
    db?.close()
    reset(saved)
  }
}
