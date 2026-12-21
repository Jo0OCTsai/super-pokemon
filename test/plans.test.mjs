import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture } from './fixture.mjs'
import { Store } from '../src/store.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { saveConfig } from '../src/settings.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { cancel, claim, retry, approve, settle, feedback, submit } from '../src/jobs.mjs'
import { getPlan, requestPlan, cancelPlan, parseSteps, stagePlan, Planner } from '../src/plans.mjs'

const input={goal:'发布搜索接口并更新说明',spaces:['api','manual'],planner:'codex'}
const first={space:'api',prompt:'检查搜索接口',why:'服务端职责',acceptance:'提供兼容性报告'}
const second={space:'manual',prompt:'编写搜索说明',why:'文档职责',acceptance:'提供可复现示例',after:1}
const output=JSON.stringify({steps:[first,second]})
function scene(t) {
  const f=fixture(t)
  f.local('api',{keywords:'搜索 服务端',personal:true},{'AGENTS.md':'私有说明文件'})
  f.local('manual',{keywords:'说明',agent:'claude'})
  f.local('hidden',{summary:'另一个私密工作区'})
  f.note('personal','个人习惯不可进入规划')
  return f
}
test('规划只含选中的名片和已认可的 Agent，无历史正文、路径、记忆或执行权',async t=>{
  const {store,root}=scene(t)
  const a=submit(store,{prompt:input.goal+' 这是历史内容',space:'api',agent:'pi'})
  approve(store,a.id)
  claim(store)
  settle(store,a.id,'succeeded','另一个不能转发的结果')
  feedback(store,a.id,'useful')
  const p=requestPlan(store,input)
  assert.equal(p.status,'queued')
  assert.equal(p.catalog.length,2)
  assert.equal(p.catalog[0].preferred,'pi')
  const cards=JSON.stringify(p.catalog)
  assert.doesNotMatch(cards,/历史内容|不能转发|私有说明|私密|个人习惯|root|refs/)
  assert.equal(cards.includes(root),false)
  const planner=new Planner(store, async()=>output)
  store.set('paused',true)
  planner.tick()
  assert.equal(planner.current,undefined)
  store.set('paused',false)
  planner.tick()
  assert.equal(snapshot(store).mood,'busy')
  await planner.current.task
  const result=getPlan(store,p.id)
  assert.equal(result.status,'ready')
  assert.equal(result.steps.length,2)
  assert.equal(claim(store),undefined)
  for(const j of result.steps) assert.equal(j.status,'proposed')
  const [x,y]=result.steps
  assert.equal(y.afterJob,x.id)
  assert.equal(x.agent,'pi')
  assert.equal(y.agent,'claude')
  const planned=perform(store,'job',{id:x.id}).route.recommendation
  assert.equal(planned.kind,'plan')
  assert.equal(planned.agentSource,'history')
  assert.equal(perform(store,'job',{id:y.id}).route.recommendation.agentSource,'workspace')
  assert.match(planned.reason,/服务端职责/)
  const finished=perform(store,'plan',{id:p.id}).execution.finished
  assert.ok(finished)
  assert.equal(snapshot(store).counts.proposed,2)
  assert.match(x.prompt,/验收条件/)
  assert.equal(perform(store,'job',{id:y.id}).item.afterJob,x.id)
  cancel(store,x.id)
  const repeat=retry(store,x.id)
  assert.equal(perform(store,'plan',{id:p.id}).execution.finished,finished)
  assert.equal(perform(store,'job',{id:repeat.id}).route.recommendation.kind,'retry')
  assert.equal(getPlan(store,p.id).steps[1].afterJob,repeat.id)
  assert.equal(perform(store,'job',{id:x.id}).item,undefined)
  approve(store,repeat.id)
  claim(store)
  settle(store,repeat.id,'succeeded','返回成功')
  feedback(store,repeat.id,'useful')
  assert.equal(snapshot(store).plans[0].accepted,1)
  assert.equal(perform(store,'job',{id:y.id}).item.priorFeedback,'useful')
  await planner.close()
})
test('规划器同步启动失败也要结算并归还名额',async t=>{
  const {store}=scene(t)
  const plan=requestPlan(store,input)
  const planner=new Planner(store,()=>{throw new Error('启动失败')})
  planner.tick()
  await planner.current.task
  assert.equal(getPlan(store,plan.id).status,'failed')
  assert.ok(perform(store,'plan',{id:plan.id}).execution.finished)
  assert.equal(perform(store,'monitor').running.length,0)
  await planner.close()
})

test('只有规划排队时也要在领取前刷新并发配置',async t=>{
  const {store,home}=scene(t)
  const writer=new Store(home)
  const job=approve(store,submit(store,{space:'api',prompt:'等待核对'}).id)
  let calls=0
  const daemon=startDaemon(store,{headless:true,pollMs:60000,
    runner:async (spec,{signal})=>delay(10000,'未取消',{signal}),
    planRunner:async()=>{calls++;return output}})
  try {
    assert.equal(store.job(job.id).status,'running')
    const plan=requestPlan(writer,input)
    saveConfig(writer,{parallel:1})
    daemon.tick()
    assert.equal(calls,0)
    assert.equal(getPlan(store,plan.id).status,'queued')
    saveConfig(writer,{parallel:2})
    daemon.tick()
    await daemon.planner.current.task
    assert.equal(calls,1)
    assert.equal(getPlan(store,plan.id).status,'ready')
  } finally {
    writer.close()
    await daemon.close()
  }
})
test('规划结果写库遇到争用时不重复调用，取消或恢复后迟到的结果不得创建步骤',async t=>{
  const {store,home}=scene(t)
  const writer=new Store(home)
  t.after(()=>writer.close())
  store.db.exec('PRAGMA busy_timeout=5')
  let calls=0
  for (const action of ['complete','cancel','recover']) {
    const pending=Promise.withResolvers()
    const planner=new Planner(store,async()=>{calls++;return pending.promise})
    const p=requestPlan(store,input)
    planner.tick()
    writer.db.exec('BEGIN IMMEDIATE')
    if(action==='cancel') cancelPlan(writer,p.id)
    if(action==='recover') new Planner(writer)
    pending.resolve(output)
    const task=planner.current.task
    await delay(35)
    writer.db.exec('COMMIT')
    await task
    const result=perform(store,'plan',{id:p.id})
    assert.equal(result.status,{complete:'ready',cancel:'cancelled',recover:'failed'}[action])
    assert.equal(result.steps.length,action==='complete'?2:0)
    if(action==='recover') assert.equal(result.execution.issue,'interrupted')
    await planner.close()
  }
  assert.equal(calls,3)
})

test('非法规划不生成任何任务，输出包含未授权目标、重复、循环、过长或凭据则拒绝',async t=>{
  const {store}=scene(t)
  const p=requestPlan(store,input)
  for(const invalid of [null,'x','{}','{"steps":[]}',JSON.stringify({steps:Array(8).fill(first)}),
    ...[{space:'hidden'},{after:2},{after:'1'},{why:''},{acceptance:'x'.repeat(1601)},{prompt:'TOKEN=example'}]
      .map(edit=>JSON.stringify({steps:[first,{...second,...edit}]})),JSON.stringify({steps:[first,first]})]) {
    assert.throws(()=>parseSteps(invalid,p.catalog))
  }
  const fenced=String.fromCharCode(96).repeat(3)
  assert.equal(parseSteps(fenced+'json\n'+output+'\n'+fenced,p.catalog).length,2)
  assert.throws(()=>stagePlan(store,p,output),/取消/)
  const planner=new Planner(store,async()=>JSON.stringify({steps:[first,{...second,space:'hidden'}]}))
  planner.tick()
  await planner.current.task
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
  assert.equal(getPlan(store,p.id).status,'failed')
  assert.equal(snapshot(store).events[0].kind,'error')
  for (const patch of [{planner:'fake'},{goal:''},{spaces:[]},{spaces:['missing']},{spaces:Array(13).fill('api')}])
    assert.throws(()=>requestPlan(store,{...input,...patch}))
  store.config.agents.codex={bin:'custom',args:[]}
  assert.throws(()=>requestPlan(store,input),/内置/)
})
test('进行中和排队的规划可取消并共享并行配额，异常重启不再调用规划器',async t=>{
  const {store}=scene(t)
  store.config.parallel=1
  const planner=new Planner(store,(_,p,signal)=>delay(2500,output,{signal}))
  const p=requestPlan(store,input)
  const q=requestPlan(store,input)
  cancelPlan(store,q.id)
  planner.tick()
  approve(store,submit(store,{space:'api',prompt:'其他任务'}).id)
  assert.equal(claim(store),undefined)
  cancelPlan(store,p.id)
  planner.tick(true)
  await planner.current.task
  for(const item of [p,q]) assert.equal(getPlan(store,item.id).status,'cancelled')
  store.run("UPDATE plans SET status='running',stop=0 WHERE id=?",p.id)
  const next=new Planner(store,async()=>{assert.fail()})
  next.tick()
  assert.equal(getPlan(store,p.id).status,'failed')
  assert.equal(claim(store).status,'running')
})
