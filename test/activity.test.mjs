import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { acquire, Store } from '../src/store.mjs'
import { activityBuffer, activityLimits, attempts, currentActivity, executionEvents, pruneActivities } from '../src/activity.mjs'
import { cli, now } from '../src/common.mjs'
import { saveConfig } from '../src/settings.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { approve, beginDispatch, cancel, claim, feedback, recover, reviewTarget, settle, submit, verify } from '../src/jobs.mjs'
import { Workers } from '../src/execution.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { seedDemo } from '../src/demo.mjs'
import { asV4, fixture, until } from './fixture.mjs'

const queue = (store,space='api')=>approve(store,submit(store,{space,prompt:'请核对分页约定'}).id)
const page = (store,id,query)=>executionEvents(store,{id,...query})
const detail = (store,id)=>perform(store,'job',{id})
function start(store,space) {
  queue(store,space)
  const job=claim(store)
  assert.ok(beginDispatch(store,job,[]))
  return job
}
function batch(store,runId,rows) {
  const buffer=activityBuffer(store,runId)
  for (const row of rows) buffer.push(row)
  store.tx(buffer.close())
}
const read = (id,path='docs/分页.md')=>({type:'tool_started',toolCallId:'t'+id,metadata:{action:'read',path}})

test('v3 升级持有 daemon.lock，保留历史、旧审批、任务占用和外键，不回填虚假事件',t=>{
  const {home,store,local}=fixture(t)
  local()
  const old=start(store)
  settle(store,old.id,'succeeded','升级前的回答')
  const held=start(store)
  const next=queue(store)
  asV4(store)
  store.db.exec('DROP TABLE execution_events; DROP TABLE execution_runs; ALTER TABLE spaces DROP COLUMN output; PRAGMA user_version=3')
  const unlock=acquire(store)
  try {
    assert.throws(()=>new Store(home),/停止旧版/)
    assert.equal(store.one('PRAGMA user_version').user_version,3)
    assert.ok(!store.one("SELECT 1 FROM sqlite_schema WHERE name='execution_runs'"))
  } finally { unlock() }
  const upgraded=new Store(home)
  try {
    assert.equal(upgraded.one('PRAGMA user_version').user_version,5)
    assert.deepEqual(upgraded.many('PRAGMA foreign_key_check'),[])
    assert.equal(upgraded.space('api').output,'auto')
    const job=detail(upgraded,old.id)
    assert.equal(job.result,'升级前的回答')
    assert.deepEqual(job.attempts,[])
    assert.equal(job.activity,null)
    assert.deepEqual(page(upgraded,old.id).events,[])
    recover(upgraded)
    assert.equal(upgraded.job(held.id).status,'unverified')
    assert.equal(claim(upgraded),undefined)
    verify(upgraded,held.id,{stopped:true})
    const run=claim(upgraded)
    assert.equal(run.id,next.id)
    assert.ok(run.runId)
    assert.equal(page(upgraded,next.id).events[0].type,'run_started')
  } finally { upgraded.close() }
})

test('同一任务退回重审分配新的执行 ID，迟到的旧请求不能交付、写活动或结束新尝试',t=>{
  const {store,local}=fixture(t)
  local()
  queue(store)
  const initial=claim(store)
  reviewTarget(store,initial)
  approve(store,initial.id)
  const latest=claim(store)
  assert.equal(latest.id,initial.id)
  assert.notEqual(initial.runId,latest.runId)
  assert.throws(()=>beginDispatch(store,initial,[]),/失效/)
  reviewTarget(store,initial)
  batch(store,initial.runId,[read(9)])
  assert.deepEqual(page(store,initial.id,{runId:initial.runId}).events.map(e=>e.type),['run_started','run_completed'])
  assert.equal(page(store,latest.id).runId,latest.runId)
  assert.ok(beginDispatch(store,latest,[]))
  assert.deepEqual(detail(store,latest.id).attempts.map(r=>r.status),['running','proposed'])
  assert.equal(page(store,latest.id).lastSeq,2)
  const other=queue(store)
  assert.throws(()=>page(store,other.id,{runId:latest.runId}),/没有这次/)
  for(const query of [{limit:0},{limit:101},{limit:0.1},{runId:1},{after:-1},{before:''},{after:1,before:3}])
    assert.throws(()=>page(store,other.id,query))
})

test('活动和终态在同一事务回滚，重试提交不跳号或重复，查询只取白名单字段',t=>{
  const {store,local}=fixture(t)
  local()
  const {id,runId}=start(store)
  const buffer=activityBuffer(store,runId)
  const secret='private-envelope'
  for (const type of ['run_completed','run_verified','input_permitted','run_unverified','__proto__','constructor'])
    buffer.push({type,status:'succeeded',jobId:9,evidence:'target_exit'})
  buffer.push({...read(1),seq:99,id:secret,runId:secret,metadata:{action:'read',path:'/Users/'+secret,argv:secret},summary:secret})
  buffer.push({...read(2),status:secret,summary:secret,agent:secret,output:secret})
  buffer.push({...read(3),toolCallId:secret})
  buffer.push({type:'tool_completed',toolCallId:'t2',metadata:{action:'read',path:'../'+secret},durationMs:secret})
  buffer.push({type:'warning',metadata:{token:secret},summary:secret})
  buffer.push({type:'usage_updated',metadata:{inputTokens:17,outputTokens:-7,cacheReadTokens:secret,env:secret}})
  const flush=buffer.close()
  buffer.push(read(4))
  assert.equal(page(store,id).lastSeq,2)
  assert.throws(()=>store.tx(()=>{
    flush()
    settle(store,id,'succeeded','测试')
    throw Error('回滚')
  }),/回滚/)
  assert.equal(page(store,id).lastSeq,2)
  assert.equal(store.job(id).status,'running')
  store.tx(flush)
  const page1=page(store,id)
  assert.equal(page1.lastSeq,7)
  assert.deepEqual(page1.events.map(e=>e.seq),[1,2,3,4,5,6,7])
  assert.deepEqual(page1.events.at(-1).metadata,{inputTokens:17})
  assert.equal(page1.events[4].durationMs,null)
  assert.equal(page1.events[3].metadata.path,'docs/分页.md')
  assert.equal(new Set(page1.events.map(e=>e.id)).size,7)
  assert.ok(page1.events.every(e=>e.runId===runId && e.jobId===id && e.agent==='codex'))
  assert.doesNotMatch(JSON.stringify(store.many('SELECT * FROM execution_events')),/private-envelope|\/Users/)
  assert.equal(currentActivity(store,id).activeCount,1)
  settle(store,id,'succeeded','测试')
  store.tx(flush)
  assert.equal(currentActivity(store,id).activeCount,0)
  assert.equal(page(store,id).lastSeq,8)
  assert.equal(store.one("SELECT count(*) AS n FROM events WHERE source='agent'").n,1)
})

test('低频提交、并行活动、锁竞争不阻塞、桌宠只接收计数，其他客户端可在执行期间读到最新活动',async t=>{
  const {home,local,store}=fixture(t)
  local()
  store.set('smartBubbles',{enabled:true,tone:'warm',agent:'codex'})
  const {id,runId}=start(store)
  const other=new Store(home)
  const buffer=activityBuffer(store,runId)
  const priorCount=store.one('SELECT count(*) n FROM events').n
  try {
    other.db.exec('BEGIN IMMEDIATE')
    buffer.push(read(1,'src/private-name.js'))
    buffer.push(read(2,'项目/说明.md'))
    assert.equal(page(store,id).lastSeq,2)
    const before=performance.now()
    await delay(activityLimits.interval+90)
    assert.ok(performance.now()-before<1200,'活动定时器不应等满 1500 ms 的数据库锁超时')
    assert.equal(store.one('PRAGMA busy_timeout').timeout,1500)
    assert.equal(page(other,id).lastSeq,2)
    other.db.exec('ROLLBACK')
    await until(()=>page(other,id).lastSeq===4)
    const state=snapshot(other)
    assert.equal(state.counts.tools,2)
    assert.equal(state.monitor.running[0].activity.activeTool.summary,'读取文件 项目/说明.md')
    assert.match(state.bubble.hover,/2 项工具/)
    assert.doesNotMatch(JSON.stringify([state.bubble,state.counts]),/private-name|项目\/说明|分页约定|src\/|\.md/)
    buffer.push({...read(1),type:'tool_completed',status:'failed'})
    await until(()=>page(other,id).lastSeq===5)
    const later=snapshot(other)
    assert.equal(later.counts.issues,1)
    assert.equal(later.counts.tools,1)
    assert.match(later.bubble.hover,/异常/)
    assert.equal(later.bubble.id,state.bubble.id)
    assert.equal(other.one('SELECT count(*) n FROM events').n,priorCount)
  } finally {
    if (other.db.isTransaction) other.db.exec('ROLLBACK')
    other.close()
    store.tx(buffer.close())
  }
})

test('游标分页、批次削峰和每次 512 条上限，过期清理不影响任务、占用或通知',t=>{
  const {store,local}=fixture(t)
  local()
  const {id,runId}=start(store)
  const row={type:'message_completed'}
  batch(store,runId,Array(2000).fill(row))
  const first=page(store,id)
  assert.ok(first.lastSeq<=activityLimits.batch+3)
  assert.equal(page(store,id,{after:2,limit:1}).events[0].type,'warning')
  for(let i=0;i<6;i++) batch(store,runId,Array(100).fill(row))
  const tail=page(store,id,{limit:5})
  assert.equal(tail.truncated,true)
  assert.equal(tail.firstSeq,tail.lastSeq-511)
  assert.equal(tail.events.length,5)
  assert.equal(tail.events.at(-1).seq,tail.lastSeq)
  assert.ok(tail.hasEarlier && !tail.hasMore)
  const earlier=page(store,id,{before:tail.events[0].seq,limit:3})
  assert.equal(earlier.nextSeq,tail.lastSeq-5)
  assert.deepEqual(page(store,id,{after:earlier.nextSeq}).events,tail.events)
  assert.ok(earlier.hasMore)
  const after=page(store,id,{after:0,limit:100})
  assert.equal(after.events.length,100)
  assert.equal(after.events[0].seq,tail.firstSeq)
  assert.ok(!after.hasEarlier && after.hasMore)
  assert.equal(page(store,id,{after:tail.nextSeq}).events.length,0)
  assert.equal(page(store,id,{after:tail.nextSeq+20}).nextSeq,tail.nextSeq+20)
  const future=now()+31*86400000
  pruneActivities(store,future)
  assert.equal(page(store,id).runId,runId)
  settle(store,id,'succeeded','长期保留')
  local('second')
  const held=start(store,'second')
  recover(store)
  assert.equal(store.job(held.id).status,'unverified')
  const notifications=store.one('SELECT count(*) AS n FROM events').n
  pruneActivities(store,future)
  assert.deepEqual(attempts(store,id),[])
  assert.equal(store.job(id).result,'长期保留')
  assert.equal(store.one('SELECT count(*) n FROM execution_events WHERE run_id=?',runId).n,0)
  assert.equal(store.one('SELECT count(*) n FROM events').n,notifications)
  assert.equal(page(store,held.id).events.at(-1).type,'run_unverified')
  verify(store,held.id,{stopped:true})
  assert.equal(page(store,held.id).events.at(-1).type,'run_verified')
  pruneActivities(store,future)
  assert.deepEqual(attempts(store,held.id),[])
})

test('连续完成超过保留上限时优先淘汰最早已结束的执行，任务结果可独立读取',t=>{
  const {store,local}=fixture(t)
  local()
  store.tx(()=>{
    for(let i=0;i<activityLimits.closed+2;i++) {
      const job=start(store)
      settle(store,job.id,'succeeded','结果 '+job.id)
    }
  })
  assert.equal(store.one('SELECT count(*) n FROM execution_runs').n,activityLimits.closed)
  assert.equal(store.one('SELECT count(*) n FROM execution_events').n,activityLimits.closed*3)
  assert.deepEqual(attempts(store,1),[])
  assert.deepEqual(attempts(store,2),[])
  assert.equal(attempts(store,3).length,1)
  assert.equal(store.job(1).result,'结果 1')
})

test('模拟历史和普通数据库分离，工作区输出方式受审批保护',t=>{
  const {store,local,root}=fixture(t)
  const demo=new Store(join(root,'demo'))
  try {
    seedDemo(demo)
    const rows=page(demo,2)
    assert.ok(rows.simulated && rows.events.some(e=>e.type==='tool_started'))
    assert.ok(rows.events.every((e,i,all)=>!i || e.timestamp>=all[i-1].timestamp))
    assert.equal(rows.events.at(-1).type,'run_completed')
  } finally {demo.close()}
  assert.equal(store.one('SELECT count(*) n FROM execution_runs').n,0)
  local()
  const proposed=queue(store)
  assert.throws(()=>saveSpace(store,{id:'api',output:'text'},true),/排队中/)
  // A stale client bypassing the editor must still fail the approval check.
  store.run("UPDATE spaces SET output='text' WHERE id='api'")
  assert.equal(claim(store),undefined)
  assert.equal(store.job(proposed.id).status,'proposed')
  assert.deepEqual(attempts(store,proposed.id),[])
  approve(store,proposed.id)
  const next=claim(store)
  assert.equal(page(store,next.id).protocol,'text')
  assert.equal(page(store,next.id).simulated,false)
  assert.throws(()=>saveSpace(store,{id:'api',output:'unsupported'},true),/输出方式/)
})

function commands({root,home}) {
  const opts={cwd:root,env:{PATH:'/usr/bin:/bin',HOME:root,SUPER_POKEMON_HOME:home},timeout:8000,encoding:'utf8'}
  const call=(...args)=>spawnSync(process.execPath,[cli,...args.map(String)],opts)
  const json=(...args)=>{
    const result=call(...args)
    assert.equal(result.status,0,result.stderr)
    return JSON.parse(result.stdout)
  }
  return {call,json,opts}
}

test('spm events 兼容通知，命令行可按执行和序号翻页、跟随至待核实，配置损坏仍可查询',async t=>{
  const tree=fixture(t)
  const {home,local,store}=tree
  const {call,json,opts}=commands(tree)
  local()
  assert.equal(json('space','edit','api','--output','text').output,'text')
  assert.equal(json('space','edit','api','--output','auto').output,'auto')
  const {id}=queue(store)
  assert.deepEqual(json('events',id).events,[])
  const follow=spawn(process.execPath,[cli,'events',String(id),'--follow','--after','0','--limit','1'],opts)
  t.after(()=>{if(follow.exitCode==null) follow.kill()})
  let log='',err=''
  follow.stdout.setEncoding('utf8').on('data',data=>{log+=data})
  follow.stderr.setEncoding('utf8').on('data',data=>{err+=data})
  const done=once(follow,'close')
  await delay(200)
  const run=claim(store)
  beginDispatch(store,run,[])
  batch(store,run.runId,[read(1),read(2)])
  await until(()=>log.includes('tool_started'))
  const live=json('job',id)
  assert.equal(live.activity.activeCount,2)
  assert.equal(live.attempts[0].runId,run.runId)
  batch(store,run.runId,[{type:'agent_completed'}])
  recover(store)
  const [code]=await done
  assert.equal(code,0,err)
  const rows=log.trim().split('\n').map(row=>JSON.parse(row))
  assert.deepEqual(rows.map(e=>e.seq),[1,2,3,4,5,6])
  assert.equal(rows.at(-1).type,'run_unverified')
  assert.ok(rows.every(e=>e.runId===run.runId && e.simulated===false))
  const events=json('events')
  assert.ok(events.some(e=>e.job===id && e.source==='agent'))
  assert.ok(events.every(e=>!e.runId))
  assert.equal(json('events',id,'--before',5,'--limit',1).events[0].seq,4)
  assert.equal(json('events',id,'--run-id',run.runId,'--after',4).events.length,2)
  for(const args of [['--follow'],[id,'--before',4,'--follow'],[id,'--limit','0'],[id,'--after','1e3'],
    [id,'--run-id','invalid'],[id,'--after','0','--before','2'],[id,'extra']])
    assert.equal(call('events',...args).status,1)
  writeFileSync(join(home,'config.json'),'{ "private-broken":')
  assert.equal(json('events',id).runStatus,'unverified')
  assert.equal(json('job',id).activity.latest.type,'run_unverified')
  assert.doesNotMatch(JSON.stringify(json('events',id)),/private-broken/)
})

function installAgent(t,agent,script) {
  const tree=fixture(t)
  const saved=process.env
  process.env={HOME:tree.root,PATH:tree.root+':/usr/bin:/bin'}
  t.after(()=>{process.env=saved})
  writeFileSync(join(tree.root,agent),'#!'+process.execPath+'\n'+script,{mode:0o700})
  tree.local('api',{agent})
  return tree
}

test('无工作台时 daemon 逐步消费超过 2 MB 的流，重新打开仅看到脱敏摘要，最终答案单独提取记忆与反馈',async t=>{
  const answer='分页已核对 🍃\nAuthorization: Bearer private-auth\nSUPER_POKEMON_NOTE {"kind":"knowledge","body":"翻页时保留服务端游标。"}'
  const tree=installAgent(t,'claude',[
    "const fs=require('node:fs')",
    "const input=fs.readFileSync(0,'utf8')",
    "if(!input.includes('请核对分页约定') || !process.argv.includes('stream-json')) process.exit(5)",
    "function send(e) { console.log(JSON.stringify(e)) }",
    "send({type:'system',subtype:'init',env:{API_KEY:'private-env'}})",
    "send({type:'assistant',message:{content:[{type:'tool_use',id:'private-id',name:'Read',input:{file_path:'src/page.ts'}}]}})",
    "const token=JSON.stringify({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'private-output'}}})+'\\n'",
    "process.stdout.write(token.repeat(24000))",
    "const timer=setInterval(()=>{",
    "  if(!fs.existsSync('continue')) return",
    "  clearInterval(timer)",
    "  send({type:'user',message:{content:[{type:'tool_result',tool_use_id:'private-id',content:'private-file'}]}})",
    "  const final=Buffer.from(JSON.stringify({type:'result',subtype:'success',is_error:false,result:"+JSON.stringify(answer)+"}))",
    "  let i=0",
    "  const next=()=>{ if(i<final.length) process.stdout.write(final.subarray(i,++i),next) }",
    "  next()",
    "},30)",
    "setTimeout(()=>process.exit(8),12000).unref()",
  ].join('\n'))
  const {store,home,note}=tree
  const n=note('api','分页约定采用游标')
  const {id}=queue(store)
  const daemon=startDaemon(store,{headless:true,pollMs:100})
  try {
    await until(()=>currentActivity(store,id)?.latest.type==='message_delta',7000)
    const second=new Store(home)
    try {
      const view=detail(second,id)
      assert.equal(view.status,'running')
      assert.equal(view.result,'')
      assert.equal(view.activity.activeCount,1)
      assert.equal(page(second,id).events.filter(e=>e.type==='message_delta').length,1)
      assert.equal(second.one('SELECT count(*) n FROM sessions').n,0)
    } finally {second.close()}
    writeFileSync(join(store.space('api').root,'continue'),'go')
    await until(()=>store.job(id).status!=='running')
    const job=store.job(id)
    assert.equal(job.status,'succeeded',job.error)
    assert.match(job.result,/分页已核对 🍃/)
    assert.doesNotMatch(job.result,/SUPER_POKEMON_NOTE|tool_result|private-/)
    const candidate=store.one("SELECT * FROM notes WHERE job=? AND status='pending'",id)
    assert.equal(candidate.body,'翻页时保留服务端游标。')
    feedback(store,id,'useful')
    assert.equal(store.one('SELECT useful FROM notes WHERE id=?',n.id).useful,1)
    const rows=page(store,id).events
    assert.ok(rows.length<15)
    assert.deepEqual(rows.slice(-2).map(e=>e.type),['agent_completed','run_completed'])
    assert.doesNotMatch(JSON.stringify(rows)+JSON.stringify(store.many('SELECT * FROM events')),/private-|tool_use_id/)
  } finally {await daemon.close()}
  const reopened=new Store(home)
  try { assert.equal(page(reopened,id).runStatus,'succeeded') }
  finally {reopened.close()}
})

test('本机声明完成后进程仍存活，取消或超时都不采纳提前返回的结果',async t=>{
  const {store}=installAgent(t,'codex',[
    "require('node:fs').readFileSync(0)",
    "console.log(JSON.stringify({type:'turn.started'}))",
    "console.log(JSON.stringify({type:'item.completed',item:{id:'msg',type:'agent_message',text:'提前答复'}}))",
    "console.log(JSON.stringify({type:'turn.completed'}))",
    "setTimeout(()=>process.exit(0),10000)",
  ].join('\n'))
  saveConfig(store,{timeoutSeconds:2})
  const workers=new Workers(store)
  try {
    for (const status of ['cancelled','failed']) {
      const {id}=queue(store)
      workers.tick()
      const running=workers.active.get(id).task
      await until(()=>currentActivity(store,id)?.latest.type==='agent_completed')
      assert.equal(store.job(id).status,'running')
      assert.equal(store.job(id).result,'')
      if (status==='cancelled') {
        cancel(store,id)
        workers.tick()
      }
      await running
      const job=detail(store,id)
      assert.equal(job.status,status)
      assert.equal(job.result,'')
      assert.ok(job.dispatch.released)
      assert.equal(job.activity.latest.type,'run_completed')
      assert.equal(job.activity.latest.status,status)
      if (status==='failed') {
        assert.equal(job.execution.issue,'timeout')
        assert.match(job.activity.latest.summary,/超时/)
      }
    }
  } finally {await workers.close()}
})

test('实时跟随的下游提前关闭时正常退出，不结束正在执行的任务',async t=>{
  const tree=fixture(t)
  const {local,store}=tree
  local()
  const job=start(store)
  const follow=spawn(process.execPath,[cli,'events',String(job.id),'--follow'],commands(tree).opts)
  t.after(()=>{if(follow.exitCode==null) follow.kill()})
  const done=once(follow,'close')
  let err=''
  follow.stderr.setEncoding('utf8').on('data',data=>{err+=data})
  await once(follow.stdout,'data')
  follow.stdout.destroy()
  batch(store,job.runId,[read(1)])
  const [code]=await done
  assert.equal(code,0,err)
  assert.equal(store.job(job.id).status,'running')
  const jobEnd=settle(store,job.id,'failed','非成功状态不展示提前返回的结果','失败',null,'local_exit')
  assert.equal(jobEnd.result,'')
})
