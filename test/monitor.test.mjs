import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { fixture } from './fixture.mjs'
import { Store } from '../src/store.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { submit, approve, cancel, retry, claim, settle, feedback, recover } from '../src/jobs.mjs'
import { requestPlan, cancelPlan, Planner } from '../src/plans.mjs'
import { Workers, ExecutionTimeout } from '../src/execution.mjs'
import { receive, sessionEvent } from '../src/events.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { suggest } from '../src/router.mjs'
import { executionMonitor } from '../src/monitor.mjs'

const detail=(store,id)=>perform(store,'job',{id})
const queue=(store,space)=>approve(store,submit(store,{space,prompt:'核对'+space+'工作区'}).id)
const dispatch=(store,data)=>perform(store,'dispatch',{...data,stamp:perform(store,'context',data).stamp})
const codes=row=>row.reasons.map(r=>r.code)
const online=store=>store.service('daemon','值守中','test')

test('监控计时由本地时钟驱动，隐藏后停止，重新显示时按实际时间恢复',()=>{
  let now=3600000, change, next
  const clock={dataset:{since:'1000'}}
  const clocks=[clock]
  const document={hidden:false,addEventListener(name,fn){
    assert.equal(name,'visibilitychange')
    change=fn
  }}
  const context={document,Date:{now:()=>now},$$:()=>clocks,
    clearTimeout(){next=undefined},setTimeout(fn,ms){assert.equal(ms,1000); next=fn}}
  runInNewContext(readFileSync(new URL('../web/monitor.js',import.meta.url),'utf8'),context)
  context.refreshClocks()
  assert.equal(clock.textContent,'59:59')
  now+=1000
  next()
  assert.equal(clock.textContent,'01:00:00')
  document.hidden=true
  change()
  assert.equal(next,undefined)
  now+=93000
  document.hidden=false
  change()
  assert.equal(clock.textContent,'01:01:33')
  assert.equal(typeof next,'function')
  clocks.pop()
  next()
  assert.equal(next,undefined)
})

test('工作台直接确认或保存草稿都保留规则分、原目标与改派结果',t=>{
  const {store,local}=fixture(t)
  local('api',{keywords:'分页',agent:'codex'})
  local('guide',{keywords:'手册',agent:'pi'})
  const prompt='检查分页'
  const data={prompt,space:'api',agent:'codex',score:999,route:{space:'guide',reason:'伪造依据'}}
  const a=dispatch(store,data)
  const original=detail(store,a.id).route.recommendation
  assert.deepEqual(original,{kind:'rules',code:'match',space:'api',score:12,margin:12,agent:'codex',
    agentSource:'workspace',reason:'命中关键词「分页」 +12'})
  assert.equal(a.reason,original.reason)
  const b=dispatch(store,{...data,space:'guide',agent:'pi'})
  const trace=detail(store,b.id).route
  assert.deepEqual(trace.recommendation,original)
  assert.deepEqual(trace.initial,{space:'guide',agent:'pi'})
  assert.deepEqual(trace.selected,trace.initial)
  assert.match(b.reason,/更改工作区和 Agent/)
  const c=perform(store,'propose',data)
  assert.equal(detail(store,c.id).execution,null)
  dispatch(store,{id:c.id,prompt:'核对手册中的游标',space:'guide',agent:'claude'})
  const edited=detail(store,c.id).route
  assert.deepEqual(edited.recommendation,original)
  assert.deepEqual(edited.initial,{space:'api',agent:'codex'})
  assert.deepEqual(edited.selected,{space:'guide',agent:'claude'})
  assert.equal(edited.promptEdited,true)
  assert.doesNotMatch(JSON.stringify(edited),/伪造依据|检查分页|核对手册/)
  const specified=dispatch(store,{...data,direct:true,space:'guide'})
  assert.equal(detail(store,specified.id).route.recommendation.kind,'direct')
  assert.equal(detail(store,specified.id).route.recommendation.score,undefined)
})

test('并列、弱匹配和空库不自动选目标，推荐变化使旧预览失效',t=>{
  const {store,local}=fixture(t)
  const data={prompt:'检查分页',space:'api',agent:'codex'}
  assert.equal(suggest(store,data.prompt).code,'empty')
  local('api',{keywords:'分页'})
  const {stamp}=perform(store,'context',data)
  local('other',{keywords:'分页'})
  assert.throws(()=>perform(store,'dispatch',{...data,stamp}),/预览/)
  assert.equal(store.one('SELECT count(*) n FROM job_routes').n,0)
  assert.equal(suggest(store,'无关主题').code,'weak')
  const job=perform(store,'propose',{prompt:data.prompt})
  assert.equal(job.space,null)
  assert.equal(claim(store),undefined)
  approve(store,job.id,{space:'other'})
  const route=detail(store,job.id).route
  assert.equal(route.recommendation.code,'tie')
  assert.equal(route.recommendation.margin,0)
  assert.equal(route.recommendation.score,12)
  assert.equal(route.initial.space,null)
  assert.equal(route.selected.space,'other')
})

test('会话目录、外部消息、配置复核和重试的路由来源各自保留',t=>{
  const {store,local}=fixture(t)
  const api=local('api',{keywords:'分页'})
  local('other',{agent:'pi'})
  const job=submit(store,{origin:'dsh',cwd:api.root,prompt:'查分页'})
  assert.equal(detail(store,job.id).route.recommendation.score,19)
  approve(store,job.id,{space:'other'})
  assert.equal(store.job(job.id).reason.includes('分页'),false)
  store.config.agents.pi={bin:'custom',args:['private-argument']}
  assert.equal(claim(store),undefined)
  const reviewed=detail(store,job.id)
  assert.equal(reviewed.status,'proposed')
  assert.equal(reviewed.route.reviews,1)
  assert.equal(reviewed.route.recommendation.space,'api')
  assert.equal(reviewed.execution,null)
  approve(store,job.id)
  assert.doesNotMatch(JSON.stringify(detail(store,job.id)),/private-argument/)
  cancel(store,job.id)
  const next=retry(store,job.id)
  assert.equal(next.status,'proposed')
  assert.equal(detail(store,next.id).route.recommendation.kind,'retry')
  assert.equal(detail(store,job.id).route.recommendation.kind,'rules')
  const event={key:'k1',title:'分发',task:{prompt:'核对分页',route:{score:999},reason:'伪造记录',status:'running'}}
  const external=receive(store,'feishu',event)
  assert.equal(external.status,'proposed')
  assert.equal(detail(store,external.id).route.recommendation.score,12)
  assert.equal(receive(store,'feishu',event),null)
  assert.equal(store.one('SELECT count(*) n FROM job_routes').n,3)
})

test('父目录展示全部占用者，独立目标可并行，暂停与配置异常不隐藏目录冲突',t=>{
  const {store,local}=fixture(t)
  const api=local('api')
  local('left',{root:join(api.root,'client')})
  local('right',{root:join(api.root,'tools')})
  saveSpace(store,{id:'remote',kind:'ssh',target:'studio',root:api.root})
  const a=queue(store,'left'), b=queue(store,'right'), c=queue(store,'api'), d=queue(store,'remote')
  assert.deepEqual(codes(executionMonitor(store).queued[0]),['offline'])
  online(store)
  assert.equal(claim(store).id,a.id)
  assert.equal(claim(store).id,b.id)
  const version=store.version()
  const load=executionMonitor(store)
  assert.equal(store.version(),version)
  assert.deepEqual(load.queued.map(r=>r.id),[c.id,d.id])
  assert.deepEqual(codes(load.queued[0]),['directory','directory','capacity'])
  assert.deepEqual(load.queued[0].reasons.filter(r=>r.job).map(r=>r.job).sort(),[a.id,b.id])
  assert.deepEqual(codes(load.queued[1]),['capacity'])
  assert.deepEqual(detail(store,c.id).execution.reasons,load.queued[0].reasons)
  assert.doesNotMatch(JSON.stringify(load),/studio|\/private\/|target|root|agents/)
  store.set('paused',true)
  store.service('daemon','配置异常，暂停分发','test')
  assert.deepEqual(codes(executionMonitor(store).queued[0]),['config','paused','directory','directory','capacity'])
  store.set('paused',false)
  online(store)
  settle(store,a.id,'succeeded','完成')
  assert.deepEqual(codes(executionMonitor(store).queued[1]),['waiting'])
  assert.equal(claim(store).id,d.id)
  settle(store,b.id,'succeeded','完成')
  assert.equal(claim(store).id,c.id)
})

test('并发名额包含运行中的规划，dsh 会话、待确认任务均不占名额',async t=>{
  const {store,local}=fixture(t)
  const api=local('api')
  local('other')
  online(store)
  sessionEvent(store,{id:'example',header:{cwd:api.root}},{seq:1,type:'turn/start'})
  const input={goal:'更新说明',spaces:['api'],planner:'pi'}
  const p=requestPlan(store,input), q=requestPlan(store,input)
  const planner=new Planner(store,(_,p,signal)=>delay(3000,'',{signal}))
  planner.tick()
  const a=queue(store,'api')
  assert.equal(a.id,p.id)
  assert.equal(claim(store).id,a.id)
  queue(store,'other')
  submit(store,{prompt:'待确认',space:'api'})
  const state=snapshot(store)
  assert.equal(state.sessions.length,1)
  assert.equal(state.monitor.running.length,2)
  assert.equal(state.monitor.running.find(r=>r.kind==='plan').timeoutSeconds,180)
  assert.equal(state.monitor.queued.length,2)
  assert.deepEqual(codes(state.monitor.queued.find(r=>r.kind==='plan')),['planner','capacity'])
  assert.deepEqual(codes(state.monitor.queued.find(r=>r.kind==='job')),['capacity'])
  assert.equal(claim(store),undefined)
  cancelPlan(store,q.id)
  cancelPlan(store,p.id)
  planner.tick(true)
  await planner.current.task
  const completed=executionMonitor(store).recent
  assert.equal(completed.length,2)
  assert.ok(completed.every(r=>r.kind==='plan' && r.status==='cancelled' && r.finished))
  assert.equal(completed.find(r=>r.id===q.id).started,null)
  assert.equal(detail(store,a.id).execution.finished,null)
  assert.equal(claim(store).space,'other')
})

test('反馈和配置变化不修改历史的开始、完成与超时上限，取消不伪造运行时间',t=>{
  const {store,local}=fixture(t)
  local()
  let clock=1000000
  t.mock.method(Date,'now',()=>clock)
  store.config.timeoutSeconds=42
  const a=queue(store,'api')
  clock+=2000
  claim(store)
  store.config.timeoutSeconds=300
  clock+=5000
  settle(store,a.id,'succeeded','正文不进监控摘要')
  clock+=120000
  feedback(store,a.id,'useful')
  const record=detail(store,a.id).execution
  assert.deepEqual({...record},{queued:1000000,started:1002000,finished:1007000,timeoutSeconds:42,issue:null})
  const b=queue(store,'api')
  clock+=1000
  cancel(store,b.id)
  const proposal=submit(store,{space:'api',prompt:'从未确认的任务'})
  cancel(store,proposal.id)
  const recent=executionMonitor(store).recent
  assert.deepEqual(recent.map(r=>r.id),[b.id,a.id])
  assert.equal(recent[0].started,null)
  assert.equal(recent[0].finished,clock)
  assert.doesNotMatch(JSON.stringify(recent),/正文不进监控摘要|从未确认的任务/)
})

test('超时使用独立类型标记，进程错误和中断能分开查看',async t=>{
  const {store,local}=fixture(t)
  local()
  const workers=new Workers(store,async()=>{throw new ExecutionTimeout('超时')})
  const a=queue(store,'api')
  workers.tick()
  await workers.active.get(a.id).task
  const failed=detail(store,a.id)
  assert.equal(failed.status,'failed')
  assert.equal(failed.execution.issue,'timeout')
  const b=queue(store,'api')
  claim(store)
  settle(store,b.id,'failed','','程序未安装，错误文本含有超时两字')
  assert.equal(detail(store,b.id).execution.issue,null)
  const c=queue(store,'api')
  claim(store)
  recover(store)
  assert.equal(detail(store,c.id).execution.issue,'interrupted')
  assert.equal(executionMonitor(store).running.length,0)
  await workers.close()
  const planner=new Planner(store,async()=>{throw new ExecutionTimeout('超时')})
  const p=requestPlan(store,{goal:'拆分',spaces:['api'],planner:'pi'})
  planner.tick()
  await planner.current.task
  const plan=perform(store,'plan',{id:p.id})
  assert.equal(plan.execution.issue,'timeout')
  assert.equal(plan.status,'failed')
  assert.equal(plan.steps.length,0)
})

test('元数据缺失的旧任务无评分与结束时间时不补算，多个新版客户端共享队列',t=>{
  const {store,home,local}=fixture(t)
  local('api',{keywords:'分页'})
  const old=queue(store,'api')
  const live=claim(store)
  settle(store,old.id,'succeeded','原始结果')
  const pending=queue(store,'api')
  const waiting=queue(store,'api')
  const plan=requestPlan(store,{goal:'旧版规划',spaces:['api'],planner:'codex'})
  const proposal=submit(store,{space:'api',prompt:'旧版提案'})
  store.run('UPDATE jobs SET reason=? WHERE id=?','原始备注',proposal.id)
  store.db.exec('DROP TABLE execution_records; DROP TABLE job_routes')
  const other=new Store(home)
  try {
    assert.equal(other.one('PRAGMA user_version').user_version,5)
    const view=detail(other,old.id)
    assert.equal(view.route,null)
    assert.equal(view.result,'原始结果')
    assert.equal(view.execution.started,live.started)
    assert.ok(view.execution.finished==null)
    assert.equal(executionMonitor(other).recent.length,0)
    // A plan and both jobs can share a millisecond and use independent IDs.
    const queued=executionMonitor(other).queued
    assert.deepEqual(queued.filter(r=>r.kind==='job').map(r=>r.id),[pending.id,waiting.id])
    assert.deepEqual(queued.filter(r=>r.kind==='plan').map(r=>r.id),[plan.id])
    assert.equal(claim(other).id,pending.id)
    settle(other,pending.id,'succeeded','接续执行')
    assert.equal(store.job(pending.id).result,'接续执行')
    assert.equal(detail(other,pending.id).execution.queued,pending.updated)
    assert.equal(detail(other,pending.id).route,null)
    cancel(other,waiting.id)
    cancelPlan(other,plan.id)
    assert.equal(detail(other,waiting.id).execution.queued,waiting.updated)
    assert.equal(perform(other,'plan',{id:plan.id}).execution.queued,plan.created)
    assert.equal(approve(other,proposal.id).reason,'原始备注')
  } finally { other.close() }
})

test('工作台列表截断不影响监控中的活动任务，历史按完成时刻限制为 50 条',t=>{
  const {store,local}=fixture(t)
  local()
  online(store)
  const running=store.tx(()=>{
    for(let i=0;i<52;i++) {
      const a=queue(store,'api')
      claim(store)
      settle(store,a.id,'succeeded','完成')
    }
    const live=queue(store,'api')
    claim(store)
    for(let i=0;i<201;i++) submit(store,{space:'api',prompt:'等待审批 '+i})
    return live
  })
  const state=snapshot(store)
  assert.equal(state.jobs.length,200)
  assert.equal(state.monitor.running[0].id,running.id)
  assert.equal(state.monitor.recent.length,50)
  assert.equal(state.monitor.recent[0].id,52)
  assert.equal(state.monitor.recent.at(-1).id,3)
})
