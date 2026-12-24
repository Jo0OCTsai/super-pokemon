import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fixture } from './fixture.mjs'
import { sample, conversation } from './progress-fixture.mjs'
import { setupMission, workflow, implement } from './mission-fixture.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { Store } from '../src/store.mjs'
import { progressNotice } from '../src/progress-tips.mjs'
import { progressReader } from '../src/progress-reader.mjs'
import { setSemanticRouting } from '../src/settings.mjs'
import { saveWorkflow } from '../src/missions.mjs'
import { missionReport } from '../src/mission-report.mjs'

test('M5 桌宠仅接收白名单场景，静音、间隔、消费去重、重开及已处理状态',t=>{
  const {store:db,local}=fixture(t)
  local('secret',{label:'PRIVATE_PROJECT'})
  const emit=(j,kind)=>{
    const n=db.emit({source:'agent',space:'secret',key:'status-'+j.id,job:j.id,kind,title:'PRIVATE_TITLE',body:'PRIVATE_BODY'})
    return db.one('SELECT * FROM events WHERE id=?',n)
  }
  const job=sample(db,'secret','proposed')
  const e=emit(job,'proposal')
  assert.deepEqual(progressNotice(db,e),{id:e.id,count:1,scene:'confirm',show:true})
  for (const key of ['quiet','hidden','taskTips','progressTips']) {
    const value=key==='quiet'?Date.now()+90000:key==='hidden'
    db.set(key,value)
    assert.equal(progressNotice(db,e).show,false)
    assert.equal(perform(db,'progressNotified',{id:e.id}),false)
    db.set(key,key==='quiet'?0:!value)
  }
  assert.equal(progressNotice(db,e,e.created+30001).show,false)
  const item=perform(db,'progressQuery',{view:'current'}).items[0]
  perform(db,'progressChoice',{key:item.key,condition:item.condition,decision:'later'})
  assert.ok(!progressNotice(db,e).show)
  perform(db,'progressChoice',{key:item.key,condition:item.condition,decision:'restore'})
  assert.equal(perform(db,'progressNotified',{id:e.id}),true)
  assert.equal(perform(db,'progressNotified',{id:e.id}),false)
  assert.equal(db.job(job.id).status,'proposed')
  const other=new Store(db.home)
  try { assert.equal(progressNotice(other,e).show,false) } finally {other.close()}
  const edited=sample(db,'secret','succeeded',{events:[{action:'write'}]})
  const event=emit(edited,'success')
  assert.ok(!progressNotice(db,event).show)
  assert.throws(()=>perform(db,'progressInterval',{minutes:0}))
  perform(db,'progressInterval',{minutes:1})
  db.set('progressLastNotice',{id:e.id,at:Date.now()-61000})
  const notice=snapshot(db).progressNotice
  assert.deepEqual(notice,{id:event.id,count:1,scene:'verify',show:true})
  assert.doesNotMatch(JSON.stringify(notice),/PRIVATE|secret|Users|codex/)
  perform(db,'progressConfirm',{...perform(db,'progressConfirm',{job:edited.id}),decision:'accept'})
  assert.ok(!progressNotice(db,event).show)
  const late=emit(sample(db,'secret','unverified'),'error')
  assert.equal(progressNotice(db,late).scene,'unverified')
  db.run("UPDATE jobs SET status='cancelled' WHERE id=?",job.id)
  assert.ok(!progressNotice(db,e).show)
})

test('M5 按本地日历跨越 23/25 小时夏令时和周一零点',()=>{
  const url=new URL('../src/progress-time.mjs',import.meta.url)
  const code=`import {timeRange} from '${url.href}'
    const days=['2026-03-08','2026-11-01'].map(from=>timeRange({period:'custom',from,to:from}))
    console.log(JSON.stringify(days.map(d=>[(d.end-d.start)/3600000,timeRange({period:'week'},d.end).start===d.end])))`
  const out=execFileSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',env:{...process.env,TZ:'America/Los_Angeles'}})
  assert.deepEqual(JSON.parse(out),[[23,true],[25,true]])
})

test('M5 会话首屏有界，保留不在首屏的运行项，早期来源可单项读取、分页并按原轮定位',t=>{
  const {store:db,local}=fixture(t)
  local()
  const live=conversation(db,'api')
  const first=live.turn('succeeded')
  live.turn('running')
  const old=conversation(db,'api','旧会话')
  old.turn('succeeded')
  const at=Date.now()
  db.run('UPDATE managed_sessions SET updated=?',at-5000)
  db.run("UPDATE managed_sessions SET lifecycle='archived' WHERE id=?",old.id)
  for (let i=0;i<189;i++) conversation(db,'api','会话 '+i)
  const state=snapshot(db)
  assert.equal(state.managedSessions.length,81)
  assert.ok(state.managedSessions.some(s=>s.id===live.id))
  assert.ok(state.managedSessions.every(s=>s.id!==old.id))
  const one=perform(db,'sessions',{window:true,id:old.id})
  assert.equal(one.items[0].id,old.id)
  assert.doesNotMatch(JSON.stringify(one),/PRIVATE_NATIVE|PRIVATE_TURN/)
  const ids=new Set(state.managedSessions.map(s=>s.id))
  let before=state.olderSessions
  while (before) {
    const p=perform(db,'sessions',{window:true,before})
    assert.ok(p.items.length<=80)
    for (const i of p.items) ids.add(i.id)
    before=p.next
  }
  assert.equal(ids.size,191)
  assert.equal(perform(db,'sessions').length,ids.size)
  const result=perform(db,'progressQuery').items.find(i=>i.session===live.id)
  assert.ok(result.facts.some(f=>f.job===first.id && f.position===1))
  assert.equal(result.position,2)
})

test('M5 清理已归档会话后，保留执行摘要，移除提醒偏好，原轮次不再分裂成普通待办',t=>{
  const {store:db,local}=fixture(t)
  local()
  const talk=conversation(db,'api','PRIVATE_CLEARED')
  const first=talk.turn('succeeded',{events:[{action:'edit'}]})
  talk.turn('succeeded')
  db.run("UPDATE managed_sessions SET lifecycle='archived' WHERE id=?",talk.id)
  db.run('INSERT INTO progress_edits(job,reported) VALUES(?,?)',first.id,Date.now())
  const current=()=>perform(db,'progressQuery',{view:'current'})
  const {key,condition}=current().items[0]
  perform(db,'progressChoice',{key,condition,decision:'pin'})
  assert.ok(current().items[0].priority)
  perform(db,'changeSession',{id:talk.id,action:'clear'})
  assert.equal(current().total,0)
  assert.equal(perform(db,'progressQuery').counts.work,0)
  assert.doesNotMatch(perform(db,'progressReport').markdown,/CLEARED|交互会话|PRIVATE/)
  assert.equal(db.one('SELECT count(*) n FROM progress_choices').n,0)
  assert.equal(db.one('SELECT count(*) n FROM progress_edits').n,0)
  assert.equal(db.one("SELECT count(*) n FROM execution_records WHERE kind='job'").n,2)
})

test('M5 范围含糊必须澄清，空选择拒绝，工作进程不可调用进展接口',async t=>{
  const {store:db,local}=fixture(t)
  local('console')
  local('mobile')
  sample(db,'console')
  sample(db,'mobile')
  const call=(which,data={})=>perform(db,'progress'+which,data)
  assert.ok(call('Intent',{prompt:'帮我整理这几个项目的开发周报。'}).clarify)
  assert.equal(call('Query',{spaces:['console']}).total,1)
  assert.equal(call('Report',{spaces:['console']}).count,1)
  for (const options of [{spaces:[]},{scope:'selected'},{scope:'recent',spaces:[]},{scope:'all',spaces:['console']}])
    for (const method of ['Query','Report']) assert.throws(()=>call(method,options),/范围|选择/)
  const previous=process.env.SUPER_POKEMON_WORKER
  process.env.SUPER_POKEMON_WORKER='1'
  try {
    for (const method of ['Query','Home','Report','Choice','Intent','Confirm','Tips','Notified','Interval','Plan','Collaboration','GitPreview'])
      assert.throws(()=>call(method,{on:false,minutes:10}),/执行进程/)
    await assert.rejects(call('GitInspect'),/执行进程/)
  } finally {
    if (previous===undefined) delete process.env.SUPER_POKEMON_WORKER
    else process.env.SUPER_POKEMON_WORKER=previous
  }
})


test('M5 受控程序失败和返工，旧报告丢失资格，修订继承同一成果不重复，重启沿用人工授权边界',async t=>{
  const script=implement.replace("'export const enabled = true\\n'", "text.includes('上次需要修正')?'export const enabled = true\\n':'export const enabled = false\\n'")
  const f=await setupMission(t,{agents:{codex:{bin:process.execPath,args:['-e',script]}}})
  const db=f.db,query=(options={})=>perform(db,'progressQuery',options)
  const item=()=>{
    const q=query()
    assert.equal(q.counts.work,1)
    return q.items.find(i=>i.id===f.id)
  }
  let d=f.start()
  try {
    f.approve()
    f.act('start')
    await f.acceptArtifact('dev')
    const old=f.attempt('dev')
    await f.allow('test')
    await f.waitFor('test','failed')
    const failed=item()
    assert.equal(failed.state,'blocked')
    assert.ok(failed.testFailed && failed.needsVerify && failed.needsReview)
    assert.equal(failed.step,'test')
    assert.deepEqual(failed.dependents,['review'])
    assert.match(failed.suggestion.reason,/review/)
    assert.equal(query({filter:'testFailed'}).total,1)
    const failure=failed.facts.find(f=>f.kind==='testFail')
    assert.match(failure.text,/退出码 1/)
    assert.deepEqual(failure.inputs,[old.artifact])
    assert.equal(snapshot(db).progressNotice?.scene,'testFailed')
    const before={key:failed.key,condition:failed.condition,decision:'never'}
    perform(db,'progressChoice',before)
    f.act('rework',{step:'test',seal:f.version().seal,stepGeneration:f.cursor('test').generation,instruction:'修正开关默认值'})
    await d.close()
    d=f.start()
    await f.waitFor('dev','waiting_handoff')
    assert.equal(query({filter:'testFailed'}).total,0)
    assert.equal(item().hidden,false)
    assert.throws(()=>perform(db,'progressChoice',before),/变化/)
    assert.equal(query({filter:'completed'}).total,0)
    await f.allow('dev')
    await f.acceptArtifact('dev')
    const fixed=f.attempt('dev')
    await f.allow('test')
    await f.waitFor('review','waiting_handoff')
    assert.equal(item().needsVerify,false)
    assert.ok(item().needsReview)
    await f.allow('review')
    await f.waitFor(null,'awaiting_acceptance')
    const original=missionReport(db,f.id)
    const rev=await saveWorkflow(db,f.id,{generation:f.mission().generation,workflow:{...workflow,summary:'补充默认值核对范围'}})
    assert.deepEqual(rev.diff.affected,[])
    assert.equal(item().revision,2)
    f.approve({execute:[]})
    f.act('start')
    await f.waitFor(null,'awaiting_acceptance')
    assert.throws(()=>f.act('accept',{report:original.digest}),/报告/)
    assert.equal(query().counts.completed,0)
    f.act('accept',{report:missionReport(db,f.id).digest})
    const final=item()
    assert.equal(final.state,'completed')
    assert.equal(query().counts.completed,1)
    assert.equal(final.needsReview,false)
    assert.equal(final.needsVerify,false)
    assert.ok(!final.facts.some(f=>f.kind==='testFail' || f.artifact===old.artifact))
    for (const type of ['developed','testPass','reviewPass','final']) assert.equal(final.facts.filter(f=>f.kind===type).length,1)
    assert.deepEqual(final.facts.find(f=>f.kind==='testPass').inputs,[fixed.artifact])
    assert.equal(final.facts.find(f=>f.kind==='developed').version,1)
    assert.equal(query({view:'current'}).total,0)
    assert.equal(db.one("SELECT count(*) n FROM jobs WHERE origin='mission.step'").n,5)
    db.run('UPDATE step_attempts SET stale=1 WHERE id=?',fixed.id)
    assert.equal(item().state,'record')
    assert.equal(query().counts.completed,0)
  } finally {await d.close()}
})


test('M5 CLI 进展问题在建副本和语义路由前返回，执行与提示词歧义需单独消解',t=>{
  const {root,home,store:db,local}=fixture(t)
  local('console')
  local('mobile')
  sample(db,'console','failed',{prompt:'PRIVATE_CONSOLE'})
  sample(db,'mobile','succeeded',{prompt:'ONLY_MOBILE'})
  setSemanticRouting(db,{enabled:true,spaces:['console','mobile'],agent:'codex'})
  const cli=fileURLToPath(new URL('../bin/super-pokemon.mjs',import.meta.url))
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,'--home',home,...args],{
    cwd:root,encoding:'utf8',env:{HOME:root,PATH:root},stdio:['ignore','pipe','pipe']}))
  const intent=run('suggest','最近项目进展怎么样')
  assert.equal(intent.kind,'progress')
  assert.equal(intent.result,undefined)
  assert.ok(run('ask','帮我整理这几个项目的开发周报').intent.clarify)
  const response=run('ask','今天的工作总结','--space','mobile')
  assert.match(response.result.markdown,/ONLY\\?_MOBILE/)
  assert.doesNotMatch(JSON.stringify(response),/PRIVATE/)
  assert.equal(run('ask','帮我看看还有什么没有做完。').result.items[0].state,'blocked')
  assert.throws(()=>run('ask','看看最近进展','--space','console','--run'),/as-task/)
  for (const table of ['environments','missions','jobs'])
    assert.equal(db.one('SELECT count(*) n FROM '+table).n,table==='jobs'?2:0)
  const draft=run('ask','看看最近进展','--space','console','--as-task','--rules-only')
  assert.equal(draft.status,'proposed')
})

test('M5 独立只读连接跟随多端更新、拒绝写操作和未知动作、关闭后可重建',async t=>{
  const {store,local}=fixture(t)
  local('mobile')
  local('console')
  sample(store,'console','failed',{prompt:'PRIVATE_CONSOLE'})
  const reader=progressReader(store)
  const scope={scope:'selected',spaces:['mobile']}
  try {
    assert.equal((await reader.read('progressQuery',scope)).total,0)
    await assert.rejects(reader.read('progressChoice',{}),/仅可读取/)
    await assert.rejects(reader.read('constructor'),/仅可读取/)
    const peer=new Store(store.home)
    try {sample(peer,'mobile','unverified')} finally {peer.close()}
    const view=await reader.read('progressQuery',scope)
    assert.equal(view.counts.unverified,1)
    assert.doesNotMatch(JSON.stringify(view),/PRIVATE_|console/)
    const home=await reader.read('progressHome')
    assert.equal(home.counts.blocked,2)
    await reader.close()
    const report=await reader.read('progressReport',{...scope,share:true})
    assert.equal(report.count,1)
    assert.doesNotMatch(JSON.stringify(report),/PRIVATE_|console|mobile/)
  } finally {await reader.close()}
})

test('M5 同一原生会话后续回答不能冲掉早先变更，连接丢失优先提示待核实',t=>{
  const {store:db,local}=fixture(t)
  local()
  const s=conversation(db,'api')
  const edit=s.turn('succeeded',{events:[{action:'edit'}]})
  const reply=s.turn('succeeded')
  const query=()=>perform(db,'progressQuery',{view:'current'})
  const p=query()
  assert.equal(p.total,1)
  assert.equal(p.items[0].state,'verify')
  assert.equal(p.items[0].job,reply.id)
  assert.ok(p.items[0].facts.some(f=>f.kind==='edit' && f.job===edit.id && f.position===1 && f.seq===1))
  const live=s.turn('running')
  db.run("UPDATE job_dispatch SET connection='lost' WHERE job=?",live.id)
  assert.equal(query().items[0].state,'unverified')
  assert.equal(query().items[0].job,live.id)
})
