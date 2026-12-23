import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { controller, setupMission, spec, step, workflow } from './mission-fixture.mjs'
import { until } from './fixture.mjs'
import { createMission, saveWorkflow } from '../src/missions.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { handoffAction, incoming } from '../src/handoffs.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { artifactAction } from '../src/environments.mjs'
import { sha, MiB } from '../src/environment-fs.mjs'
import { missionBoard } from '../src/mission-view.mjs'

const patch=from=>({from,type:'patch'})
const program=code=>({bin:process.execPath,args:['-e',code]})
const input='const fs=require("node:fs");fs.readFileSync(0);'
const combine={...workflow,steps:[
  workflow.steps[0],
  step('second','implementation','claude'),
  step('combine','integration','merge',['dev','second'],[patch('dev'),patch('second')]),
  step('verify','test','verify',['combine'],[patch('combine')]),
]}
const scope={...spec.scope,agents:[...spec.scope.agents,'merge']}
const merge=program(input+"if (!fs.existsSync('extra.js') || !fs.readFileSync('login.js','utf8').includes('true')) process.exit(2);"+
  "fs.writeFileSync('integration.txt','combined'); console.log('已集成')")
for (const conflict of [false,true]) test(conflict?'同文件冲突先阻止写入，重新编排引用人工选定版本后才允许测试':
  '不同文件在全新集成副本按顺序应用，复验只绑定集成后累计成果',async t=>{
  const claude=program(input+"fs.writeFileSync('"+(conflict?'login.js':'extra.js')+"','alternate'); console.log('另一项变更')")
  const f=await setupMission(t,{spec:{scope},plan:combine,agents:{claude,merge}})
  const {db}=f,d=f.start()
  try {
    f.approve()
    f.act('start')
    await Promise.all(['dev','second'].map(f.acceptArtifact))
    await f.allow('combine')
    await f.waitFor('combine',conflict?'blocked':'awaiting_artifact')
    const a=f.attempt('combine')
    const read=name=>readFileSync(join(environmentRow(db,a.environment).resources.work,name),'utf8')
    const list=incoming(db,a.id)
    assert.deepEqual(list.map(h=>h.scope.source.step),['dev','second'])
    assert.equal(f.cursor('verify').attempt,null)
    if (conflict) {
      assert.match(f.cursor('combine').reason,/同一文件|冲突/)
      assert.equal(a.job,null)
      assert.equal(read('login.js'),'export const enabled = false\n')
      assert.equal(existsSync(join(environmentRow(db,a.environment).resources.work,'login.test.mjs')),false)
      assert.ok(list.every(h=>!h.receipt))
      assert.equal(db.one('SELECT count(*) n FROM jobs').n,2)
      const chosen=f.attempt('dev').artifact
      f.act('pause')
      const revised=await saveWorkflow(db,f.id,{generation:f.mission().generation,workflow:{...combine,steps:[
        {id:'chosen',kind:'artifact',title:'使用人工选定的已验收版本',artifact:chosen,prompt:'仅使用此版本',dependsOn:[],acceptance:['版本一致']},
        step('verify','test','verify',['chosen'],[patch('chosen')]),
      ]}})
      assert.equal(revised.revision,2)
      assert.equal(db.one('SELECT stale FROM step_attempts WHERE id=?',a.id).stale>0,true)
      f.approve()
      f.act('start')
      await f.allow('verify')
      await f.waitFor(null,'awaiting_acceptance')
      const report=missionReport(db,f.id).report
      assert.equal(report.attempts.at(-1).evidence.artifacts[0].id,chosen)
      assert.equal(report.attempts.filter(a=>a.current).length,2)
      assert.equal(db.one('SELECT count(*) n FROM jobs').n,3)
    } else {
      assert.equal(read('extra.js'),'alternate')
      assert.equal(read('integration.txt'),'combined')
      assert.equal(list[0].receipt.batch,list[1].receipt.batch)
      assert.equal(list[0].receipt.tree,list[1].receipt.tree)
      assert.notEqual(list[0].receipt.tree,list[0].scope.tree)
      await f.acceptArtifact('combine')
      await f.allow('verify')
      await f.waitFor(null,'awaiting_acceptance')
      const report=missionReport(db,f.id).report
      const proof=report.attempts.at(-1).evidence
      assert.equal(proof.passed,true)
      assert.equal(proof.artifacts.length,1)
      assert.equal(proof.artifacts[0].id,a.artifact)
      assert.notEqual(proof.tree,list[0].receipt.tree)
      assert.equal(db.one('SELECT count(*) n FROM jobs').n,4)
    }
    assert.equal(f.run('status','--porcelain'),' M login.js')
  } finally { await d.close() }
})

test('三目标共享单一执行名额，第一次人工等待不占进程，条件分支跳过且下游在反序图汇合',async t=>{
  const pick={kind:'approval',id:'pick',title:'选择方案',dependsOn:[],choices:['left','right'],prompt:'只执行一个方案',acceptance:['明确选择']}
  const analyst=program(input+"setTimeout(()=>console.log('已检查'),140)")
  const branch=id=>({...step(id,'analysis','claude',['pick']),when:{step:'pick',choice:id}})
  const plan={...workflow,steps:[step('both','summary','claude',['left','right']),branch('right'),branch('left'),pick]}
  const f=await setupMission(t,{config:{parallel:1},spec:{limits:{parallel:1}},plan,agents:{claude:{...analyst,workflowReadOnly:true}}})
  const {db}=f
  const group=[f]
  for (const goal of ['目标二','目标三']) {
    const row=createMission(db,{...spec,goal,limits:{parallel:1}})
    await saveWorkflow(db,row.id,{generation:0,workflow:plan})
    group.push(controller(db,row.id))
  }
  for (const g of group) {g.approve();g.act('start')}
  const d=f.start()
  try {
    await Promise.all(group.map(g=>g.waitFor('pick','awaiting_decision')))
    assert.equal(missionBoard(db).pending.length,3)
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,0)
    const choose=g=>g.act('decide',{step:'pick',stepGeneration:g.cursor('pick').generation,seal:g.version().seal,choice:'right'})
    for (const g of group.slice(1)) choose(g)
    await until(()=>group.slice(1).every(g=>g.cursor('right').status==='succeeded'),18000)
    assert.equal(f.cursor('right').attempt,null)
    choose(f)
    await Promise.all(group.map(g=>g.waitFor(null,'awaiting_acceptance')))
    for (const g of group) {
      assert.equal(g.cursor('left').status,'skipped')
      assert.equal(g.cursor('left').attempt,null)
      assert.equal(g.cursor('right').status,'succeeded')
      assert.equal(g.cursor('both').status,'succeeded')
    }
    const runs=db.many('SELECT j.started,d.released,a.mission,a.step FROM jobs j JOIN job_dispatch d ON d.job=j.id JOIN step_attempts a ON a.job=j.id ORDER BY j.started')
    assert.equal(runs.length,6)
    assert.deepEqual(runs.slice(0,2).map(r=>r.step),['right','right'])
    for (const [i,r] of runs.entries()) if (i) assert.ok(r.started>=runs[i-1].released)
  } finally { await d.close() }
})

test('多项授权摘要组合后超长，交付前即阻塞，不改动目标或留下接收回执',async t=>{
  const prompts=Array.from({length:9},(_,i)=>({id:'input'+i,kind:'approval',title:'确认摘要 '+i,dependsOn:[],
    choices:['已核对'],prompt:'核对本步输入',acceptance:['已确认']}))
  const subject=step('check','review','claude',['dev',...prompts.map(s=>s.id)],
    [patch('dev'),...prompts.map(s=>({from:s.id,type:'summary'}))])
  const plan={...workflow,steps:[workflow.steps[0],...prompts,subject]}
  const f=await setupMission(t,{plan})
  const {db}=f,d=f.start()
  try {
    f.approve()
    f.act('start')
    for (const {id} of prompts) {
      const c=await f.waitFor(id,'awaiting_decision')
      f.act('decide',{step:id,stepGeneration:c.generation,seal:f.version().seal,choice:'已核对'})
    }
    await f.acceptArtifact('dev')
    await f.waitFor('check','waiting_handoff')
    const a=f.attempt('check'), list=incoming(db,a.id)
    assert.equal(list.length,10)
    for (const item of list) {
      const selected=item.kind==='summary'?handoffAction(db,item.id,'select',{...item,content:'"'.repeat(1900)}):item
      handoffAction(db,item.id,'approve',{...selected,grants:['read','transfer','input']})
    }
    const c=await f.waitFor('check','blocked')
    assert.match(c.reason,/步骤输入过长/)
    const e=environmentRow(db,a.environment)
    assert.equal(e.resources.receipt,undefined)
    assert.ok(incoming(db,a.id).every(h=>h.status==='blocked' && !h.receipt))
    assert.match(readFileSync(join(e.resources.work,'login.js'),'utf8'),/enabled = false/)
    assert.equal(f.attempt('check').job,null)
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,1)
  } finally { await d.close() }
})

test('多页大成果的完整交付与验证，核实 417 份文本和多兆字节的二进制实际内容',async t=>{
  const coder=program(input+
    "fs.mkdirSync('entries'); for(let i=0;i<417;i++) fs.writeFileSync('entries/'+i+'.txt','entry '+i+'\\n');"+
    "fs.writeFileSync('volume.bin',require('node:crypto').randomBytes(3*1024*1024));console.log('written')")
  const verifier=program(input+
    "const assert=require('node:assert/strict');for(let i=0;i<417;i++) assert.equal(fs.readFileSync('entries/'+i+'.txt','utf8'),'entry '+i+'\\n');"+
    "const data=fs.readFileSync('volume.bin');assert.equal(data.length,3145728);console.log(require('node:crypto').createHash('sha256').update(data).digest('hex'))")
  const f=await setupMission(t,{agents:{codex:coder,verify:verifier},plan:{...workflow,steps:workflow.steps.slice(0,2)}})
  const {db}=f,d=f.start()
  try {
    f.approve()
    f.act('start')
    await f.waitFor('dev','awaiting_artifact',45000)
    const dev=f.attempt('dev'),files=[]
    for (const offset of [0,200,400]) {
      const page=await artifactAction(db,'artifactShow',{id:dev.artifact,offset})
      assert.equal(page.total,418)
      assert.equal(page.files.length,offset===400?18:200)
      assert.equal(page.offset,offset)
      files.push(...page.files)
    }
    assert.equal(new Set(files.map(f=>f.name)).size,418)
    const content=await artifactAction(db,'artifactDiff',{id:dev.artifact,file:403})
    assert.ok(content.text.includes(files[403].name))
    const binary=readFileSync(join(environmentRow(db,dev.environment).resources.work,'volume.bin'))
    assert.equal(files.find(f=>f.name==='volume.bin').sha256,sha(binary))
    await f.acceptArtifact('dev')
    await f.allow('test')
    await f.waitFor('test','succeeded',45000)
    const check=f.attempt('test')
    assert.deepEqual(readFileSync(join(environmentRow(db,check.environment).resources.work,'volume.bin')),binary)
    const [h]=incoming(db,check.id)
    assert.ok(h.scope.bytes>3*MiB)
    assert.equal(h.scope.files,418)
    assert.equal(h.receipt.sha256,h.scope.sha256)
    await f.waitFor(null,'awaiting_acceptance')
    const [a,b]=missionReport(db,f.id).report.attempts
    assert.equal(a.code.paths,null)
    assert.match(a.code.pathNote,/大型清单/)
    assert.equal(a.code.tree,b.evidence.tree)
    assert.equal(b.evidence.reliable,true)
    assert.equal(b.evidence.output.trim(),sha(binary))
    assert.equal(f.run('status','--porcelain'),' M login.js')
    assert.equal(f.run('rev-parse','HEAD'),f.first)
  } finally { await d.close() }
})
