import { randomUUID } from 'node:crypto'
import { now } from '../src/common.mjs'

// Synthetic ledger rows, deliberately no full workspace, credentials or model.
// Process and artifact integration use the real engine in the separate suite.
export function sample(db,space,status='succeeded',options={}) {
  const {at=now(),origin='manual',agent='codex',prompt='检查页面',feedback=null,parent=null,events=[],simulated=false}=options
  const result=options.result ?? (status==='succeeded'?'声称测试通过，已审查，已经发布！':'')
  const id=db.run(`INSERT INTO jobs(space,status,origin,agent,prompt,created,updated,result,feedback,parent,reason)
    VALUES(?,?,?,?,?,?,?,?,?,?,'')`,space,status,origin,agent,prompt,at,at,result,feedback,parent).lastInsertRowid
  if (options.legacy || status==='proposed') return {id}
  const queued=status==='queued',done=!['running','queued','unverified'].includes(status)
  const started=queued?null:at,closed=done?at:null
  db.run("INSERT INTO execution_records(kind,ref,queued,started,finished) VALUES('job',?,?,?,?)",id,at,started,closed)
  if (queued) return {id}
  db.run('INSERT INTO job_dispatch(job,dispatched,connection,outcome,released,basis) VALUES(?,?,?,?,?,?)',
    id,started,status==='unverified'?'lost':'local',done?status:'unknown',closed,done?'local_exit':null)
  const run=randomUUID()
  db.run(`INSERT INTO execution_runs(run_id,job,agent,protocol,started,finished,status,seq,simulated)
    VALUES(?,?,?,'sample',?,?,?,?,?)`,run,id,agent,at,closed,status,events.length,+simulated)
  for (const [n,event] of events.entries()) db.run(`INSERT INTO execution_events(run_id,seq,timestamp,type,status,summary,metadata)
    VALUES(?,?,?,?,?,'synthetic',?)`,run,n+1,at,event.type || 'tool_completed',event.status || 'completed',JSON.stringify(event))
  return {id,run}
}
export function conversation(db,space,title='本机会话') {
  const id=randomUUID(),at=now()
  db.run(`INSERT INTO managed_sessions(id,space,agent,title,scope,target,mode,lifecycle,native_id,created,updated,simulated)
    VALUES(?,?,'codex',?,'sample','{}','plan','open',?,?,?,0)`,id,space,title,'PRIVATE_NATIVE_'+id,at,at)
  let n=0
  function turn(status,options) {
    const j=sample(db,space,status,{...options,origin:'session.turn',prompt:'PRIVATE_TURN_PROMPT'})
    const tid=randomUUID()
    db.run(`INSERT INTO session_turns(id,session,position,job,run_id,native_turn,stage,created)
      VALUES(?,?,?,?,?,'PRIVATE_TURN','running',?)`,tid,id,++n,j.id,j.run || null,options?.at ?? now())
    return {...j,tid}
  }
  return {id,turn}
}
