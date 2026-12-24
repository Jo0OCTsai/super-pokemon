// Cold, hot, incremental and cross-connection reads against an isolated
// synthetic controller. Times include projection and engine snapshot costs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from '../test/fixture.mjs'
import { Store } from '../src/store.mjs'
import { snapshot,perform } from '../src/app.mjs'
import { progressQuery,progressHome } from '../src/progress.mjs'
import { progressReader } from '../src/progress-reader.mjs'
import { localDate,timeRange } from '../src/progress-time.mjs'
import { createMission } from '../src/missions.mjs'
import { stamp } from '../src/environment-fs.mjs'

const projects=400,jobs=100000,goals=3000,sessions=1200,day=86400000
const n=v=>Number(v.toFixed(2))
let cleanup,peer
const f=fixture({after(fn){cleanup=fn}})
const db=f.store
const ms={},times={},memory={},sizes={}
const measure=(key,fn,count=1)=>{
  let out
  const a=[]
  for (let i=0;i<count;i++) {
    const start=performance.now()
    out=fn(i)
    a.push(performance.now()-start)
  }
  a.sort((x,y)=>x-y)
  ms[key]=count===1?n(a[0]):{n:count,median:n(a[Math.floor(count/2)]),p95:n(a[Math.ceil(count*0.95)-1]),max:n(a.at(-1))}
  return out
}
function memoryAt(key) {
  global.gc?.()
  const {heapUsed,rss}=process.memoryUsage()
  memory[key]={heapMiB:n(heapUsed/1048576),rssMiB:n(rss/1048576)}
}
const len=x=>Buffer.byteLength(JSON.stringify(x))
try {
  const end=Date.now(),t0=end-1500*day
  const names=Array.from({length:projects},(_,i)=>'project'+i)
  db.tx(()=>{
    for (const [i,id] of names.entries()) f.local(id,{label:'项目 '+i,summary:'合成工作区 '+i+' 的职责'})
    const add=db.db.prepare(`INSERT INTO jobs(space,status,prompt,result,origin,agent,created,updated,reason)
      VALUES(?,?,?,'synthetic result','manual','codex',?,?,'')`)
    for (let i=0;i<jobs;i++) {
      const at=t0+Math.floor((i+1)*1500*day/jobs)
      add.run(names[i%projects],i%997===0?'failed':i%593===0?'proposed':'succeeded','合成工作 '+i,at,at)
    }
    db.db.exec(`INSERT INTO execution_records(kind,ref,queued,started,finished)
      SELECT 'job',id,created,created,created FROM jobs WHERE status<>'proposed';
      INSERT INTO job_dispatch(job,dispatched,connection,outcome,released,basis)
      SELECT id,created,'local',status,created,'local_exit' FROM jobs WHERE status<>'proposed';
      INSERT INTO execution_runs(job,agent,protocol,started,finished,status,seq,run_id)
      SELECT id,agent,'synthetic',created,updated,status,2,'run-'||id FROM jobs WHERE status<>'proposed';
      INSERT INTO execution_events(run_id,seq,timestamp,type,status,summary,metadata)
      SELECT run_id,1,started,CASE WHEN job%199=0 THEN 'file_changed' ELSE 'tool_completed' END,'completed','',
        CASE WHEN job%199=0 THEN '{"action":"edit"}' ELSE '{"action":"read"}' END FROM execution_runs;
      INSERT INTO execution_events(run_id,seq,timestamp,type,status,summary)
      SELECT run_id,2,finished,'agent_completed','completed','' FROM execution_runs;
      INSERT INTO progress_edits(job,reported) SELECT job,started FROM execution_runs WHERE job%199=0;`)
    const saveSession=db.db.prepare(`INSERT INTO managed_sessions(id,space,agent,title,scope,target,mode,lifecycle,
      created,updated,simulated) VALUES(?,?,'codex','合成会话','sample','{}','plan','archived',?,?,0)`)
    for (let i=0;i<sessions;i++) saveSession.run(randomUUID(),names[i%projects],t0+i*day,t0+i*day)
    for (let i=0;i<goals;i++) {
      const at=t0+Math.floor(i*1500*day/goals)
      const m=createMission(db,{title:'目标 '+i,goal:'合成目标',acceptance:['核对'],scope:{spaces:[names[i%projects]],agents:['codex']}})
      const step={id:'decide',title:'核对',kind:'approval',dependsOn:[],acceptance:['已检查'],prompt:'核对记录',choices:['确认']}
      const doc={spec:m.spec,workflow:{title:'计划',summary:'合成',steps:[step]},targets:{}}
      db.run('INSERT INTO workflow_revisions VALUES(?,1,?,?,?)',m.id,JSON.stringify(doc),stamp([m.id,1,doc]),at)
      db.run("INSERT INTO workflow_steps(mission,revision,position,step,status,updated) VALUES(?,1,0,'decide',?,?)",
        m.id,i%200===0?'awaiting_decision':'cancelled',at)
      db.run('UPDATE missions SET status=?,revision=1,created=?,updated=? WHERE id=?',i%200===0?'running':'archived',at,at,m.id)
      db.run('UPDATE mission_events SET created=? WHERE mission=?',at,m.id)
    }
    db.run(`WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<30)
      INSERT INTO mission_events(mission,revision,step,kind,detail,created)
      SELECT id,1,'decide','history','合成记录 '||n,created FROM missions,nums`)
  })
  peer=new Store(db.home)
  const volumes=Object.fromEntries(['spaces','jobs','execution_events','progress_edits','missions','workflow_steps','mission_events','managed_sessions']
    .map(table=>[table,db.one('SELECT count(*) n FROM '+table).n]))
  console.log('数据量',JSON.stringify(volumes))
  const query=options=>progressQuery(db,options)
  const before=db.version()
  memoryAt('baseline')
  const initial=measure('snapshot',()=>snapshot(db))
  assert.equal(initial.managedSessions.length,80)
  assert.ok(initial.olderSessions)
  sizes.snapshotBytes=len(initial)
  sizes.homeBytes=len(measure('homeCold',()=>progressHome(db)))
  assert.equal(initial.jobs.length,200)
  const page=measure('sevenWarm',()=>query({limit:20}),15)
  assert.ok(page.total>200 && page.items.length===20 && page.next)
  sizes.firstPageBytes=len(page)
  memoryAt('home')
  measure('snapshotRepeated',()=>snapshot(db),8)
  measure('homeWarm',()=>progressHome(db),10)
  measure('switchFilter',i=>query({filter:['confirm','blocked','verify','open','all'][i%5]}),30)
  const seen=new Set()
  let next
  do {
    const p=query({limit:20,cursor:next})
    for (const i of p.items) { assert.ok(!seen.has(i.key));seen.add(i.key) }
    next=p.next
  } while (next)
  assert.equal(seen.size,page.total)
  const oldRange={period:'custom',from:localDate(t0+100*day),to:localDate(t0+130*day)}
  const old=measure('monthCold',()=>query(oldRange))
  assert.ok(old.total>1900)
  measure('monthPage',()=>query({...oldRange,cursor:old.next}),10)
  const selected=measure('threeProjects',()=>query({...oldRange,scope:'selected',spaces:names.slice(0,3)}))
  assert.ok(selected.total<old.total && selected.items.every(i=>i.spaces.every(s=>names.slice(0,3).includes(s))))
  const current=measure('currentCold',()=>query({view:'current'}))
  assert.ok(current.total>700 && current.total<2000)
  assert.equal(current.counts.verify,volumes.progress_edits,'同一变更提示与可追溯事件只计一次')
  const suggestions=measure('suggestions',()=>query({view:'current',filter:'suggestions'}))
  assert.ok(suggestions.items.length>0)
  measure('reportMonth',()=>perform(db,'progressReport',{...oldRange,share:true}))
  measure('lastWeek',()=>query({period:'lastWeek'}))
  measure('naturalLanguage',()=>perform(db,'progressIntent',{prompt:'上周项目 39 完成了什么？'}),20)
  assert.equal(before,db.version(),'读请求不得写入')
  const baseline=query({view:'current'}).counts.confirm
  measure('increment',i=>{
    const at=Date.now()
    peer.run(`INSERT INTO jobs(space,status,prompt,origin,created,updated,reason)
      VALUES('project1','proposed','新草稿','manual',?,?,'')`,at,at)
    assert.equal(progressHome(db).counts.confirm,baseline+i+1)
  },10)
  memoryAt('end')
  sizes.sevenItems=page.total
  sizes.monthItems=old.total
  sizes.currentItems=current.total
  const stats={volumes,sizes,ms,memory}
  if (process.argv.includes('--wide')) {
    const span={period:'custom',from:localDate(t0),to:localDate(end)}
    const all=measure('wide',()=>query(span))
    assert.equal(all.total,goals+jobs+10)
    let cursor=all.next
    measure('widePage',()=>{
      const page=query({...span,cursor})
      assert.equal(page.items.length,18)
      assert.ok(page.items.every(i=>!i.deferred && i.facts.length>0))
      cursor=page.next
    },12)
    measure('wideFilter',i=>query({...span,filter:['verify','blocked','confirm','all'][i%4]}),12)
    const report=measure('wideReport',()=>perform(db,'progressReport',{...span,share:true}))
    assert.equal(report.count,all.total)
    memoryAt('wide')
    assert.ok(ms.wide<12000 && ms.widePage.p95<300 && memory.wide.heapMiB<260)
  }
  if (process.argv.includes('--reader')) {
    const reader=progressReader(db)
    const span={period:'custom',from:localDate(t0),to:localDate(end)}
    let beats=0,maxGap=0,last=performance.now()
    const timer=setInterval(()=>{
      const now=performance.now()
      maxGap=Math.max(maxGap,now-last)
      last=now
      beats++
    },10)
    try {
      const t1=performance.now()
      const result=await reader.read('progressQuery',span)
      ms.readerCold=n(performance.now()-t1)
      assert.equal(result.total,jobs+goals+10)
      const t2=performance.now()
      const next=await reader.read('progressQuery',{...span,cursor:result.next})
      assert.equal(next.offset,result.items.length)
      ms.readerNext=n(performance.now()-t2)
      const t3=performance.now()
      const report=await reader.read('progressReport',{...span,share:true})
      assert.equal(report.count,result.total)
      ms.readerReport=n(performance.now()-t3)
      ms.maxEventLoopGap=n(Math.max(maxGap,performance.now()-last))
      stats.heartbeats=beats
      assert.ok(beats>4 && ms.maxEventLoopGap<500)
      memoryAt('reader')
    } finally {clearInterval(timer);await reader.close()}
  }
  if (process.argv.includes('--window')) {
    const {measureWindow}=await import('./measure-progress-ui.mjs')
    ms.window=await measureWindow(db,f.root,{from:localDate(t0),to:localDate(end)},jobs+goals+10)
  }
  console.log('M5_SCALE '+JSON.stringify(stats))
  assert.ok(sizes.firstPageBytes<250000 && sizes.homeBytes<14000)
  assert.ok(ms.homeCold<2400 && ms.switchFilter.p95<300 && ms.increment.p95<1500)
  assert.ok(memory.end.heapMiB-memory.baseline.heapMiB<140)
} finally {peer?.close();cleanup()}
