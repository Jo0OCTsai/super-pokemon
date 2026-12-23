import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { verify } from '../src/jobs.mjs'
import { cli } from '../src/common.mjs'
import { environmentAction } from '../src/environments.mjs'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { setupMission, step, implement, workflow, patch, spec } from './mission-fixture.mjs'
import { missionDetail } from '../src/mission-view.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { saveWorkflow } from '../src/missions.mjs'
import { incoming, handoffAction } from '../src/handoffs.mjs'
import { attemptRow, verificationFor } from '../src/mission-ledger.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { installHarness } from './session-harness.mjs'
import { sendMessage } from '../src/sessions.mjs'
import { configure } from './mission-fixture.mjs'
import { until } from './fixture.mjs'

const broken=implement.replace("'export const enabled = true\\n'", "text.includes('上次需要修正')?'export const enabled = true\\n':'export const enabled = false\\n'")
const program=code=>({bin:process.execPath,args:['-e',code]})
const detail=f=>missionDetail(f.db,f.id)
const options=(f,id)=>({step:id,seal:f.version().seal,stepGeneration:f.cursor(id).generation})

test('真实测试失败 → 显式修正建议 → 重启 → 原成果单独授权到新副本 → 新验收和全套复验',async t=>{
  const f=await setupMission(t,{agents:{codex:program(broken)}})
  const {db,act}=f
  let d=f.start()
  try {
    f.approve()
    act('start')
    await f.acceptArtifact('dev')
    const original=f.attempt('dev')
    await f.allow('test')
    await f.waitFor('test','failed')
    const first=f.attempt('test')
    const evidence=verificationFor(db,first.id)
    assert.equal(evidence.exitCode,1)
    assert.equal(evidence.reliable,true)
    assert.match(evidence.output,/ERR_ASSERTION|AssertionError/)
    assert.equal(f.cursor('review').status,'waiting_dependencies')
    const suggestion=detail(f).steps[1].rework
    assert.equal(suggestion.previous,original.id)
    assert.equal(suggestion.artifact,original.artifact)
    assert.deepEqual(suggestion.affected,['dev','test','review'])
    assert.equal(suggestion.automatic,true)
    const input=options(f,'test')
    act('rework',{...input,instruction:'修正登录开关的默认值'})
    assert.throws(()=>act('rework',input),/已变化/)
    assert.ok(attemptRow(db,first.id).stale && attemptRow(db,original.id).stale)
    assert.deepEqual(verificationFor(db,first.id),evidence)
    await d.close()
    d=f.start()
    await f.waitFor('dev','waiting_handoff')
    const next=f.attempt('dev')
    assert.equal(next.previous,original.id)
    assert.notEqual(next.environment,original.environment)
    const [h]=incoming(db,next.id)
    assert.equal(h.artifact,original.artifact)
    assert.equal(h.grants.length,0)
    await f.allow('dev')
    await f.acceptArtifact('dev')
    const fixed=f.attempt('dev')
    assert.notEqual(fixed.artifact,original.artifact)
    assert.match(db.job(fixed.job).prompt,/修正登录开关/)
    assert.doesNotMatch(db.job(fixed.job).prompt,/AssertionError|ERR_ASSERTION/)
    await f.allow('test')
    await f.waitFor('test','succeeded')
    await f.allow('review')
    await f.waitFor(null,'awaiting_acceptance')
    const {report,digest}=missionReport(db,f.id)
    assert.equal(report.attempts.length,5)
    assert.equal(report.reworks,1)
    assert.equal(report.attempts[1].current,false)
    assert.equal(report.attempts[1].evidence.passed,false)
    assert.equal(report.attempts[3].evidence.artifacts[0].id,fixed.artifact)
    assert.equal(report.attempts[3].evidence.passed,true)
    assert.equal(report.attempts[4].inputs[0].artifact,fixed.artifact)
    act('accept',{report:digest})
    assert.equal(f.run('status','--porcelain'),' M login.js')
  } finally { await d.close() }
})

test('受限自主返工只触发一次，连续相同问题停止，拒绝把 Agent 报告当作退出证据',async t=>{
  const bad=broken.replace('enabled = true','enabled = false // changed')
  const f=await setupMission(t,{agents:{codex:program(bad)},spec:{mode:'auto',limits:{reworks:3}}})
  const d=f.start()
  try {
    f.approve({autoRework:true,autoRetry:true})
    f.act('start')
    await f.acceptArtifact('dev')
    await f.allow('test')
    await until(()=>f.mission().reworks===1,14000)
    await f.allow('dev')
    await f.acceptArtifact('dev')
    await f.allow('test')
    await f.waitFor('test','failed')
    const suggestion=detail(f).steps[1].rework
    assert.equal(suggestion.automatic,false)
    assert.match(suggestion.manual,/相同/)
    assert.equal(f.db.one('SELECT count(*) n FROM jobs').n,4)
    assert.equal(f.mission().reworks,1)
    assert.equal(f.cursor('review').attempt,null)
    f.act('cancel')
    await f.waitFor(null,'cancelled')
  } finally { await d.close() }
})

test('验证程序环境异常、伪造文本与缺失报告都不能触发自动返工或验收',async t=>{
  const f=await setupMission(t,{agents:{verify:program('console.log("PASS 100%"); console.error("ENOENT"); process.exit(127)')},
    spec:{mode:'auto'}})
  const d=f.start()
  try {
    f.approve({autoRework:true})
    f.act('start')
    await f.acceptArtifact('dev')
    await f.allow('test')
    await f.waitFor('test','failed')
    const c=detail(f).steps[1]
    assert.equal(c.rework,undefined)
    assert.equal(c.current.evidence.exitCode,127)
    assert.equal(c.current.evidence.passed,false)
    assert.throws(()=>f.act('rework',options(f,'test')),/归因/)
    f.act('retry',options(f,'test'))
    await f.waitFor('test','waiting_handoff')
    assert.equal(f.attempt('test').ordinal,2)
    assert.equal(incoming(f.db,f.attempt('test').id)[0].grants.length,0)
    f.act('cancel')
    await f.waitFor(null,'cancelled')
  } finally { await d.close() }
})

test('暂停后修订仅重跑受影响依赖，旧授权和下游接收请求过期',async t=>{
  const f=await setupMission(t)
  const d=f.start()
  try {
    f.approve()
    f.act('start')
    await f.acceptArtifact('dev')
    await f.waitFor('test','waiting_handoff')
    f.act('pause')
    const old=f.attempt('dev')
    const [h]=incoming(f.db,f.attempt('test').id)
    const plan=structuredClone(workflow)
    plan.steps.at(-1).prompt='重点审查默认值的兼容性'
    const v=await saveWorkflow(f.db,f.id,{generation:f.mission().generation,workflow:plan})
    assert.deepEqual(v.diff.affected,['test','review'])
    assert.equal(f.cursor('dev').inherited,1)
    assert.equal(f.attempt('dev').id,old.id)
    assert.throws(()=>handoffAction(f.db,h.id,'approve',{...h,grants:['read']}),/过期/)
    f.approve()
    f.act('start')
    await f.allow('test')
    await f.waitFor('test','succeeded')
    await f.allow('review')
    await f.waitFor(null,'awaiting_acceptance')
    assert.equal(f.db.one('SELECT count(*) n FROM jobs').n,3)
    assert.equal(f.attempt('dev').id,old.id)
    assert.equal(f.attempt('review').revision,2)
    assert.equal(missionDetail(f.db,f.id,1).plan.workflow.steps[2].prompt,workflow.steps[2].prompt)
    // A metadata-only revision revokes old grants, but the historical
    // input receipts remain valid for the same successful attempts.
    const prior=missionReport(f.db,f.id)
    const edited={...plan,summary:'核对兼容性后提交验收'}
    const next=await saveWorkflow(f.db,f.id,{generation:f.mission().generation,workflow:edited})
    assert.deepEqual(next.diff.affected,[])
    assert.equal(f.db.one("SELECT count(*) n FROM authorization_records WHERE mission=? AND revision=2 AND revoked IS NULL",f.id).n,0)
    f.approve({execute:[]})
    f.act('start')
    await f.waitFor(null,'awaiting_acceptance')
    const current=missionReport(f.db,f.id)
    assert.equal(current.report.revision,3)
    assert.deepEqual(current.report.steps.map(s=>s.attempt),prior.report.steps.map(s=>s.attempt))
    assert.throws(()=>f.act('accept',{report:prior.digest}),/报告/)
    f.act('accept',{report:current.digest})
    assert.equal(f.db.one('SELECT count(*) n FROM jobs').n,3)
    assert.equal(f.db.one('SELECT count(*) n FROM handoff_receipts').n,2)
  } finally { await d.close() }
})

test('ACP 原生会话在同一副本返工，验证旧成果与历史，用户不能旁路追加未授权轮次',async t=>{
  const f=await setupMission(t,{plan:null})
  const {db}=f
  const path=installHarness(f.root,'generic')
  configure(db,{codex:{bin:path,args:[],acp:{version:'1.2.3',work:['--acp']}}})
  const plan=structuredClone(workflow)
  Object.assign(plan.steps[0],{interactive:true,prompt:'MISSION_LOGIN_FIXTURE'})
  await saveWorkflow(db,f.id,{generation:0,workflow:plan})
  const d=f.start()
  try {
    f.approve()
    f.act('start')
    await f.acceptArtifact('dev')
    const old=f.attempt('dev')
    assert.ok(old.session && old.turn)
    assert.throws(()=>sendMessage(db,{id:old.session,text:'bypass'}),/超级任务/)
    await f.allow('test')
    await f.waitFor('test','failed')
    assert.equal(detail(f).steps[1].rework.session,true)
    f.act('rework',options(f,'test'))
    await f.acceptArtifact('dev')
    const next=f.attempt('dev')
    assert.equal(old.session,next.session)
    assert.equal(old.environment,next.environment)
    assert.notEqual(old.turn,next.turn)
    assert.notEqual(old.artifact,next.artifact)
    assert.equal(db.one('SELECT count(*) n FROM session_turns WHERE session=?',old.session).n,2)
    await f.allow('test')
    await f.waitFor('test','succeeded')
    await f.allow('review')
    await f.waitFor(null,'awaiting_acceptance')
    const {report}=missionReport(db,f.id)
    assert.equal(report.attempts[2].continued,1)
    assert.equal(report.attempts[2].previous,old.id)
    assert.equal(report.attempts[3].evidence.artifacts[0].id,next.artifact)
    assert.doesNotMatch(JSON.stringify(report),/HIDDEN_RATIONALE/)
  } finally { await d.close() }
})

test('任务登记事务回滚可恢复，收集失败仍保护副本，只重新收集原运行',async t=>{
  const f=await setupMission(t)
  const {db}=f
  db.db.exec("CREATE TRIGGER fail_enqueue BEFORE UPDATE OF job ON step_attempts BEGIN SELECT RAISE(ABORT,'test busy'); END")
  const d=f.start()
  try {
    f.approve()
    f.act('start')
    await until(()=>db.one("SELECT 1 FROM effect_queue WHERE kind='enqueue' AND retries>0"),10000)
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,0)
    const first=f.attempt('dev')
    db.db.exec("CREATE TRIGGER fail_collect BEFORE INSERT ON artifacts BEGIN SELECT RAISE(ABORT,'test space'); END")
    db.db.exec('DROP TRIGGER fail_enqueue')
    await f.waitFor('dev','unverified')
    const saved=f.attempt('dev')
    assert.equal(saved.id,first.id)
    assert.equal(environmentRow(db,saved.environment).phase,'collection_failed')
    assert.throws(()=>f.act('retry',options(f,'dev')),/失败或阻塞/)
    await assert.rejects(environmentAction(db,'environmentCleanup',{id:saved.environment}),/待核实|停止|回收|任务|收集/)
    db.db.exec('DROP TRIGGER fail_collect')
    await environmentAction(db,'environmentCollect',{id:saved.environment})
    await f.acceptArtifact('dev')
    assert.equal(f.attempt('dev').run_id,saved.run_id)
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,1)
    assert.equal(db.one('SELECT count(*) n FROM artifacts').n,1)
  } finally { await d.close() }
})

test('运行时暂停，撤销执行权限后需逐步重新授权，确认输入不会绕过执行许可',async t=>{
  const f=await setupMission(t,{agents:{codex:program(implement+'\nsetTimeout(()=>{},550)')}})
  const {db}=f,d=f.start()
  try {
    f.approve()
    f.act('start')
    await until(()=>db.one('SELECT dispatched FROM job_dispatch WHERE dispatched IS NOT NULL'),8000)
    f.act('pause')
    await until(()=>f.cursor('dev').status==='awaiting_artifact',8000)
    await f.acceptArtifact('dev')
    await until(()=>f.cursor('dev').status==='succeeded')
    assert.equal(f.cursor('test').attempt,null)
    f.act('resume')
    await f.waitFor('test','waiting_handoff')
    const testId=f.attempt('test').id
    f.act('revoke')
    f.approve({execute:[]})
    f.act('start')
    await f.waitFor('test','waiting_approval')
    assert.equal(f.attempt('test').id,testId)
    assert.equal(f.attempt('test').job,null)
    f.act('execute',options(f,'test'))
    await f.allow('test')
    await f.waitFor('test','succeeded')
    await f.waitFor('review','waiting_approval')
    f.act('cancel')
    await f.waitFor(null,'cancelled')
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,2)
    assert.equal(f.cursor('review').attempt,null)
  } finally { await d.close() }
})

test('独立 daemon 在本地程序派发后崩溃，保留未知状态，人工核实只能解除占用且不自动重发',async t=>{
  const f=await setupMission(t,{agents:{codex:program("require('fs').writeFileSync('child',String(process.pid)); setTimeout(()=>{},1700)")}})
  const {db}=f
  f.approve()
  f.act('start')
  const child=spawn(process.execPath,[cli,'start','--headless','--home',f.home],{stdio:'ignore',env:{...process.env}})
  const exit=once(child,'exit')
  let d
  try {
    const pid=await until(()=>{
      if (!f.cursor('dev').attempt) return
      const a=f.attempt('dev')
      if (!a.job) return
      const file=join(environmentRow(db,a.environment).resources.work,'child')
      if (existsSync(file)) return Number(readFileSync(file,'utf8'))
    },14000)
    child.kill('SIGKILL')
    await exit
    d=f.start()
    const a=f.attempt('dev')
    await f.waitFor('dev','unverified')
    assert.equal(db.job(a.job).status,'unverified')
    assert.throws(()=>f.act('retry',options(f,'dev')),/失败或阻塞/)
    f.act('cancel')
    await delay(150)
    assert.equal(f.mission().status,'cancelling')
    await until(()=>{
      try { process.kill(pid,0) } catch (e) { return e.code==='ESRCH' }
    },7000)
    verify(db,a.job,{stopped:true,reason:'临时测试子进程已退出'})
    await f.waitFor(null,'cancelled')
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,1)
    assert.equal(db.job(a.job).status,'interrupted')
    assert.equal(db.one('SELECT count(*) n FROM verification_records').n,0)
    assert.equal(f.mission().accepted,null)
  } finally {
    if (child.exitCode===null && !child.signalCode) child.kill('SIGTERM')
    await exit
    await d?.close()
  }
})

test('时间预算在等待期间到期，无法选择另一计划状态绕过硬性上限',async t=>{
  const approval={id:'pick',kind:'approval',title:'等待选择',prompt:'请确认',dependsOn:[],acceptance:['已选择']}
  const f=await setupMission(t,{spec:{limits:{seconds:1}},plan:{...workflow,steps:[approval]}})
  const d=f.start()
  try {
    f.approve()
    f.act('start')
    await f.waitFor('pick','awaiting_decision')
    await until(()=>f.mission().status==='paused',4000)
    assert.match(f.mission().reason,/预算/)
    assert.throws(()=>f.act('resume'),/时长已耗尽/)
    assert.equal(f.db.one('SELECT count(*) n FROM jobs').n,0)
  } finally { await d.close() }
})

const decisionOnly={...workflow,steps:[{id:'ok',title:'检查',kind:'approval',dependsOn:[],prompt:'请检查',acceptance:['已确认']}]}

test('损坏的计划字段只暂停对应任务，其他目标可继续，报告和当前尝试均需核对',async t=>{
  const {createMission}=await import('../src/missions.mjs')
  const {controller}=await import('./mission-fixture.mjs')
  const {WorkflowEngine}=await import('../src/workflow-engine.mjs')
  const f=await setupMission(t,{plan:decisionOnly})
  const db=f.db
  const other=controller(db,createMission(db,spec).id)
  assert.throws(()=>missionReport(db,other.id),/请先保存/)
  await saveWorkflow(db,other.id,{generation:0,workflow:decisionOnly})
  for (const c of [f,other]) { c.approve();c.act('start') }
  const engine=new WorkflowEngine(db)
  try {
    db.run('UPDATE missions SET specification=? WHERE id=?','BROKEN_PRIVATE_TEXT',f.id)
    engine.tick()
    const bad=db.one('SELECT status,reason FROM missions WHERE id=?',f.id)
    assert.equal(bad.status,'paused')
    assert.match(bad.reason,/损坏/)
    assert.doesNotMatch(bad.reason,/BROKEN/)
    assert.equal(other.cursor('ok').status,'awaiting_decision')
    other.act('decide',{...options(other,'ok'),choice:'确认'})
    engine.tick()
    const {report,digest}=missionReport(db,other.id)
    assert.equal(other.mission().status,'awaiting_acceptance')
    db.run("UPDATE missions SET report=json_set(report,'$.risks',json_array()) WHERE id=?",other.id)
    assert.throws(()=>missionReport(db,other.id),/报告与登记/)
    assert.throws(()=>other.act('accept',{report:digest}),/报告与登记/)
    db.run('UPDATE missions SET report=? WHERE id=?',JSON.stringify(report),other.id)
    const id=other.attempt('ok').id
    db.run('UPDATE workflow_steps SET attempt=NULL WHERE mission=?',other.id)
    assert.throws(()=>other.act('accept',{report:digest}),/步骤未完成/)
    db.run('UPDATE workflow_steps SET attempt=? WHERE mission=?',id,other.id)
    other.act('accept',{report:digest})
    assert.equal(other.mission().status,'completed')
  } finally { await engine.close() }
})


test('接收端已经发布，控制端遇到真实 SQLITE_FULL。释放页限制和重启后仅查原回执',async t=>{
  const f=await setupMission(t)
  const {db}=f
  let d=f.start()
  try {
    f.approve()
    f.act('start')
    await f.acceptArtifact('dev')
    await f.waitFor('test','waiting_handoff')
    const attempt=f.attempt('test')
    // Constrain only this private connection. The oversized INSERT runs
    // inside the normal receipt transaction, after durable publication.
    db.db.exec(`CREATE TABLE test_overflow(data BLOB);
      CREATE TRIGGER limit_receipts BEFORE INSERT ON handoff_receipts
        BEGIN INSERT INTO test_overflow VALUES(zeroblob(4194304)); END;`)
    const max=db.one('PRAGMA max_page_count').max_page_count
    const cap=db.one('PRAGMA page_count').page_count+32
    assert.equal(db.one('PRAGMA max_page_count='+cap).max_page_count,cap)
    await f.allow('test')
    const effect=await until(()=>db.one("SELECT * FROM effect_queue WHERE attempt=? AND kind='deliver' AND retries>0",attempt.id),15000)
    assert.match(effect.reason,/磁盘空间不足/)
    assert.equal(effect.status,'pending')
    assert.equal(db.one('SELECT count(*) n FROM test_overflow').n,0)
    assert.equal(db.one('SELECT count(*) n FROM handoff_receipts').n,0)
    assert.equal(f.attempt('test').job,null)
    const published=environmentRow(db,attempt.environment).resources.receipt
    assert.ok(published?.batch)
    const target=()=>db.one("SELECT id,token,status FROM environment_operations WHERE environment=? AND kind='receive'",attempt.environment)
    const prior=target()
    assert.equal(prior.status,'done')
    await d.close()
    db.one('PRAGMA max_page_count='+max)
    db.db.exec(`DROP TRIGGER limit_receipts;
      DROP TABLE test_overflow;
      CREATE TRIGGER reject_republish BEFORE UPDATE ON environment_operations
        WHEN NEW.kind='receive' AND NEW.status='applying' BEGIN SELECT RAISE(ABORT,'duplicate publish'); END;`)
    d=f.start()
    await f.waitFor('test','succeeded')
    assert.deepEqual(target(),prior)
    assert.equal(f.attempt('test').id,attempt.id)
    assert.equal(incoming(db,attempt.id)[0].receipt.batch,published.batch)
    assert.equal(db.one('SELECT count(*) n FROM handoff_receipts').n,1)
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,2)
    assert.equal(db.one('PRAGMA quick_check').quick_check,'ok')
    assert.equal(f.run('status','--porcelain'),' M login.js')
  } finally { await d.close() }
})

test('暂停和撤销后仍按总预算请求停止，保持原授权状态并跟踪至真实退出',async t=>{
  for (const action of ['pause','revoke']) {
    const f=await setupMission(t,{spec:{limits:{seconds:120,timeout:90}},
      agents:{codex:program("process.stdin.resume();setTimeout(()=>console.log('late'),60000)")}})
    const {db}=f
    f.approve()
    f.act('start')
    // Emulate elapsed user review time without waiting ninety seconds.
    db.run('UPDATE missions SET started=started-90000,deadline=deadline-90000 WHERE id=?',f.id)
    const d=f.start()
    try {
      await until(()=>db.one('SELECT dispatched FROM job_dispatch WHERE dispatched IS NOT NULL'),15000)
      const a=f.attempt('dev')
      const rec=db.one("SELECT started,timeout_seconds FROM execution_records WHERE kind='job' AND ref=?",a.job)
      assert.equal(rec.timeout_seconds,Math.floor((f.mission().deadline-rec.started)/1000))
      assert.ok(rec.timeout_seconds>0 && rec.timeout_seconds<=30)
      f.act(action)
      const expected=action==='pause'?'paused':'awaiting_review'
      assert.equal(db.job(a.job).stop,0)
      db.run('UPDATE missions SET started=started-30000,deadline=deadline-30000 WHERE id=?',f.id)
      await until(()=>db.job(a.job).stop,4000)
      assert.equal(f.mission().status,expected)
      assert.match(f.mission().reason,/预算/)
      await until(()=>db.one('SELECT released FROM job_dispatch WHERE job=?',a.job)?.released,8000)
      assert.equal(db.job(a.job).status,'cancelled')
      assert.equal(f.cursor('test').attempt,null)
      assert.equal(db.one('SELECT count(*) n FROM jobs').n,1)
    } finally { await d.close() }
  }
})
