import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { git } from './environment-fixture.mjs'
import { configure, controller, setupMission } from './mission-fixture.mjs'
import { perform } from '../src/app.mjs'
import { createMission, saveWorkflow } from '../src/missions.mjs'
import { handoffAction, incoming } from '../src/handoffs.mjs'
import { verificationFor, reviewFor } from '../src/mission-ledger.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { policyView, changePolicy } from '../src/harness-policy.mjs'

const names=['backend','console','mobile']
const cli=(code,readOnly=false)=>({bin:process.execPath,args:['-e',code],workflowReadOnly:readOnly})
const common=`
  const fs=require('node:fs'),p=fs.readFileSync(0,'utf8');
  const data=JSON.parse(fs.readFileSync('order.json','utf8'));
  if (/PRIVATE_|UNREVIEWED|PERSONAL_NOTE/.test(p)) throw Error('unexpected input')
`
const reader=cli(common+`
  if (p.includes('授权输入 ')) {
    if (!['APPROVED_backend_orderId','APPROVED_console_id','APPROVED_mobile_id'].every(key=>p.includes(key))) throw Error('missing excerpt')
    console.log('对照已选摘要，两个调用方仍使用 id，应改为 orderId，兼容窗口待核对')
  } else {
    console.log('order.json 第 1 行 '+data.field+' · 仅本地核对 PRIVATE_RESULT_'+data.app)
  }
`,true)
const writer=cli(common+`
  if (!p.includes('ONLY_'+data.app) || data.app==='backend') throw Error('wrong project')
  fs.writeFileSync('order.json',JSON.stringify({...data,field:'orderId'}))
  console.log('changed argument')
`)
const auditor=cli(common+`
  if (!p.includes('artifact') || !p.includes('evidence') || !p.includes('ONLY_'+data.app) || data.field!=='orderId') throw Error('version mismatch')
  console.log(JSON.stringify({verdict:'pass',summary:'已核对 order.json 与指定验证结果',findings:[],unresolvedQuestions:[]}))
`,true)
function repositories(t) {
  const f=fixture(t)
  for (const [i,id] of names.entries()) {
    const dir=f.local(id,{label:['订单服务','运营后台','移动端'][i],mode:'work',summary:'PRIVATE_SUMMARY_'+id},
      {'order.json':JSON.stringify({app:id,field:i?'id':'orderId'}),'private.txt':'PRIVATE_FILE_'+id,
        'order.test.mjs':"import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';assert.equal(JSON.parse(readFileSync('order.json','utf8')).field,'orderId')\n"})
    git(dir.root,'init','-q','-b','main')
    git(dir.root,'add','.')
    git(dir.root,'commit','-qm','case '+id)
    f.note(id,'PRIVATE_NOTE_'+id,'knowledge')
    f.store.run("INSERT INTO notes(scope,kind,body,origin,status,created,updated) VALUES(?,'knowledge',?,'manual','pending',?,?)",id,'UNREVIEWED_'+id,Date.now(),Date.now())
  }
  f.note('personal','PERSONAL_NOTE')
  const db=f.store
  configure(db,{codex:writer,claude:reader,auditor,verify:{bin:process.execPath,args:['--test','order.test.mjs']}},
    {parallel:3,verifications:names.slice(1).map(workspace=>({agent:'verify',workspace,node:'local',copy:'worktree'}))})
  const plan=options=>perform(db,'progressPlan',options)
  const contract={type:'contract',topic:'订单接口',projects:names.map((workspace,i)=>({
    workspace,agent:'claude',copy:'worktree',receiver:'claude',provider:i===0,brief:'仅核实当前项目 ONLY_'+workspace}))}
  const delivery={type:'delivery',projects:names.slice(1).map(workspace=>({
    workspace,agent:'codex',reviewer:'auditor',program:'verify',copy:'worktree',brief:'ONLY_'+workspace+' 将订单参数 id 改为 orderId'}))}
  return {...f,db,plan,contract,delivery}
}
async function start(db,{spec,workflow}) {
  const m=createMission(db,spec,undefined,workflow)
  const c=controller(db,m.id)
  await saveWorkflow(db,m.id,{workflow,generation:m.generation})
  assert.equal(c.mission().status,'awaiting_review')
  c.approve()
  assert.equal(c.mission().status,'approved')
  c.act('start')
  return c
}

test('M5 本机计划预览没有持久化、派发或副本，受项目工具限制和受控验证绑定约束',t=>{
  const {db,contract,delivery,plan}=repositories(t)
  const before=db.version()
  const p=plan(contract)
  assert.equal(p.workflow.steps.length,4)
  assert.ok(p.workflow.steps.every(s=>['analysis','summary'].includes(s.kind)))
  assert.ok(p.workflow.steps.at(-1).inputs.every(s=>s.type==='summary'))
  for (const s of p.workflow.steps) {
    for (const other of names.filter(id=>id!==s.workspace))
      assert.ok(!s.prompt.includes('ONLY_'+other))
  }
  assert.equal(plan(delivery).workflow.steps.length,6)
  const org=plan({type:'organize',projects:contract.projects.slice(1)})
  assert.equal(org.workflow.steps.length,3)
  const row=delivery.projects[0]
  assert.throws(()=>plan({...delivery,projects:[{...row,reviewer:'codex'}]}),/不同/)
  assert.throws(()=>plan({...delivery,projects:[{...row,copy:'copy'}]}),/绑定/)
  assert.throws(()=>plan({...contract,topic:'API_KEY=abcdef123456'}),/凭据/)
  assert.throws(()=>plan({...contract,projects:[contract.projects[0]]}),/调用项目/)
  assert.equal(db.version(),before)
  for (const table of ['missions','jobs','environments','handoffs','authorization_records','effect_queue'])
    assert.equal(db.one('SELECT count(*) n FROM '+table).n,0)
  const {stamp,policy}=policyView(db,'mobile')
  changePolicy(db,{space:'mobile',policy:{...policy,mode:'smart',excluded:['claude:command']},confirm:true,stamp})
  assert.throws(()=>plan(contract),/工具/)
})

test('M5 三项目接口核对 → 逐条摘要授权 → 两项目独立修改、实测、审查、验收与证据回溯',async t=>{
  const {db,plan,contract,delivery}=repositories(t)
  const c=await start(db,plan(contract))
  const d=c.start()
  const query=(scope={})=>perform(db,'progressQuery',scope)
  try {
    await c.waitFor('summary','waiting_handoff',50000)
    const hList=incoming(db,c.attempt('summary').id)
    assert.equal(hList.length,3)
    const q=query()
    assert.equal(q.counts.work,1)
    assert.equal(q.counts.confirm,1)
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,3)
    for (const h of hList) {
      const name=h.scope.source.workspace
      const first=c.attempt(h.scope.source.step)
      const prompt=db.job(first.job).prompt
      assert.match(prompt,new RegExp('ONLY_'+name))
      const work=environmentRow(db,first.environment).resources.work
      assert.ok(readFileSync(join(work,'private.txt'),'utf8').includes('PRIVATE_FILE_'+name))
      assert.doesNotMatch(prompt,/PRIVATE_|PERSONAL_NOTE|UNREVIEWED/)
      for (const other of names.filter(x=>x!==name)) assert.ok(!prompt.includes('ONLY_'+other))
      assert.equal(h.scope.selection,'required')
      assert.throws(()=>handoffAction(db,h.id,'approve',{...h,grants:['read','transfer','input']}),/选择/)
      assert.throws(()=>handoffAction(db,h.id,'select',{...h,content:'password=credential1'}),/凭据/)
      const before=handoffAction(db,h.id,'select',{...h,content:'暂存，未同意传输'})
      const read=handoffAction(db,h.id,'approve',{...before,grants:['read']})
      const excerpt='APPROVED_'+name+'_'+(name==='backend'?'orderId':'id')
      const selected=handoffAction(db,h.id,'select',{...read,content:excerpt})
      assert.deepEqual(selected.grants,[])
      assert.throws(()=>handoffAction(db,h.id,'approve',{...read,grants:['transfer','input']}),/过期/)
      handoffAction(db,h.id,'approve',{...selected,grants:['read','transfer','input']})
    }
    await c.waitFor(null,'awaiting_acceptance',30000)
    const combined=db.job(c.attempt('summary').job)
    assert.doesNotMatch(combined.prompt,/PRIVATE_|PERSONAL_NOTE|UNREVIEWED|ONLY_|暂存/)
    assert.match(combined.result,/orderId/)
    assert.equal(db.one('SELECT count(*) n FROM handoff_receipts').n,3)
    const source={id:c.id,revision:1,step:'summary',attempt:c.attempt('summary').id}
    assert.throws(()=>plan({...delivery,source:{...source,attempt:'replaced'}}),/重新核对/)
    const next=plan({...delivery,source})
    assert.doesNotMatch(JSON.stringify(next.workflow),/PRIVATE_|APPROVED_|PERSONAL_NOTE|UNREVIEWED|兼容窗口/)
    assert.equal(query().counts.completed,0)
    c.act('accept',{report:missionReport(db,c.id).digest})
    assert.equal(query().counts.completed,1)
    const f=await start(db,next)
    await Promise.all(['develop1','develop2'].map(f.acceptArtifact))
    await Promise.all(['checks1','checks2'].map(f.allow))
    await Promise.all(['review1','review2'].map(f.allow))
    await f.waitFor(null,'awaiting_acceptance',45000)
    for (const [index,name] of names.slice(1).entries()) {
      const k=index+1
      const dev=f.attempt('develop'+k),q=f.attempt('checks'+k),r=f.attempt('review'+k)
      const proof=verificationFor(db,q.id)
      assert.ok(proof.passed && proof.reliable && !proof.simulated)
      assert.equal(proof.artifacts[0].id,dev.artifact)
      assert.equal(reviewFor(db,r.id).verdict,'pass')
      assert.notEqual(db.job(dev.job).agent,db.job(r.job).agent)
      assert.equal(incoming(db,r.id).find(h=>h.kind==='patch').artifact,dev.artifact)
      assert.ok(incoming(db,r.id).every(h=>h.scope.source.workspace===name && h.scope.target.workspace===name))
      const working=environmentRow(db,dev.environment).resources.work
      assert.equal(JSON.parse(readFileSync(join(working,'order.json'))).field,'orderId')
      assert.equal(JSON.parse(readFileSync(join(db.space(name).root,'order.json'))).field,'id')
      for (const j of [dev,r]) assert.doesNotMatch(db.job(j.job).prompt,/PRIVATE_|UNREVIEWED|PERSONAL_NOTE|APPROVED_/)
    }
    const before=query().items.find(i=>i.id===f.id)
    assert.equal(before.state,'confirm',JSON.stringify(before))
    assert.equal(before.needsVerify,false)
    assert.equal(before.needsReview,false)
    for (const kind of ['artifact','developed','testPass','reviewPass']) assert.equal(before.facts.filter(x=>x.kind===kind).length,2)
    const personal=perform(db,'progressReport',{})
    assert.doesNotMatch(personal.markdown,/执行快照|执行归档/)
    assert.equal(personal.markdown.match(/输入成果 /g)?.length,4)
    f.act('accept',{report:missionReport(db,f.id).digest})
    const all=query()
    assert.equal(all.counts.work,2)
    assert.equal(all.counts.completed,2)
    assert.equal(all.items.find(i=>i.id===f.id).state,'completed')
    const scope={scope:'selected',spaces:['mobile']}
    const chosen=query(scope)
    assert.ok(chosen.items.filter(i=>i.kind==='mission').every(i=>i.partial && i.spaces.length===1))
    assert.doesNotMatch(JSON.stringify(chosen),/backend|console|PRIVATE_RESULT|UNREVIEWED|ONLY_|PERSONAL_NOTE/)
    const report=perform(db,'progressReport',{share:true})
    assert.match(report.markdown,/受控测试通过/)
    assert.doesNotMatch(JSON.stringify(report),/backend|console|mobile|PRIVATE_|APPROVED_|ONLY_|orderId|PERSONAL_NOTE|[0-9a-f]{16}/)
    const single=perform(db,'progressReport',{...scope,share:true})
    assert.equal(single.count,0)
    for (const name of ['develop1','checks1','review1']) {
      const {job}=f.attempt(name)
      db.run("UPDATE job_dispatch SET connection='lost' WHERE job=?",job)
      assert.equal(query().items.find(i=>i.id===f.id).state,'record',name)
      assert.equal(query().counts.completed,1)
      db.run("UPDATE job_dispatch SET connection='closed' WHERE job=?",job)
      assert.equal(query().counts.completed,2)
    }
    db.run("DELETE FROM execution_runs WHERE job IN (SELECT job FROM step_attempts WHERE mission=?)",f.id)
    assert.equal(query().counts.completed,2)
    db.run("UPDATE verification_records SET evidence='{}' WHERE attempt=?",f.attempt('checks1').id)
    assert.equal(query().items.find(i=>i.id===f.id).state,'record')
    assert.equal(query().counts.completed,1)
  } finally { await d.close() }
})


test('M5 预览或明确批准后收紧工具策略，在创建副本与输入派发前拦截',async t=>{
  const {db,plan,contract}=repositories(t)
  const preview=plan({type:'organize',projects:[contract.projects[0]]})
  const {spec,workflow}=preview
  const m=createMission(db,spec,undefined,workflow),c=controller(db,m.id)
  await saveWorkflow(db,m.id,{workflow,generation:m.generation})
  const exclude=on=>{
    const {stamp,policy}=policyView(db,'backend')
    changePolicy(db,{space:'backend',policy:{...policy,mode:'smart',excluded:on?['claude:command']:[]},confirm:true,stamp})
  }
  assert.equal(perform(db,'progressQuery',{scope:'recent'}).projectCount,3)
  exclude(true)
  assert.throws(()=>c.approve(),/工具策略/)
  assert.equal(c.mission().status,'awaiting_review')
  exclude(false)
  c.approve()
  exclude(true)
  c.act('start')
  const d=c.start()
  try {
    const step=await c.waitFor(workflow.steps[0].id,'blocked')
    assert.match(step.reason,/排除/)
    const current=perform(db,'progressQuery',{view:'current',spaces:['backend']})
    assert.equal(current.items.find(i=>i.id===m.id).state,'blocked')
    for (const table of ['environments','jobs','handoff_receipts'])
      assert.equal(db.one('SELECT count(*) n FROM '+table).n,0)
  } finally {await d.close()}
})


test('M5 订单练习只进独立演示库，重复载入不新建、派发或自动验收真实工作',async t=>{
  const {store}=fixture(t)
  const {temporaryDemo}=await import('../src/demo.mjs')
  const {orderFiles}=await import('../src/progress-demo.mjs')
  assert.throws(()=>perform(store,'progressDemo'),/临时资料库/)
  assert.equal(store.spaces().length,0)
  const exercise=temporaryDemo(true)
  try {assert.throws(()=>perform(exercise.store,'progressDemo'),/临时资料库/)}
  finally {exercise.close()}
  const d=temporaryDemo()
  try {
    const db=d.store
    const count=()=>db.one('SELECT count(*) n FROM jobs').n
    const before=count()
    const ids=perform(db,'progressDemo')
    assert.deepEqual(ids,['backend','console','mobile'])
    assert.deepEqual(perform(db,'progressDemo'),ids)
    assert.equal(db.spaces().length,6)
    for (const id of ids) {
      const content=readFileSync(join(db.space(id).root,'order.json'),'utf8')
      const sample=readFileSync(new URL('../examples/m5-orders/'+id+'/order.json',import.meta.url),'utf8')
      assert.equal(content,sample)
      assert.equal(JSON.parse(orderFiles(id,2)['order.json'][0]).field,'orderId')
    }
    const opts=perform(db,'progressCollaboration',{spaces:ids})
    assert.deepEqual(opts.map(o=>o.tests.length),[0,1,1])
    assert.equal(opts[0].writers.length,0)
    assert.equal(count(),before)
    assert.equal(db.one('SELECT count(*) n FROM environments').n,0)
    assert.equal(perform(db,'progressReport',{share:true}).count,0)
  } finally { d.close() }
})
