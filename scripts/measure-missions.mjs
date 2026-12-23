// Synthetic history lives only in this private demo store. The current
// workflow goes through the normal editor, grants, engine and report paths.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { Store } from '../src/store.mjs'
import { seedDemo } from '../src/demo.mjs'
import { snapshot } from '../src/app.mjs'
import { createMission, saveWorkflow, missionAction } from '../src/missions.mjs'
import { listMissions, missionBoard, missionDetail } from '../src/mission-view.mjs'
import { WorkflowEngine } from '../src/workflow-engine.mjs'
import { missionReport } from '../src/mission-report.mjs'

const home=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-workflow-scale-')))
const db=new Store(home)
const spec={goal:'验证长流程、待确认队列与分页',acceptance:['按序确认，允许中途关闭窗口'],
  scope:{spaces:['stream'],agents:['codex']},limits:{steps:64,parallel:1,seconds:30*86400}}
const workflow={title:'64 个检查点',summary:'用户依次检查',steps:Array.from({length:64},(_,i)=>({
  id:'item'+i,kind:'approval',title:'核实条件 '+i,dependsOn:i?['item'+(i-1)]:[],prompt:'只记录人工决定',
  acceptance:['决定已保存'],choices:['确认'],
}))}
function measure(fn,n=40) {
  const samples=[]
  let bytes=0
  for(let i=0;i<n+3;i++) {
    const start=performance.now()
    const value=fn()
    if (value) bytes=Buffer.byteLength(JSON.stringify(value))
    if (i>=3) samples.push(performance.now()-start)
  }
  samples.sort((a,b)=>a-b)
  const pct=f=>Number(samples[Math.ceil(f*n)-1].toFixed(3))
  return {medianMs:pct(0.5),p95Ms:pct(0.95),...(bytes?{bytes}:{})}
}
let engine,second
try {
  seedDemo(db)
  const initialJobs=db.one('SELECT count(*) n FROM jobs').n
  db.tx(()=>{
    for(let i=0;i<1000;i++) createMission(db,{...spec,title:'已归档目标 '+i})
    db.run("UPDATE missions SET status='archived',finished=created")
    db.run(`WITH RECURSIVE positions(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM positions WHERE n<100)
      INSERT INTO mission_events(mission,revision,kind,detail,created)
      SELECT id,0,'history','历史状态 '||n,created FROM missions,positions`)
  })
  engine=new WorkflowEngine(db)
  const waiting=[]
  for(let i=0;i<32;i++) {
    const m=createMission(db,{...spec,title:'等待确认 '+i})
    const v=await saveWorkflow(db,m.id,{generation:0,workflow})
    const ready=missionAction(db,m.id,'approve',{generation:1,revision:1,seal:v.seal,execute:[]})
    const running=missionAction(db,m.id,'start',ready)
    waiting.push({id:m.id,seal:v.seal,generation:running.generation,revision:1})
  }
  engine.tick()
  engine.tick()
  const current=waiting.at(-1)
  assert.equal(missionBoard(db).pending.length,32)
  assert.equal(db.one('SELECT count(*) n FROM jobs').n,initialJobs)
  const before=db.version()
  const idle=measure(()=>engine.tick(),1500)
  const ledger=measure(()=>missionBoard(db))
  const detail=measure(()=>missionDetail(db,current.id))
  const frame=measure(()=>snapshot(db),20)
  assert.equal(db.version(),before,'approval wait and display reads must not issue writes')
  const ids=new Set()
  let page
  do {
    page=listMissions(db,{before:page?.at(-1).cursor,archive:true})
    for (const m of page) {
      assert.ok(!ids.has(m.id))
      ids.add(m.id)
    }
  } while(page.length===60)
  assert.equal(ids.size,1032)
  if (process.argv.includes('--soak')) await idleSoak(db,engine,waiting)
  const noise=measure(()=>{ db.service('heartbeat','仅更新无关的值守状态'); engine.tick() })
  second=new Store(home)
  const start=performance.now()
  for (const s of workflow.steps) {
    const c=second.one('SELECT status,generation FROM workflow_steps WHERE mission=? AND step=?',current.id,s.id)
    assert.equal(c.status,'awaiting_decision')
    const args={...current,step:s.id,stepGeneration:c.generation,choice:'确认'}
    missionAction(second,current.id,'decide',args)
    assert.throws(()=>missionAction(db,current.id,'decide',args),/已变化|状态已过期/)
    engine.tick()
    if (s.id==='item31') {
      await engine.close()
      engine=new WorkflowEngine(db)
      engine.tick()
    }
  }
  const decisionsMs=Math.round(performance.now()-start)
  assert.equal(missionDetail(db,current.id).status,'awaiting_acceptance')
  assert.equal(missionDetail(db,current.id).events.length,64)
  assert.equal(missionReport(db,current.id).report.attempts.length,64)
  assert.equal(db.one('SELECT count(*) n FROM jobs').n,initialJobs)
  const decisions=measure(()=>missionDetail(db,current.id),20)
  const events=db.one('SELECT count(*) n FROM mission_events').n
  const size=db.one('PRAGMA page_count').page_count*db.one('PRAGMA page_size').page_size
  console.log(JSON.stringify({missions:ids.size,stepsPerWorkflow:64,waiting:32,events,databaseBytes:size,
    idleTicks:1500,idleWrites:0,idle,noise,ledger,detail,frame,decisionsMs,decisions}))
} finally {
  await engine?.close()
  second?.close()
  db.close()
  rmSync(home,{recursive:true,force:true})
}

// A separate, opt-in ten minute run. Poll through genuine 15 s reconciliation
// boundaries while another connection reads the ledger as a second window.
// The engine must preserve every outstanding decision, never queue a worker,
// and leave the data version unchanged across the entire idle interval.
async function idleSoak(db,engine,waiting) {
  const observer=new Store(home)
  const first=db.version(), other=observer.version()
  const start=performance.now(), end=start+600000
  const tick=[],frame=[],memory=[]
  try {
    let sample=start, sweep=engine.sweep, sweeps=0
    while (performance.now()<end) {
      const t=performance.now()
      engine.tick()
      tick.push(performance.now()-t)
      if (sweep!==engine.sweep) {sweeps++;sweep=engine.sweep}
      if (tick.length%5===1) {
        const next=waiting[frame.length%waiting.length]
        const read=performance.now()
        assert.equal(snapshot(db).missions.pending.length,waiting.length)
        assert.equal(missionDetail(observer,next.id).steps[0].status,'awaiting_decision')
        frame.push(performance.now()-read)
      }
      if (performance.now()>=sample) {
        sample+=60000
        globalThis.gc?.()
        const {heapUsed,rss}=process.memoryUsage()
        const point={seconds:Math.round((performance.now()-start)/1000),heapUsed,rss,sweeps}
        console.log(JSON.stringify(point))
        memory.push(point)
      }
      await wait(200)
    }
    assert.equal(db.version(),first)
    assert.equal(observer.version(),other)
    assert.ok(sweeps>=1)
    assert.equal(missionBoard(db).pending.length,waiting.length)
    const profile=v=>{
      const sorted=v.toSorted((a,b)=>a-b)
      return {n:v.length,p95Ms:+sorted[Math.ceil(v.length*.95)-1].toFixed(3),maxMs:+sorted.at(-1).toFixed(3)}
    }
    console.log(JSON.stringify({seconds:Math.round((performance.now()-start)/1000),sweeps,ticks:profile(tick),reads:profile(frame),
      writes:0,waiting:waiting.length,heapDelta:memory.at(-1).heapUsed-memory[0].heapUsed,rssDelta:memory.at(-1).rss-memory[0].rss}))
  } finally { observer.close() }
}
