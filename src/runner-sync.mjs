import { jobLimit } from './mission-ledger.mjs'
import { check, configAt, now } from './common.mjs'
import { currentRun, appendRemote, remoteActivityIntact } from './activity.mjs'
import { approvedDestination, uuid } from './targets.mjs'
import { beginDispatch, bindRunner, dispatchRecord, foundRunner, holdRunner, matchesRunner, reconnectRunner, reservedRunnerId,
  reviewTarget, runnerLookup, settle, waitForRunner } from './jobs.mjs'
import { recordResult } from './store.mjs'
import { cleanAnswer } from './protocol.mjs'
import { controlGuard, jobTurn, managed, projectInteraction, runnerSession, takeControl, updateDelivery } from './session-ledger.mjs'
import { negotiate } from './runner-sessions.mjs'
import { sessionSpec, sessionEligibility } from './session-spec.mjs'
import { runnerRpc } from './runner-client.mjs'
import { contract, count, digest, fields, fingerprint, limits, publicReport, requestFor, requireRunner, validateHello,
  RunnerError, runnerError, time, validateProof } from './runner-contract.mjs'
import { runnerCheck, recordCheck, rememberInteraction } from './runner-checks.mjs'

export { runnerCheck }

export async function probeSpace(store,id,rpc=runnerRpc) {
  const space = store.requireSpace(id)
  check(space.runner && !store.demo && process.env.SUPER_POKEMON_WORKER!=='1','仅可在本机主动检查已登记的 Runner 工作区')
  const target = contract(store.config,space,space.agent)
  let report,failure,interaction
  try {
    const response = await rpc(space,{op:'probe',target})
    report = {...response.hello,...response.frame.report}
    if (sessionEligibility(store.config,space,space.agent).available) {
      const adapter=digest(sessionSpec(store.config,space,space.agent))
      try {
        await negotiate(rpc,space,undefined,{target,adapter,binding:report.binding})
        interaction='ready'
      } catch(e) { interaction=runnerError(e).code }
    }
  } catch (e) { failure = runnerError(e) }
  return store.tx(()=>{
    check(JSON.stringify(store.requireSpace(id))===JSON.stringify(space),'工作区已变化，请重新检查')
    recordCheck(store,space,report,failure)
    if (interaction) rememberInteraction(store,space,report,interaction)
    return runnerCheck(store,id)
  })
}

// No arguments, prompt hashes, tickets or native session IDs in snapshots.
export function runnerStatus(store,id,job) {
  const row = store.one('SELECT * FROM runner_runs WHERE job=?',id)
  if (!row) {
    if (!job || !['running','unverified','queued'].includes(job.status)) return null
    const place = approvedDestination(job.plan)
    if (!place?.runner) return null
    const check = runnerCheck(store,job.space)
    const held = job.status==='unverified'
    return {node:place.runner,instance:place.runnerId,version:place.agentVersion,
      runId:reservedRunnerId(store,job),
      link:held?'unknown':job.status==='queued'?'waiting':'pending',check,
      confirmed:check?.confirmed ?? null,reason:held?job.error:check?.detail ?? ''}
  }
  const current = job ?? store.job(id)
  const place = approvedDestination(current.plan)
  try {
    const dispatch = dispatchRecord(store,id)
    requireRunner(matchesRunner(store,current,place,row,dispatch) && (row.confirmed===null || time(row.confirmed)) &&
      ['pending','online','lost','unknown','stale','verified','closed'].includes(row.link),'inconsistent')
    const visible = publicReport(row.report)
    requireRunner(visible.instance===row.instance && visible.node===row.node,'inconsistent')
    const proof = row.proof && validateProof(JSON.parse(row.proof),visible.containerId)
    requireRunner(row.link==='closed' ? proof?.outcome===current.status && dispatch.basis==='runner_exit' &&
      dispatch.released && row.phase==='stopped' && row.cursor===row.high : !proof,'inconsistent')
    const {run_id:runId,confirmed,reason,cancel_ack:cancelAck,cursor,high,acked,gaps} = row
    const stale = row.link==='stale'
    return {...visible,runId,confirmed,reason,cancelAck,cursor,high,acked,gaps,proof,
      link:stale?'unknown':row.link,phase:stale?'stale':row.phase}
  } catch {
    // Do not spread unverified fields into task details or monitor snapshots.
    const key = store.one('SELECT run_id FROM runner_keys WHERE job=?',id)
    const runId = uuid(row.run_id) && row.run_id===key?.run_id ? row.run_id : null
    return {node:place?.runner,instance:place?.runnerId,version:place?.agentVersion,runId,
      link:'unknown',confirmed:null,reason:new RunnerError('inconsistent').message,proof:null}
  }
}

function boundJob(store,row) {
  const job = store.job(row.job)
  const place = approvedDestination(job.plan)
  const dispatch = dispatchRecord(store,job.id)
  requireRunner(matchesRunner(store,job,place,row,dispatch),'inconsistent')
  const active = ['running','unverified'].includes(job.status)
  requireRunner(active ? currentRun(store,job.id)===row.run_id && !row.proof && !dispatch.released :
    row.proof && row.link==='closed' && dispatch.basis==='runner_exit' && dispatch.released &&
      job.status===JSON.parse(row.proof).outcome,'inconsistent')
  return {job,place,active}
}

const phases = ['registered','starting','running','stopped','unknown','stale','verified']
function pageEntries(row,page,interactive) {
  requireRunner(fields(page,['type','runId','fingerprint','ticket','phase','after','high','first','ack','cancelAck','events','proof','answer',...(interactive?['session']:[]),...('testOutput' in page?['testOutput']:[])]) &&
    page.type==='page' && page.runId===row.run_id && page.fingerprint===row.fingerprint && page.ticket===row.ticket,'conflict')
  requireRunner(phases.includes(page.phase) && count(page.after) && count(page.high) &&
    count(page.first) && page.first>=1 && page.first<=page.high+1 && page.high<=100000000 &&
    count(page.ack) && page.ack>=page.after && page.ack<=page.high &&
    (page.cancelAck===null || time(page.cancelAck)) && Array.isArray(page.events) && page.events.length<=limits.page)
  if (page.after<row.cursor) return null // A previous response arrived twice.
  requireRunner(page.after===row.cursor && page.high>=row.high && page.ack>=row.acked &&
    (!row.cancel_ack || page.cancelAck===row.cancel_ack),'inconsistent')
  if (row.phase==='stopped') requireRunner(page.phase==='stopped' && page.high===row.high,'inconsistent')
  if (row.phase==='running') requireRunner(!['registered','starting'].includes(page.phase),'inconsistent')
  if (row.phase==='starting') requireRunner(page.phase!=='registered','inconsistent')
  if (row.phase==='unknown') requireRunner(['unknown','verified'].includes(page.phase),'inconsistent')
  if (row.phase==='verified') requireRunner(page.phase==='verified','inconsistent')
  requireRunner(!['registered','starting'].includes(page.phase) || page.high===0,'inconsistent')
  // Within the retention limit a missing prefix is never an eviction.
  // Pruning an entire closed run removes its answer as well as its events.
  const retained = page.high-page.first+1
  if (!retained && page.high) {
    requireRunner(['stopped','verified'].includes(page.phase) && page.proof?.outcome!=='succeeded','inconsistent')
  } else {
    requireRunner(retained<=limits.retained && (page.first===1 || page.high>limits.retained),'inconsistent')
  }
  if (page.proof?.issue==='expired') requireRunner(!retained,'inconsistent')
  if (page.proof?.kind==='not_started')
    requireRunner(row.phase!=='running' && page.high===0,'inconsistent')
  const events = new Map()
  for (const entry of page.events) {
    requireRunner(fields(entry,['seq','event']) && count(entry.seq) && entry.seq>=page.first && entry.seq<=page.high)
    if (entry.seq<=row.cursor) continue
    if (events.has(entry.seq)) requireRunner(digest(events.get(entry.seq).event)===digest(entry.event),'inconsistent')
    events.set(entry.seq,entry)
  }
  const gap = page.first>row.cursor+1 ? {from:row.cursor+1,to:page.first-1} : null
  let cursor = gap?.to ?? row.cursor
  const rows = []
  while (events.has(cursor+1)) rows.push(events.get(++cursor))
  return {gap,rows,cursor,hole:rows.length!==events.size || (!rows.length && cursor<page.high)}
}

function updateControl(store,runId,id,fingerprint,status) {
  const cmd=store.one('SELECT * FROM session_commands WHERE run_id=? AND id=?',runId,id)
  if (!cmd) return // Local backup from before the command.
  requireRunner(cmd.kind!=='prompt' && digest(JSON.parse(cmd.payload))===fingerprint,'inconsistent')
  if (['queued','sending','received','unknown'].includes(cmd.delivery) && cmd.delivery!==status)
    updateDelivery(store,cmd,status)
}

function importSession(store,job,row,page,report) {
  const s=page.session
  const t=jobTurn(store,job.id)
  requireRunner(fields(s,['expired','revision','seal','state','pending']) && count(s.revision) &&
    t?.run_id===row.run_id && t.revision===row.session_revision && t.seal===row.session_seal &&
    typeof s.expired==='boolean' && Array.isArray(s.pending) && s.pending.length<=128,'inconsistent')
  if (s.expired) {
    requireRunner(!s.state && !s.pending.length && ['stopped','verified'].includes(page.phase) &&
      page.proof?.outcome!=='succeeded','inconsistent')
    return
  }
  requireRunner(s.revision>=t.revision,'inconsistent')
  if (s.revision>t.revision) {
    requireRunner(s.state?.revision===s.revision && digest(s.state)===s.seal,'inconsistent')
    const protocol=job.agent==='dsh'?'acp':job.agent
    projectInteraction(store,job,s.state,{version:report.version,binding:report.binding,protocol})
    store.run('UPDATE runner_runs SET session_revision=?,session_seal=? WHERE job=?',s.revision,s.seal,job.id)
  } else requireRunner(s.state===null && s.seal===t.seal,'inconsistent')
  if (page.proof?.outcome==='succeeded') {
    const turn=jobTurn(store,job.id)
    requireRunner(turn.stage==='ended' && turn.native_turn,'inconsistent')
  }
  for (const cmd of s.pending) {
    requireRunner(fields(cmd,['id','fingerprint']) && uuid(cmd.id))
    updateControl(store,row.run_id,cmd.id,cmd.fingerprint,'received')
  }
}

const issues = {
  declined:'操作已拒绝，Agent 结束了本轮，可在原会话继续',
  execution:'Runner 上的 Agent 执行失败或未返回完整答案，请核对输出协议与权限',
  timeout:'Runner 已达到超时上限，目标进程已停止',
  expired:'Runner 已确认停止，结果已超过保留期限，请核对工作区',
  changed:'启动前目标或权限发生变化，Runner 未启动 Agent',
}

// Accept only the contiguous prefix, and only release after the last page
// and the independently validated supervisor proof commit in this transaction.
export function applyRunnerPage(store,id,hello,page) {
  return store.tx(()=>{
    const row = store.one('SELECT * FROM runner_runs WHERE job=?',id)
    if (!row || row.link==='verified') return
    const {job,place,active} = boundJob(store,row)
    requireRunner(remoteActivityIntact(store,row),'inconsistent')
    validateHello(hello,place)
    if (page && Object.hasOwn(page,'testOutput')) requireRunner(page.proof && typeof page.testOutput==='string' &&
      page.testOutput.length<=4000 && page.phase==='stopped' && JSON.parse(job.plan)?.verification===true &&
      store.one("SELECT 1 FROM step_attempts WHERE job=? AND run_id=? AND kind='test'",id,row.run_id),'inconsistent')
    const part = pageEntries(row,page,managed(job))
    if (!part) return
    const {rows,gap,cursor,hole} = part
    const done = page.phase==='stopped' && cursor===page.high
    if (!active) {
      requireRunner(done && page.ack===cursor && cursor===row.cursor,'inconsistent')
      // A final ACK never delivers again. Accept an aged-out success
      // only if its original group, time and exit evidence still match.
      const proof = validateProof(page.proof,place.containerId)
      const saved = JSON.parse(row.proof)
      if (proof.issue==='expired' && saved.outcome==='succeeded') {
        saved.outcome='failed'
        saved.issue='expired'
      }
      requireRunner(Object.entries(saved).every(([k,v])=>proof[k]===v),'inconsistent')
      store.run("UPDATE runner_runs SET acked=?,confirmed=?,reason='' WHERE job=?",cursor,now(),id)
      bindRunner(store,job)
      return
    }
    if (!hole && !done) requireRunner(page.proof===null && page.answer===null)
    const report = {...JSON.parse(row.report),...hello}
    if (managed(job)) importSession(store,job,row,page,report)
    const reason = hole ? 'gap' : ['unknown','stale','verified'].includes(page.phase) ? page.phase : ''
    // A missed heartbeat is not a rollback of the observed launch.
    const phase = page.phase==='stale' && ['starting','running'].includes(row.phase) ? row.phase : page.phase
    appendRemote(store,row.run_id,rows,gap)
    store.run(`UPDATE runner_runs SET cursor=?,acked=?,high=?,gaps=gaps+?,confirmed=?,phase=?,link='online',
      reason='',report=?,cancel_ack=? WHERE job=?`,cursor,Math.min(page.ack,cursor),page.high,
      gap?gap.to-gap.from+1:0,now(),phase,JSON.stringify(report),page.cancelAck,id)
    if (!done || reason) bindRunner(store,job)
    if (reason) {
      holdRunner(store,id,new RunnerError(reason).message,reason==='stale'?'stale':'unknown')
      return !hole && cursor<page.high ? 'more' : undefined
    }
    if (!done) {
      if (page.phase!=='stopped') reconnectRunner(store,id)
      return cursor<page.high ? 'more' : 'live'
    }
    const proof = validateProof(page.proof,place.containerId)
    requireRunner(proof.outcome!=='cancelled' || page.cancelAck || (managed(job) && proof.issue==='declined'))
    const success = proof.outcome==='succeeded'
    requireRunner(success ? typeof page.answer==='string' && page.answer.length<=48000 && page.answer.trim() : page.answer===null)
    const answer = success ? cleanAnswer(page.answer) : ''
    requireRunner(!success || answer)
    if (page.testOutput!=null) store.run('UPDATE step_attempts SET observation=? WHERE job=? AND run_id=?',
      JSON.stringify({exitCode:proof.exitCode,output:page.testOutput}),id,row.run_id)
    store.run("UPDATE runner_runs SET proof=?,link='closed' WHERE job=?",JSON.stringify(proof),id)
    bindRunner(store,job)
    settle(store,id,proof.outcome,answer,proof.outcome==='failed' || proof.issue==='declined'?(issues[proof.issue] ?? issues.execution):'',
      ['timeout','declined'].includes(proof.issue)?proof.issue:null,'runner_exit')
    return 'settled'
  })
}

export class RunnerSync {
  active = new Map()
  due = new Map()
  closing = false
  constructor(store,rpc=runnerRpc) {
    this.store = store
    this.rpc = rpc
  }
  save(write) { return recordResult(write,()=>this.closing) }

  async start(job,space,prepared,sources,input,signal) {
    const store = this.store
    let sent = false, reviewed = false, existing = false, fp, deadline
    const permit = (hello,response)=>{
      existing = response.type==='existing'
      sent = store.tx(()=>{
        const report = {...hello,...response.report}
        const runner = {fingerprint:fp,ticket:response.ticket,report}
        if (existing) return foundRunner(store,job,sources,runner)
        signal.throwIfAborted()
        store.config = configAt(store.home)
        const allowed = beginDispatch(store,job,sources,space.containerId || null,prepared,{runner})
        if (!allowed) return false
        recordCheck(store,space,report)
        if (managed(job)) rememberInteraction(store,space,report,'ready')
        requireRunner(now()<deadline,'timeout')
        return true
      })
      reviewed = !sent
      requireRunner(sent,'policy')
      if (!existing) return input
    }
    try {
      const target = contract(store.config,space,job.agent)
      const session=runnerSession(store,job,space)
      if (session) await negotiate(this.rpc,space,signal)
      const request = requestFor(job,target,input,jobLimit(store,job),session)
      fp = fingerprint({node:space.runner,instance:space.runnerId},request)
      requireRunner(runnerLookup(store,job.id,job.runId).request.fingerprint===fp,'inconsistent')
      deadline = now()+request.timeoutSeconds*1000
      const {frame} = await this.rpc(space,{op:'start',...request,fingerprint:fp},
        {permit,signal,timeoutMs:request.timeoutSeconds*1000})
      requireRunner(sent && ['registered','existing'].includes(frame.type))
      await this.save(()=>store.tx(()=>{
        const row = store.one("SELECT * FROM runner_runs WHERE run_id=? AND link='pending'",job.runId)
        if (!row) return // A concurrent cancellation may already have consumed a newer page.
        const {job:current} = boundJob(store,row)
        store.run("UPDATE runner_runs SET link='online',phase='registered',confirmed=? WHERE run_id=?",now(),job.runId)
        bindRunner(store,current)
      }))
    } catch (e) {
      if (reviewed) return
      const error = runnerError(e)
      return this.save(()=>store.tx(()=>{
        if (currentRun(store,job.id)!==job.runId) return
        // A competing registration may already have a permit in flight.
        // Neither spare capacity nor a local abort can rule out that launch.
        if (sent || existing || ['registering','lookup','conflict','inconsistent'].includes(error.code))
          return holdRunner(store,job.id,error.message)
        if (signal.aborted) return settle(store,job.id,this.closing?'interrupted':'cancelled','',
          this.closing?'后台停止时仍在检查 Runner，未发出任务':'',null,'not_sent')
        recordCheck(store,space,null,error)
        if (error.code==='capacity') return waitForRunner(store,job)
        reviewTarget(store,job,error.message+'。未发送任务，请检查后重新确认。')
      }))
    }
  }

  async lookup(row,signal) {
    const store = this.store
    const {job,place,request,sources} = store.read(()=>{
      const state = runnerLookup(store,row.job,row.run_id)
      const d = dispatchRecord(store,row.job)
      requireRunner(state.job.status==='unverified' && d?.connection==='lost' && !d.dispatched && !d.released,'inconsistent')
      return state
    })
    const {hello,frame} = await this.rpc(place,{op:'lookup',...request},{signal})
    const {ticket,fingerprint} = frame
    await this.save(()=>store.tx(()=>{
      if (store.job(row.job).status!=='unverified') return
      foundRunner(store,job,sources,{ticket,fingerprint,report:{...hello,...frame.report}})
    }))
    return 'more'
  }

  // Query the original run first, even on an apparently healthy connection.
  // Admission carries hashes only. Before the second frame, recheck the local
  // lease, target and expiry. A lost receipt never requeues the command.
  async control(row,place,signal) {
    const store=this.store
    const job=store.job(row.job)
    if (job.status!=='running' || job.stop || !store.one(`SELECT 1 FROM session_commands
      WHERE run_id=? AND delivery='queued' AND kind<>'prompt' LIMIT 1`,row.run_id)) return
    const cmd=takeControl(store,job,row.run_id)
    if (!cmd) return
    const message={op:'control',runId:row.run_id,fingerprint:row.fingerprint,ticket:row.ticket,
      commandId:cmd.id,commandHash:digest(cmd)}
    const permit=()=>{
      signal.throwIfAborted()
      store.read(()=>controlGuard(store,job,row.run_id,cmd))
      return cmd
    }
    let status='unknown', failure
    try {
      const {frame}=await this.rpc(place,message,{signal,permit})
      requireRunner(frame.type==='control' && frame.runId===message.runId && frame.ticket===row.ticket &&
        frame.commandId===cmd.id && frame.commandHash===message.commandHash &&
        ['received','accepted','written','rejected','unknown'].includes(frame.status),'conflict')
      status=frame.status
    } catch (e) {
      if (['withdrawn','policy','changed','directory','version','container','sessions','capacity'].includes(e?.code))
        status='rejected'
      else failure=e
    }
    await this.save(()=>store.tx(()=>updateControl(store,row.run_id,cmd.id,message.commandHash,status)))
    if (failure) throw failure
    return 'more'
  }

  async poll(row,signal) {
    const store = this.store
    try {
      if (row.lookup) return await this.lookup(row,signal)
      const {place,message} = store.read(()=>{
        const {job,place,active} = boundJob(store,row)
        const cancel = job.stop && !row.cancel_ack && active
        const intact = remoteActivityIntact(store,row)
        requireRunner(intact || cancel,'inconsistent')
        return {place,message:{op:cancel?'cancel':'query',runId:row.run_id,
          fingerprint:row.fingerprint,ticket:row.ticket,after:intact?row.cursor:0,
          ...(managed(job)?{since:{revision:row.session_revision,seal:row.session_seal}}:{})}}
      })
      const {hello,frame} = await this.rpc(place,message,{signal})
      const result=await this.save(()=>applyRunnerPage(store,row.job,hello,frame))
      if (message.since && result==='live' && frame.phase==='running' && !signal.aborted)
        return await this.control(row,place,signal) ?? result
      return result
    } catch (e) {
      const error = runnerError(e)
      await this.save(()=>store.tx(()=>{
        if (row.link==='closed') {
          const reason = '停止证据已保存，最后一页尚未确认。'+error.message
          store.run("UPDATE runner_runs SET reason=? WHERE job=? AND link='closed' AND acked<cursor AND reason<>?",
            reason,row.job,reason)
        } else if (row.lookup || store.one('SELECT 1 FROM runner_runs WHERE job=? AND run_id=? AND proof IS NULL AND link<>?',row.job,row.run_id,'verified'))
          holdRunner(store,row.job,error.message)
      }))
      return 'retry'
    }
  }

  // Poll the original receipt even with dispatch paused or config invalid.
  // Lost nodes cannot occupy local execution slots or starve new queries.
  tick(preparing) {
    if (this.closing || this.store.demo) return
    const rows = this.store.many(`SELECT r.*,j.stop FROM runner_runs r JOIN jobs j ON j.id=r.job
      WHERE r.link NOT IN ('closed','verified') OR (r.link='closed' AND r.acked<r.cursor)`)
    rows.push(...this.store.many(`SELECT k.job,k.run_id,j.stop,1 AS lookup FROM jobs j
      JOIN runner_keys k ON k.job=j.id WHERE j.status='unverified' AND k.lookup IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM runner_runs r WHERE r.job=j.id)`))
    const watching = new Set(rows.map(row=>row.job))
    for (const id of this.due.keys()) if (!watching.has(id)) this.due.delete(id)
    const due = row=>this.due.get(row.job) ?? {at:0,delay:0}
    const urgent = row=>row.stop && !row.cancel_ack && !due(row).cancel
    rows.sort((a,b)=>Number(urgent(b))-Number(urgent(a)) || due(a).at-due(b).at)
    for (const row of rows) {
      if (this.active.size>=6) break
      const id = row.job
      // Once a ticket has committed, cancellation must not wait for the
      // original SSH connection to deliver its registration reply or expire.
      if (preparing.has(id) && (row.lookup || !row.stop)) continue
      if (this.active.has(id) || (!urgent(row) && due(row).at>now())) continue
      const abort = new AbortController()
      const task = this.poll(row,abort.signal).catch(()=>'retry').then(result=>{
        this.active.delete(id)
        if (row.link==='closed' && result!=='retry') return this.due.delete(id)
        const delay = result==='more' || result==='settled' ? 0 : result==='live' ? 700 :
          Math.min(30000,Math.max(1000,due(row).delay*2))
        this.due.set(id,{at:now()+delay,delay,cancel:!!row.stop})
      })
      this.active.set(id,{abort,task})
    }
  }
  async close() {
    this.closing = true
    for (const {abort} of this.active.values()) abort.abort()
    await Promise.allSettled([...this.active.values()].map(w=>w.task))
  }
}
