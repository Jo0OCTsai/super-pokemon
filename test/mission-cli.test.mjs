import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { cli } from '../src/common.mjs'
import { project } from './environment-fixture.mjs'
import { configure,controller,spec,workflow } from './mission-fixture.mjs'
import { planMission, saveWorkflow, createMission } from '../src/missions.mjs'
import { snapshot,perform } from '../src/app.mjs'
import { Planner } from '../src/plans.mjs'
import { missionPrompt } from '../src/mission-planner.mjs'

test('CLI 声明式 JSON 仅创建草稿，版本确认与单步授权分离',async t=>{
  const f=project(t),db=f.store
  configure(db)
  const run=(words,code=0,worker=false)=>{
    const result=spawnSync(process.execPath,[cli,...words],{cwd:f.root,timeout:15000,encoding:'utf8',
      env:{HOME:process.env.HOME,SUPER_POKEMON_HOME:f.home,PATH:process.env.PATH,SUPER_POKEMON_WORKER:worker?'1':''}})
    assert.equal(result.status,code,words.join(' ')+' '+result.stderr)
    return code?result.stderr:JSON.parse(result.stdout)
  }
  const file=join(f.root,'local.json')
  writeFileSync(file,JSON.stringify({...spec,workflow}))
  assert.equal(run(['workflow','validate',file]).valid,true)
  const {id}=run(['mission','new',file,'--key','one'])
  assert.equal(run(['mission','new',file,'--key','one']).id,id)
  assert.equal(run(['missions'])[0].status,'draft')
  assert.equal(db.one('SELECT count(*) n FROM environments').n,0)
  assert.match(run(['mission','show',id],1,true),/无权/)
  run(['workflow','save',id,'--generation','0'])
  const m=run(['mission','show',id])
  assert.equal(m.plan.workflow.steps.length,3)
  assert.equal(run(['workflow','show',id]).seal,m.plan.seal)
  run(['mission','approve',id,'--confirm',m.plan.seal],1)
  run(['mission','approve',id,'--confirm',m.confirm])
  run(['mission','start',id])
  const c=controller(db,id)
  const daemon=c.start()
  try {
    await c.waitFor('dev','waiting_approval')
    assert.equal(db.one('SELECT count(*) n FROM environments').n,0)
    const step=run(['mission','show',id]).steps[0]
    run(['mission','execute',id,'dev','--confirm',step.confirm])
    run(['mission','execute',id,'dev','--confirm',step.confirm],1)
    await c.waitFor('dev','awaiting_artifact')
    run(['mission','cancel',id])
    await c.waitFor(null,'cancelled')
  } finally { await daemon.close() }
  assert.equal(run(['mission','report',id]).report.unfinished.length,3)
  const first=run(['mission','log',id,'--limit','2'])
  assert.equal(first.items.length,2)
  const second=run(['mission','log',id,'--limit','2','--before',String(first.next)])
  assert.ok(second.items.every(x=>x.cursor<first.next))
  assert.equal(run(['mission','log',id,'--view','attempts']).items[0].step,'dev')
  assert.match(run(['mission','log',id,'--view','jobs'],1),/请选择/)
  assert.match(run(['mission','log',id,'--limit','101'],1),/最多/)
  assert.match(run(['mission','log',id],1,true),/无权/)
  writeFileSync(file,'null')
  assert.match(run(['workflow','validate',file],1),/JSON 对象/)
  assert.match(run(['mission','new',file],1),/超级任务/)
  writeFileSync(file,'{"goal":"one","goal":"other"}')
  assert.match(run(['workflow','validate',file],1),/重复/)
})
test('规划器只给出受控草稿，越权字段、坏 JSON 和目录指令不产生任何操作',async t=>{
  const f=project(t),db=f.store
  configure(db)
  for (const result of ['{','{"steps":[]}',JSON.stringify({...workflow,commands:['echo x']}),JSON.stringify(workflow)]) {
    const {id}=createMission(db,spec)
    const {plan}=planMission(db,id,{generation:0,planner:'pi'})
    const planner=new Planner(db,async (_,plan)=>{
      const prompt=missionPrompt(plan)
      assert.equal(prompt.includes(f.root),false)
      assert.match(prompt,/verifications/)
      assert.deepEqual(plan.catalog[0].agents,spec.scope.agents)
      assert.equal(plan.catalog[0].node,'local')
      assert.equal(plan.catalog[0].mode,'work')
      return result
    })
    planner.tick()
    await planner.current.task
    const m=perform(db,'mission',{id})
    assert.equal(m.status,'draft')
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,0)
    assert.equal(db.one('SELECT count(*) n FROM effect_queue').n,0)
    assert.equal(snapshot(db).plans.length,0)
    if (result===JSON.stringify(workflow)) {
      assert.equal(m.proposal.steps.length,3)
      await saveWorkflow(db,id,{generation:m.generation})
      assert.equal(perform(db,'mission',{id}).plan.workflow.steps[1].rework,'dev')
    } else {
      assert.equal(m.proposal,null)
      assert.equal(db.one('SELECT status FROM plans WHERE id=?',plan).status,'failed')
    }
    await planner.close()
  }
})

test('规划排队或模型迟到时取消，等待原规划实际结束，不得产生任务或覆盖取消状态',async t=>{
  const {store:db}=project(t)
  configure(db)
  const {WorkflowEngine}=await import('../src/workflow-engine.mjs')
  const engine=new WorkflowEngine(db)
  for (const started of [false,true]) {
    const {id}=createMission(db,spec)
    const c=controller(db,id)
    const {plan}=planMission(db,id,{generation:0,planner:'pi'})
    let answer
    const pending=new Promise(resolve=>{answer=resolve})
    const planner=new Planner(db,()=>pending)
    if (started) planner.tick()
    c.act('cancel')
    engine.tick()
    if (started) {
      assert.equal(c.mission().status,'cancelling')
      answer(JSON.stringify(workflow))
      await planner.current.task
      engine.tick()
    }
    await planner.close()
    assert.equal(c.mission().status,'cancelled')
    assert.equal(db.one('SELECT status FROM plans WHERE id=?',plan).status,'cancelled')
    assert.equal(c.mission().proposal,null)
    assert.equal(db.one('SELECT count(*) n FROM jobs').n,0)
  }
  await engine.close()
})


test('版本变化、历史指纹隔离和按类翻页，允许同时有新事件进入',async t=>{
  const f=project(t),db=f.store
  configure(db)
  const {id}=createMission(db,spec)
  await saveWorkflow(db,id,{generation:0,workflow})
  const c=controller(db,id)
  c.approve()
  for (let i=1;i<5;i++) {
    await saveWorkflow(db,id,{generation:c.mission().generation,workflow:{...workflow,title:'版本 '+(i+1)},
      spec:{...spec,limits:{seconds:7200+i}}})
  }
  const current=perform(db,'mission',{id})
  assert.ok(current.diff.titleChanged && current.diff.budgetChanged && !current.diff.requirementsChanged)
  const first=perform(db,'mission',{id,revision:1})
  assert.equal(first.viewedRevision,1)
  assert.equal(first.revision,5)
  assert.ok(first.historical && !first.confirm && first.steps.every(s=>s.confirm===null))
  assert.equal(first.plan.workflow.title,workflow.title)
  assert.throws(()=>perform(db,'mission',{id,revision:0}),/版本/)
  assert.throws(()=>perform(db,'missionLog',{id,view:'toString'}),/请选择/)
  const page=perform(db,'missionLog',{id,view:'versions',limit:2})
  assert.deepEqual(page.items.map(item=>item.revision),[5,4])
  assert.ok(perform(db,'missionLog',{id,view:'grants'}).items.every(item=>item.revoked))
  c.approve()
  const prior=perform(db,'missionLog',{id,view:'versions',limit:2,before:page.next})
  assert.deepEqual(prior.items.map(item=>item.revision),[3,2])
  assert.equal(perform(db,'missionLog',{id,view:'versions',before:prior.next}).next,null)
  const log=perform(db,'missionLog',{id,limit:1})
  c.act('revoke')
  const earlier=perform(db,'missionLog',{id,before:log.next})
  assert.ok(earlier.items.length>2 && earlier.items.every(item=>item.seq<log.next))
  for (const view of ['handoffs','operations','attempts'])
    assert.deepEqual(perform(db,'missionLog',{id,view}).items,[])
})

test('规划名片仅含可用绑定，另一工作区或未授权副本上的验证器不列为可用 Agent',async t=>{
  const f=project(t),db=f.store
  configure(db)
  const library=f.local('library',{mode:'plan',agent:'claude'})
  for (const copy of ['copy','worktree']) {
    const scope={...spec.scope,spaces:['api','library'],copies:[copy]}
    const {id}=createMission(db,{...spec,scope})
    const {plan}=planMission(db,id,{generation:0,planner:'pi'})
    const catalog=JSON.parse(db.one('SELECT catalog FROM plans WHERE id=?',plan).catalog)
    assert.deepEqual(catalog.map(c=>c.node),['local','local'])
    assert.deepEqual(catalog.map(c=>c.agents.includes('verify')),[copy==='worktree',false])
    const projected=JSON.parse(db.one('SELECT scope FROM mission_plans WHERE plan=?',plan).scope)
    assert.equal(projected.verifications.length,copy==='worktree'?1:0)
    for (const text of [f.source,library.root,process.execPath,'--test'])
      assert.equal(JSON.stringify([catalog,projected]).includes(text),false)
  }
})
