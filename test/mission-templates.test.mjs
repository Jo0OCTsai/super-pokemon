import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setupMission, spec, step, controller, implement, workflow } from './mission-fixture.mjs'
import { git } from './environment-fixture.mjs'
import { until } from './fixture.mjs'
import { createMission, saveWorkflow } from '../src/missions.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { missionDetail } from '../src/mission-view.mjs'
import { templateWorkflow } from '../src/workflow-templates.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { environmentAction } from '../src/environments.mjs'
import { handoffAction, incoming } from '../src/handoffs.mjs'

const command=(code,readonly=false)=>({bin:process.execPath,args:['-e',code],workflowReadOnly:readonly})
const writer=(value)=>command(
  "const fs=require('node:fs'); if(!fs.readFileSync('login.js','utf8').includes('false')) process.exit(5); "+
  "setTimeout(()=>{ fs.writeFileSync('login.js','export const enabled = "+value+"\\n'); "+
  "fs.writeFileSync('login.test.mjs',\"import {enabled} from './login.js'; import assert from 'node:assert';assert.equal(enabled,true)\\n\");"+
  "console.log('default "+value+"') },1100)")
const analyst=command("console.log('安全结论，原文仅供本项目核实')",true)
const reviewer=blocking=>command(
  "const fs=require('node:fs'),p=fs.readFileSync(0,'utf8');if (!p.includes('artifact')) console.log('按验收条件开启默认值');else console.log("+
  JSON.stringify(JSON.stringify({summary:'核实默认值',verdict:blocking?'changes':'pass',unresolvedQuestions:[],
    findings:[{file:'login.js',location:'1',severity:blocking?'blocking':'suggestion',evidence:'默认开启',suggestion:'确认旧版兼容性'}]}))+')',true)
const decide=(f,id,choice)=>f.act('decide',{step:id,choice,stepGeneration:f.cursor(id).generation,seal:f.version().seal})
const open=async (f,kind,artifact)=>{
  const plan=templateWorkflow(f.db,kind,f.mission().spec,artifact)
  await saveWorkflow(f.db,f.id,{generation:0,workflow:plan})
  f.approve()
  f.act('start')
  return plan
}
test('同基线多 Agent 并行改同名文件，分别实测，失败记录参与对比，必须选择，全部保留到验收',async t=>{
  const f=await setupMission(t,{plan:null,agents:{codex:writer('true'),claude:writer('0')},config:{parallel:2}})
  const {db}=f
  const d=f.start()
  try {
    assert.deepEqual(missionDetail(db,f.id).comparison,{groups:[],reviews:[]})
    await open(f,'compare')
    await until(()=>db.one("SELECT count(*) n FROM jobs WHERE status='running'").n===2,10000)
    await Promise.all(['option1','option2'].map(f.acceptArtifact))
    const a=f.attempt('option1'),b=f.attempt('option2')
    assert.notEqual(a.environment,b.environment)
    assert.notEqual(a.artifact,b.artifact)
    const texts=[a,b].map(r=>readFileSync(join(environmentRow(db,r.environment).resources.work,'login.js'),'utf8'))
    assert.deepEqual(texts,['export const enabled = true\n','export const enabled = 0\n'])
    await Promise.all(['check1','check2'].map(f.allow))
    await f.waitFor('choose','awaiting_decision')
    const [g]=missionDetail(db,f.id).comparison.groups
    assert.equal(g.decision,null)
    assert.equal(g.revision,f.first)
    assert.deepEqual(g.options.map(o=>o.test.passed),[true,false])
    assert.equal(g.options[0].test.tree,g.options[0].tree)
    assert.equal(g.options[1].test.tree,g.options[1].tree)
    assert.notEqual(g.options[0].tree,g.options[1].tree)
    await assert.rejects(environmentAction(db,'environmentCleanup',{id:b.environment,dryRun:true}),/超级任务/)
    assert.throws(()=>decide(f,'choose','arbitrary'),/范围/)
    decide(f,'choose','option1')
    await f.waitFor(null,'awaiting_acceptance')
    const r=missionReport(db,f.id)
    assert.equal(r.report.comparison.groups[0].decision,'option1')
    assert.ok(r.report.risks.some(s=>s.includes('未通过')))
    assert.match(r.markdown,/方案对比/)
    assert.match(r.markdown,/退出码 1 未通过/)
    f.act('accept',{report:r.digest})
    await environmentAction(db,'environmentRetain',{id:a.environment,retain:true})
    const plan=await environmentAction(db,'environmentCleanup',{id:b.environment,dryRun:true})
    await environmentAction(db,'environmentCleanup',{id:b.environment,confirm:plan.stamp})
    assert.equal(environmentRow(db,b.environment).cleanup,'cleaned')
    assert.ok(environmentRow(db,a.environment).retained)
    const later=missionReport(db,f.id)
    assert.equal(later.digest,r.digest)
    assert.equal(later.resources.find(e=>e.id===b.environment).cleanup,'cleaned')
    assert.equal(later.resources.find(e=>e.id===a.environment).retained,1)
    assert.equal(later.markdown,r.markdown)
    assert.match(later.markdown,/环境状态为生成时快照/)
    assert.equal(f.run('status','--porcelain'),' M login.js')
  } finally { await d.close() }
})
test('独立审查既有成果，并列同位置的建议和阻塞意见，需要用户核实',async t=>{
  const f=await setupMission(t,{plan:{...workflow,steps:[workflow.steps[0]]},
    agents:{claude:reviewer(false),dsh:reviewer(true)}})
  const {db}=f,d=f.start()
  try {
    f.approve()
    f.act('start')
    await f.acceptArtifact('dev')
    await f.waitFor(null,'awaiting_acceptance')
    const id=f.attempt('dev').artifact
    f.act('accept',{report:missionReport(db,f.id).digest})
    const m=createMission(db,{...spec,scope:{...spec.scope,agents:['codex','claude','dsh']}})
    const r=controller(db,m.id)
    await open(r,'review',id)
    await Promise.all(['review1','review2'].map(r.allow))
    await r.waitFor('assess','awaiting_decision')
    const [g]=missionDetail(db,m.id).comparison.reviews
    assert.equal(g.artifact,id)
    assert.equal(g.disagreement,true)
    assert.equal(g.positions[0].overlap,true)
    assert.equal(g.positions[0].disagreement,true)
    assert.equal(g.opinions.length,2)
    decide(r,'assess','保留分歧')
    await r.waitFor(null,'awaiting_acceptance')
    const report=missionReport(db,m.id)
    assert.match(report.markdown,/存在分歧/)
    assert.match(report.markdown,/阻塞|blocking/)
    assert.ok(report.report.risks.some(s=>s.includes('不同的审查结论')))
  } finally { await d.close() }
})
test('跨项目分析只交接用户选定的短摘要，不带其他项目记忆、正文和历史',async t=>{
  const f=await setupMission(t,{plan:null,agents:{claude:analyst}})
  const p=f.local('library',{mode:'plan',agent:'claude'},{'private.txt':'其它项目私有源码'})
  git(p.root,'init','-q','-b','main')
  git(p.root,'add','.')
  git(p.root,'commit','-qm','library')
  const {db}=f,d=f.start()
  const m=createMission(db,{...spec,scope:{...spec.scope,spaces:['api','library'],agents:['claude']}})
  const r=controller(db,m.id)
  try {
    await open(r,'research')
    await r.waitFor('summary','waiting_handoff')
    for (const [i,h] of incoming(db,r.attempt('summary').id).entries()) {
      assert.match(h.content,/原文/)
      const selected=handoffAction(db,h.id,'select',{...h,content:'授权结论 '+i})
      assert.throws(()=>handoffAction(db,h.id,'approve',{...h,grants:['input']}),/过期/)
      handoffAction(db,h.id,'approve',{...selected,grants:['read','transfer','input']})
    }
    await r.waitFor(null,'awaiting_acceptance')
    const prompt=db.job(r.attempt('summary').job).prompt
    assert.match(prompt,/授权结论 0/)
    assert.match(prompt,/授权结论 1/)
    assert.doesNotMatch(prompt,/原文|私有源码|PRIVATE_NOTE/)
    assert.equal(db.one('SELECT count(*) n FROM handoff_receipts').n,2)
  } finally { await d.close() }
})
for (const template of ['bug','feature']) test('可执行模板 '+template+'，按声明核实测试结果，授权摘要后继续开发',async t=>{
  const check="const {readFileSync}=require('node:fs'); const ok=readFileSync('login.js','utf8').includes('true');console.log('default assertion '+ok);process.exit(ok?0:1)"
  const f=await setupMission(t,{plan:null,agents:{claude:reviewer(false),verify:command(check)}})
  const d=f.start()
  try {
    await open(f,template)
    await f.allow('develop')
    await f.acceptArtifact('develop')
    await f.allow('checks')
    await f.allow('review')
    await f.waitFor(null,'awaiting_acceptance')
    const report=missionReport(f.db,f.id)
    const facts=report.report.attempts.filter(a=>a.evidence).map(a=>a.evidence)
    assert.deepEqual(facts.map(e=>e.exitCode),template==='bug'?[1,0]:[0])
    assert.ok(facts.every(e=>e.reliable && e.matched))
    assert.deepEqual(facts.map(e=>e.passed),template==='bug'?[false,true]:[true])
    assert.equal(facts.at(-1).artifacts[0].id,f.attempt('develop').artifact)
  } finally { await d.close() }
})
