import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { setupMission, spec, workflow, implement } from './mission-fixture.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { stamp } from '../src/environment-fs.mjs'
import { verificationFor } from '../src/mission-ledger.mjs'
import { environmentAction } from '../src/environments.mjs'
import { createMission, missionAction, saveWorkflow } from '../src/missions.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { handoffAction, incoming } from '../src/handoffs.mjs'
import { submit, retry } from '../src/jobs.mjs'

test('目标 → 独立进程开发 → 验收 → 交接 → node --test → 独立审查 → 交付报告与最终验收',async t=>{
  const f=await setupMission(t)
  const {db,act,id}=f
  f.approve()
  const daemon=f.start()
  try {
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,0)
    act('start')
    await f.waitFor('dev','awaiting_artifact')
    const a=f.attempt('dev')
    const dev=environmentRow(db,a.environment)
    assert.equal(readFileSync(join(dev.resources.work,'login.js'),'utf8'),'export const enabled = true\n')
    assert.throws(()=>retry(db,a.job),/超级任务/)
    assert.throws(()=>submit(db,{space:'api',environment:dev.id,agent:'codex',prompt:'bypass'}),/超级任务/)
    await assert.rejects(environmentAction(db,'environmentCleanup',{id:dev.id}),/超级任务/)
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,1)
    assert.equal(db.one("SELECT count(*) n FROM notes WHERE body='do not save'").n,0)
    await f.acceptArtifact('dev')
    await f.waitFor('test','waiting_handoff')
    const testRun=f.attempt('test')
    const [h]=incoming(db,testRun.id)
    assert.equal(h.artifact,a.artifact)
    const partial=handoffAction(db,h.id,'approve',{...h,grants:['read','transfer']})
    assert.throws(()=>handoffAction(db,h.id,'approve',{...h,grants:['input']}),/过期/)
    await delay(120)
    assert.equal(f.attempt('test').job,null)
    handoffAction(db,h.id,'approve',{...partial,grants:['input']})
    await f.waitFor('test','succeeded')
    await f.allow('review')
    await f.waitFor(null,'awaiting_acceptance')
    const {report,markdown,digest}=missionReport(db,id)
    const [devResult,verify,review]=report.attempts
    assert.deepEqual(devResult.code.paths.map(f=>f.name),['login.js','login.test.mjs'])
    assert.ok(markdown.includes('login.test.mjs'))
    assert.equal(verify.evidence.passed,true)
    assert.equal(verify.evidence.exitCode,0)
    assert.equal(verify.evidence.basis,'local_exit')
    assert.equal(verify.evidence.tree,devResult.code.tree)
    assert.equal(verify.evidence.artifacts[0].id,a.artifact)
    assert.equal(review.inputs[0].tree,devResult.code.tree)
    assert.equal(review.review.verdict,'pass')
    assert.equal(environmentRow(db,review.environment).plan.agentMode,'plan')
    assert.equal(new Set(report.attempts.map(a=>a.environment)).size,3)
    assert.equal(db.one('SELECT count(*) n FROM handoff_receipts').n,2)
    assert.equal(db.one("SELECT count(*) n FROM effect_queue WHERE status='done'").n,9)
    assert.equal(report.unfinished.length,0)
    assert.match(markdown,/实际 0/)
    assert.doesNotMatch(markdown,/PRIVATE_NOTE/)
    assert.throws(()=>act('accept',{report:'other'}),/报告/)
    act('accept',{report:digest})
    assert.equal(f.mission().status,'completed')
    assert.equal(readFileSync(join(f.source,'login.js'),'utf8'),'用户未提交的文件\n')
    assert.equal(f.run('status','--porcelain'),' M login.js')
  } finally { await daemon.close() }
})

test('即使证据本身可读，关联的代码成果被置换也不能传给审查副本',async t=>{
  const plan=structuredClone(workflow)
  plan.steps[2].inputs.push({type:'evidence',from:'test'})
  const f=await setupMission(t,{plan})
  const {db}=f,daemon=f.start()
  try {
    f.approve()
    f.act('start')
    await f.acceptArtifact('dev')
    await f.allow('test')
    await f.waitFor('review','waiting_handoff')
    const tested=f.attempt('test')
    const proof=verificationFor(db,tested.id)
    assert.equal(proof.artifacts[0].id,f.attempt('dev').artifact)
    // Simulate mixing two otherwise valid records in the private test DB.
    proof.artifacts[0].id=tested.artifact
    db.run('UPDATE verification_records SET evidence=?,seal=? WHERE attempt=?',JSON.stringify(proof),stamp(proof),tested.id)
    await f.allow('review')
    const row=await f.waitFor('review','blocked')
    assert.match(row.reason,/实测证据与审查的成果版本不一致/)
    const review=f.attempt('review')
    assert.equal(review.job,null)
    assert.ok(incoming(db,review.id).every(h=>!h.receipt))
    const target=environmentRow(db,review.environment)
    assert.equal(readFileSync(join(target.resources.work,'login.js'),'utf8'),'export const enabled = false\n')
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,2)
  } finally { await daemon.close() }
})

test('创建去重、快照不可改、拒绝过期授权、预算硬上限不确定时不启动',async t=>{
  const f=await setupMission(t,{spec:{limits:{tokens:40}}})
  const {db,id,act}=f
  const m=createMission(db,spec,'same')
  assert.equal(createMission(db,spec,'same').id,m.id)
  assert.throws(()=>createMission(db,{...spec,goal:'different'},'same'),/其他目标/)
  assert.throws(()=>db.run('UPDATE workflow_revisions SET seal=? WHERE mission=?','x',id),/不可修改/)
  const old=f.meta()
  const v=await saveWorkflow(db,id,{workflow,generation:old.generation})
  assert.throws(()=>missionAction(db,id,'approve',{...old,seal:v.seal}),/过期/)
  f.approve()
  assert.throws(()=>act('start'),/Token/)
  assert.equal(db.one('SELECT count(*) n FROM environments').n,0)
})

test('拒绝由上游夹带的测试报告，在写入目标前阻塞，不能伪装成验证结果',async t=>{
  const plan={...workflow,steps:[workflow.steps[0],{...workflow.steps[1],reports:['tests.json']}]}
  const f=await setupMission(t,{plan,agents:{codex:{bin:process.execPath,
    args:['-e',implement+"\nfs.writeFileSync('tests.json', JSON.stringify({passed:100,failed:0}))"]}}})
  const daemon=f.start()
  try {
    f.approve()
    f.act('start')
    await f.acceptArtifact('dev')
    await f.allow('test')
    const c=await f.waitFor('test','blocked')
    assert.match(c.reason,/报告已存在/)
    const a=f.attempt('test')
    assert.equal(a.job,null)
    assert.equal(incoming(f.db,a.id)[0].status,'blocked')
    const e=environmentRow(f.db,a.environment)
    assert.match(readFileSync(join(e.resources.work,'login.js'),'utf8'),/false/)
    assert.equal(f.db.one('SELECT count(*) n FROM verification_records').n,0)
  } finally { await daemon.close() }
})


test('自动重试与返工分别核实布尔选择，混入非布尔参数不产生任何授权',async t=>{
  const f=await setupMission(t,{spec:{mode:'auto'}})
  for (const flags of [{autoRetry:true,autoRework:'false'},{autoRework:true,autoRetry:1},{autoRework:null}]) {
    assert.throws(()=>f.approve(flags),/分别确认/)
    assert.equal(f.mission().status,'awaiting_review')
    assert.equal(f.db.one('SELECT count(*) n FROM authorization_records').n,0)
  }
  f.approve({autoRetry:true,autoRework:false})
  assert.deepEqual(f.db.many("SELECT kind FROM authorization_records WHERE kind LIKE 'auto_%'").map(a=>a.kind),['auto_retry'])
})

test('生成报告后缺失接收回执或替换有效的实测和审查记录，最终验收仍须拒绝',async t=>{
  const f=await setupMission(t)
  const {db,id,act}=f,daemon=f.start()
  try {
    f.approve()
    act('start')
    await f.acceptArtifact('dev')
    await f.allow('test')
    await f.allow('review')
    await f.waitFor(null,'awaiting_acceptance')
    const {digest,report}=missionReport(db,id)
    const [,testRun,reviewRun]=report.attempts
    // Only mutate this temporary database, rolling back each inconsistent
    // view with the rejected acceptance. No new process may be dispatched.
    const reject=(change,reason)=> {
      assert.throws(()=>db.tx(()=>{
        change()
        act('accept',{report:digest})
      }),reason)
      assert.equal(f.mission().status,'awaiting_acceptance')
      assert.equal(db.one("SELECT count(*) n FROM authorization_records WHERE kind='final'").n,0)
    }
    reject(()=>db.run('DELETE FROM handoff_receipts WHERE handoff=?',testRun.inputs[0].id),/交接回执/)
    const wrongTree={...testRun.evidence,tree:'0'.repeat(40)}
    reject(()=>db.run('UPDATE verification_records SET evidence=?,seal=? WHERE attempt=?',
      JSON.stringify(wrongTree),stamp(wrongTree),testRun.id),/实测证据与交接回执/)
    const proof={...testRun.evidence,output:'另一份保留完整摘要的执行记录'}
    reject(()=>db.run('UPDATE verification_records SET evidence=?,seal=? WHERE attempt=?',
      JSON.stringify(proof),stamp(proof),testRun.id),/交付报告/)
    const review={...reviewRun.review,summary:'结论虽然仍为 pass，但内容已经变更'}
    reject(()=>db.run('UPDATE review_records SET review=?,seal=? WHERE attempt=?',
      JSON.stringify(review),stamp(review),reviewRun.id),/交付报告/)
    act('accept',{report:digest})
    assert.equal(f.mission().status,'completed')
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,3)
  } finally { await daemon.close() }
})
