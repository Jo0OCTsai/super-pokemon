// Runs the actual AppKit host and WKWebView against the temporary demo
// database. The isolated UI driver selects controls, not database cursors.
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'
import { Store } from '../src/store.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { seedDemo } from '../src/demo.mjs'
import { project } from '../test/environment-fixture.mjs'
import { configure, implement } from '../test/mission-fixture.mjs'
import { proposeMission, publicMissionStatus } from '../src/mission-proposals.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { createMission, missionAction } from '../src/missions.mjs'
import { missionRow } from '../src/mission-ledger.mjs'
import { reconcile } from '../src/workflow-engine.mjs'

const testDir=process.env.SPM_UI_SCREEN_DIR || join(root,'.build','screens')
const binary=buildNative()
mkdirSync(testDir,{recursive:true})
const db=new Store(mkdtempSync(join(tmpdir(),'super-pokemon-mission-ui-')))
let app
try {
  seedDemo(db)
  db.set('nickname','超级任务测试')
  app=startDaemon(db,{binary,show:true,testDir,pollMs:80})
  assert.equal(await app.done,0,'超级任务工作台')
  const m=db.one("SELECT * FROM missions WHERE status='completed'")
  assert.ok(m?.accepted)
  const {report}=missionReport(db,m.id)
  assert.equal(report.reworks,1)
  assert.equal(report.attempts.length,7)
  assert.deepEqual(report.attempts.filter(a=>a.evidence).map(a=>a.evidence.exitCode),[1,0])
  assert.equal(report.attempts.at(-1).review.verdict,'pass')
  assert.equal(db.one('SELECT count(*) n FROM handoff_receipts').n,10)
  assert.equal(db.one("SELECT count(*) n FROM environments WHERE cleanup='cleaned'").n,1)
  assert.equal(db.one('SELECT count(*) n FROM runner_runs').n,0)
  console.log('✓ AppKit + WKWebView，超级任务从空状态到返工、验收和回收 · '+testDir)
} finally {
  await app?.close()
  db.close()
  rmSync(db.home,{recursive:true,force:true})
}

// A separate real repository, real processes and an actual node --test exit.
// Agent fixtures are deliberately deterministic and never call a model.
let cleanup
const f=project({after(fn) { cleanup=fn }})
const store=f.store
let live
try {
  const wrong=implement.replace('enabled = true','enabled = false')
    .replace('已经开启开关，声称测试通过','登录开关保持关闭')
  configure(store,{claude:{bin:process.execPath,args:['-e',wrong]}})
  f.write('login.js','local unsaved change\n')
  const {event}=proposeMission(store,{source:'dsh',key:'isolated-test',workspace:'api',goal:'并行比较两份登录开关实现，保留原始项目中未提交的内容。'})
  // The two new missions complete the second full page. Check that
  // there is no phantom third page when the result is a multiple of 60.
  store.tx(()=>{
    for (let i=1;i<=118;i++) {
      const m=createMission(store,{goal:'历史核对 '+i,acceptance:['记录选择'],scope:{spaces:['api'],agents:['codex']}})
      missionAction(store,m.id,'cancel',m)
      reconcile(store,m.id)
      missionAction(store,m.id,'archive',missionRow(store,m.id))
    }
  })
  store.set('nickname','方案对比测试')
  live=startDaemon(store,{binary,show:true,testDir,pollMs:75})
  assert.equal(await live.done,0,'实际副本对比工作台')
  const m=store.one("SELECT * FROM missions WHERE status='completed'")
  assert.ok(m?.accepted)
  const {report}=missionReport(store,m.id)
  const group=report.comparison.groups[0]
  assert.equal(group.options.find(o=>o.test.passed).id,group.decision)
  assert.deepEqual(report.attempts.filter(a=>a.evidence?.reliable).map(a=>a.evidence.exitCode).sort(),[0,1])
  assert.equal(new Set(report.attempts.filter(a=>a.job).map(a=>a.environment)).size,4)
  assert.equal(publicMissionStatus(store,f.space,event),'提议已处理，未开放状态')
  const manual=store.one("SELECT * FROM missions WHERE goal='人工核对发布清单'")
  const history=missionReport(store,manual.id).report.attempts
  assert.equal(history.length,1)
  assert.ok(history.every(a=>!a.job && !a.session && !a.environment))
  console.log('✓ 无模型手动编排，人工确认后单独等待验收，全程无程序派发')
  assert.equal(f.run('status','--porcelain'),' M login.js')
  assert.equal(f.run('rev-parse','HEAD'),f.first)
  console.log('✓ 实际 Git 工作树、进程夹具和 node --test，目标提议 → 两个方案 → 手选 → 验收')
} finally {
  await live?.close()
  cleanup()
}

