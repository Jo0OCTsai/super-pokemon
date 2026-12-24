import { check, clean, redact } from './common.mjs'
import { readNote } from './memory.mjs'
import { authorizedRoot, openEvidence, resultFacts, noteSource, rootIdentity, evidencePathAllowed, evidenceTextAllowed } from './evidence.mjs'
import { artifactRow, environmentRow } from './environment-ledger.mjs'
import { artifactBytes, artifactManifest } from './artifact-store.mjs'
import { archiveInput } from './environment-provider.mjs'
import { verificationFor, sealedReport, missionRow, versionRow } from './mission-ledger.mjs'
import { verifyReportAttempt } from './mission-report.mjs'
import { identity } from './environment-fs.mjs'
import { hashOf } from './session-spec.mjs'
import { checkScope } from './session-ledger.mjs'
import { ordinary } from './harness-policy.mjs'

const unavailable='交接来源、权限或原文已变化，请重新选择交接材料。'
function source(store,id) {
  check(Number.isSafeInteger(id) && id>0,unavailable)
  const job=store.job(id), s=store.requireSpace(job.space)
  check(!store.demo && ordinary(s) && !job.environment && job.origin!=='mission.step' && job.status==='succeeded',
    '只能交接已结束的本机原目录任务或会话轮次。')
  const receipt=store.one('SELECT * FROM job_dispatch WHERE job=?',id)
  check(receipt?.dispatched && receipt.released && !job.stop,'请先核实原任务已经停止。')
  if (job.origin!=='session.turn') {
    authorizedRoot(store,job)
    return {job,s,prompt:job.prompt,answer:job.result}
  }
  const row=store.one(`SELECT t.id,t.session,m.target FROM session_turns t JOIN managed_sessions m ON t.session=m.id
    WHERE t.job=? AND m.space=? AND m.agent=?`,id,job.space,job.agent)
  const original=row && JSON.parse(row.target)
  const directory=rootIdentity(s.root)
  check(row && original.root===s.root && directory &&
    !store.one(`SELECT 1 FROM session_turns t JOIN jobs j ON j.id=t.job WHERE t.session=?
      AND j.status IN ('running','queued','unverified')`,row.session),'原会话尚未停止或原轮次已清理。')
  if (original.directory) check(original.directory===directory,unavailable)
  else checkScope(store,store.one('SELECT * FROM managed_sessions WHERE id=?',row.session))
  const msg=ref=>store.one(`SELECT body FROM session_messages WHERE turn=? AND ref=? AND delivery IN ('written','accepted')`,row.id,ref)?.body
  const prompt=msg('prompt'),answer=msg('final')
  check(prompt && answer,unavailable)
  return {job,s,prompt,answer}
}

// Do not include the Git headers, function name, surrounding source or any
// other file in the excerpt. Reject the entire file on a partial decode.
function changedLines(file,patch) {
  const {offset,length}=file
  if (!['A','M','D'].includes(file.status) || file.symlink || file.binary || file.from || file.truncated ||
    !evidencePathAllowed(file.name) || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
    offset<0 || length<1 || length>20480 || offset+length>patch.length) return
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(patch.subarray(offset,offset+length)).replace(/\r\n/g,'\n')
  if (!evidenceTextAllowed(raw)) return
  const lines=[]
  let added=0,removed=0
  for (const line of raw.split('\n')) {
    const range=/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line)
    if (range) lines.push(range[0])
    else if (lines.length && /^[+-]/.test(line)) {
      lines.push(line)
      if (line[0]==='+') added++
      else removed++
    }
  }
  if (!(added+removed) || added!==file.added || removed!==file.removed) return
  const text=file.name+'\n'+lines.join('\n')
  if (text.length<=4000) return text
}

// A normal handoff lists summaries only. Read a bounded, verified archive
// on explicit inspection, or to reconstruct a previously selected excerpt.
function changeFiles(store,a,add) {
  const input=archiveInput(store,a)
  const files=artifactManifest(input),patch=artifactBytes(input)
  check(files.length===a.summary.views.cumulative.files && patch.length===a.summary.views.cumulative.bytes,unavailable)
  let count=0
  for (const [i,file] of files.entries()) {
    let text
    try { text=changedLines(file,patch) } catch { continue }
    if (!text) continue
    add('diff-'+a.id+'-'+i,'已验收改动行 · '+file.name,text,a.seal,{author:a.agent})
    if (++count===24) break
  }
}
function acceptedEvidence(store,s,add,selected,inspect) {
  const rows=store.many(`SELECT a.id,a.job FROM artifacts a JOIN environments e ON e.id=a.environment
    WHERE e.space=? AND (a.accepted IS NOT NULL OR EXISTS(SELECT 1 FROM step_attempts t JOIN missions m ON t.mission=m.id
      WHERE t.artifact=a.id AND t.kind='test' AND t.stale IS NULL AND m.accepted IS NOT NULL))
    ORDER BY a.created DESC LIMIT 32`,s.id)
  for (const {id,job} of rows) {
    try {
      const changes=inspect==='change-'+id || selected && [...selected].some(k=>k.startsWith('diff-'+id+'-'))
      if (!changes && selected && !selected.has('change-'+id) && !selected.has('test-'+id)) continue
      const a=artifactRow(store,id),e=environmentRow(store,a.environment)
      if (e.plan.node!=='local' || e.plan.transport!=='local' || e.plan.source.root!==s.root ||
        e.plan.source.sourceId!==identity(s.root) || !a.summary.complete ||
        e.plan.simulated || e.plan.owner!==store.environmentInstance || a.agent!==e.agent) continue
      if (job && !store.one('SELECT 1 FROM jobs WHERE id=? AND space=? AND agent=?',job,s.id,a.agent)) continue
      const attempt=job && store.one('SELECT * FROM step_attempts WHERE job=? AND artifact=?',job,id)
      if (attempt?.stale) continue
      if (attempt) {
        const v=versionRow(store,missionRow(store,attempt.mission),attempt.revision)
        const step=v.workflow.steps.find(t=>t.id===attempt.step)
        if (v.spec.scope.spaces.length!==1 || v.spec.scope.spaces[0]!==s.id ||
          step?.workspace!==s.id || step.agent!==a.agent || step.kind!==attempt.kind) continue
      }
      const v=a.summary.views.cumulative
      if (a.accepted && v?.files>0 && v.sha256 && (!attempt || ['implementation','integration'].includes(attempt.kind))) {
        const canInspect=v.files<=256 && v.bytes>0 && v.bytes<=1024*1024
        add('change-'+id,'已验收变更摘要','成果 '+id+'，共 '+v.files+' 个文件，新增 '+v.added+
          ' 行，删除 '+v.removed+' 行。累计变更 SHA-256 '+v.sha256+'。未附文件内容。',a.seal,{canInspect,author:a.agent})
        if (changes && canInspect) changeFiles(store,a,add)
      }
      // Final acceptance of a test confirms the exit evidence, not the
      // test copy's patch or stdout. Those have separate grants.
      if (attempt?.kind!=='test') continue
      const m=missionRow(store,attempt.mission)
      if (!m.accepted || !m.report) continue
      const record=sealedReport(m).attempts.find(t=>t.current && t.id===attempt.id)
      if (!record || record.workspace!==s.id) continue
      verifyReportAttempt(store,attempt,record)
      const fact=verificationFor(store,attempt.id)
      if (fact?.reliable && !fact.simulated && fact.job===job && fact.runId===a.run_id && fact.node==='local' && fact.released)
        add('test-'+id,'已验收测试记录','测试任务 #'+job+'，实际退出码 '+fact.exitCode+'，预期 '+fact.expected+
          '，'+(fact.passed?'通过':'未通过')+'。停止依据 '+fact.basis+'。',hashOf(fact))
    } catch { /* Incomplete or unsealed artifacts are never offered. */ }
  }
}
function choices(store,current,selected,inspect) {
  const {job,s,prompt}=current, items=[]
  const want=key=>inspect?key.startsWith('diff-'):!selected || selected.has(key)
  function add(key,title,text,version,meta) {
    if (want(key) && text && text.length<=6000 && clean(text,6001)===text && redact(text)===text)
      items.push({key,title,text,seal:hashOf([s.id,job.id,key,title,text,version]),...meta})
  }
  add('original','原始任务',prompt)
  if (job.origin!=='session.turn' && (!selected || [...selected].some(k=>k.startsWith('file-')))) {
    for (const claim of resultFacts(store,job).claims) {
      const key='file-'+claim.index
      if (!want(key) || claim.unavailable || claim.changed || !claim.explicit) continue
      let view
      try { view=openEvidence(store,{id:job.id,index:claim.index}) }
      catch { continue }
      if (!view.proof || view.changed || view.partial) continue
      const body=view.lines.slice(view.start-view.from,view.end-view.from+1).join('\n')
      add(key,'文件依据',view.path+':'+view.start+'-'+view.end+'\n'+body)
    }
  }
  if (!selected || [...selected].some(k=>k.startsWith('note-'))) {
    const notes=store.many(`SELECT * FROM notes WHERE scope=? AND status='saved' AND kind='knowledge'
      ORDER BY (job=?) DESC,id DESC LIMIT 40`,s.id,job.id)
    for (const note of notes) {
      const key='note-'+note.id
      if (!want(key) || noteSource(store,note)?.stale) continue
      const text=readNote(store,note).body
      if (text===note.body) add(key,(note.job===job.id?'已确认结论':'已审核项目知识')+' #'+note.id,text,note.updated)
    }
  }
  if (!selected || inspect || [...selected].some(k=>/^(change|test|diff)-/.test(k))) acceptedEvidence(store,s,add,selected,inspect)
  return items
}

// A second editor (including a retry draft) must not dispatch another
// review while an earlier handoff from the same original is still active.
// Check on approval, not on delivery of that same approved job.
export function checkTransferIdle(store,id) {
  const pending=store.one(`SELECT j.id FROM jobs j JOIN job_routes r ON r.job=j.id
    WHERE j.status IN ('queued','running','unverified')
    AND json_extract(r.recommendation,'$.task.transfer.source')=? LIMIT 1`,id)
  check(!pending,'交接任务 #'+pending?.id+' 尚未结束或停止未核实，请先查看原任务。')
}

export function transferOptions(store,{id,change}) {
  check(process.env.SUPER_POKEMON_WORKER!=='1','仅限本机用户选择交接内容。')
  const current=source(store,id)
  checkTransferIdle(store,id)
  const {job,s,answer}=current
  if (change) {
    const {key,seal}=change
    check(typeof key==='string' && key.startsWith('change-') && key.length<64 && typeof seal==='string',unavailable)
    const summary=choices(store,current,new Set([key]))[0]
    check(summary?.canInspect && summary.seal===seal,unavailable)
    return {items:choices(store,current,new Set(),key)}
  }
  return {source:id,space:s.id,agent:job.agent,answer:answer || '',items:choices(store,current)}
}

// Store bounded references and an excerpt range, never the transcript. The
// same material is reconstructed for preview, approval, claim and delivery.
function materials(store,space) {
  const {source:id,parts,range}=space.transfer
  const current=source(store,id)
  check(current.s.id===space.id && space.mode==='plan' && ordinary(space) && current.job.agent===space.transfer.agent,unavailable)
  const selected=new Set(parts.map(p=>p.key))
  const available=choices(store,current,selected)
  const authors=new Set([current.job.agent])
  const sources=parts.map(({key,seal})=>{
    const item=check(available.find(i=>i.key===key && i.seal===seal),unavailable)
    if (item.author) authors.add(item.author)
    return {scope:space.id,kind:'transfer',ref:item.title,text:item.text}
  })
  if (range) {
    const text=current.answer?.slice(range.start,range.end)
    check(text && hashOf([id,text])===range.seal && redact(text)===text,unavailable)
    sources.push({scope:space.id,kind:'transfer',ref:'回答选段',text})
  }
  check(sources.length && sources.length<=12 && sources.reduce((n,s)=>n+s.text.length,0)<=10000,
    '请勾选 1 至 12 项交接材料，合计不超过 10000 字。')
  return {sources,authors:[...authors]}
}
export function transferContext(store,space) {
  const {sources,authors}=materials(store,space)
  check(hashOf(authors)===hashOf(space.transfer.authors || [space.transfer.agent]),unavailable)
  return {payload:{items:sources},sources,skipped:[]}
}

export function transferSelection(store,s,input) {
  check(process.env.SUPER_POKEMON_WORKER!=='1' && ordinary(s),'交接仅适用于本机普通项目。')
  const {source:id,parts=[],excerpt=''}=input || {}
  const {job,answer}=source(store,id)
  check(job.space===s.id && Array.isArray(parts) && parts.length<=12 &&
    parts.every(p=>typeof p?.key==='string' && p.key.length<=128 && typeof p.seal==='string' && p.seal.length<=128) &&
    new Set(parts.map(p=>p.key)).size===parts.length && typeof excerpt==='string' && excerpt.length<=2400,unavailable)
  const transfer={source:id,agent:job.agent,parts:parts.map(({key,seal})=>({key,seal}))}
  if (excerpt) {
    const start=answer.indexOf(excerpt)
    check(start>=0 && excerpt.trim() && clean(excerpt,2401)===excerpt,'请截取原回答中连续的一段文字。')
    transfer.range={start,end:start+excerpt.length,seal:hashOf([id,excerpt])}
  }
  const {authors}=materials(store,{...s,mode:'plan',transfer})
  if (authors.length>1) transfer.authors=authors
  return transfer
}
