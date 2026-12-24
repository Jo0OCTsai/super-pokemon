'use strict'

// Activity has its own cursor. Opening a sheet loads one recent page, while
// subsequent state frames only tell us which attempt and sequence to request.
const activityTime = new Intl.DateTimeFormat('zh-CN',{hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'}).format
const isIssue = e => ['failed','unverified','interrupted','warning'].includes(e?.status)
const activityIcon = e => isIssue(e) ? 'error' : ({
  read:'document',list:'local',search:'search',write:'edit',edit:'edit',test:'check',
  command:'terminal',web:'search',agent:'branch',plan:'branch',
})[e?.metadata?.action] || ({tool_started:'busy',tool_completed:'done',usage_updated:'activity',
  message_completed:'mail',run_completed:'done',run_verified:'shield',run_unverified:'shield'})[e?.type] || 'activity'

function liveActivity(row) {
  const {latest,activeTool,activeCount,protocol,lastFailure}=row.activity||{}
  if (!latest) return row.connection==='preparing'?'正在检查目标':'暂无活动记录'
  let text=latest.summary
  if(row.stop) text='已请求取消，等待停止证据'
  else if(isIssue(latest) && latest.type==='tool_completed') text=(latest.status==='failed'?'工具失败 · ':'状态未知 · ')+text
  else if(isIssue(latest)) text=latest.summary
  else if(activeTool) text='正在'+activeTool.summary+(activeCount>1?' 等 '+activeCount+' 项工具调用':'')
  else if(latest.type==='tool_completed') text='已完成 · '+text
  else if(protocol==='text' && latest.type==='input_permitted') text='文本模式，等待执行结果'
  const title=activeTool ? text+' · 最近活动 '+latest.summary : text
  const failure=lastFailure && !isIssue(latest) && !row.stop
    ? `<span class="live-failure" title="${esc(lastFailure.summary)} · ${activityTime(lastFailure.timestamp)}">有失败记录</span>` : ''
  return `<span class="live-text ell ${isIssue(latest)?'caution':''}" title="${esc(title)}">
    ${icon(activityIcon(activeTool && !isIssue(latest) ? activeTool : latest),14)}<span class="ell">${esc(text)}</span>
    <span class="live-stamp">${activityTime(latest.timestamp)}</span>${failure}</span>`
}

function updateActivities() {
  for(const row of [...state.monitor.running,...state.monitor.unverified]) {
    if(row.kind!=='job') continue
    const live=page==='monitor' && $('#current-'+row.id)
    if(live && live.dataset.seq!==String(row.activity?.seq)) {
      live.innerHTML=liveActivity(row)
      live.dataset.seq=String(row.activity?.seq)
    }
    const stage=$('#jobPhase')
    if (stage && currentSheet?.kind==='result' && currentSheet.id===row.id && row.status==='running') {
      const key=String(row.activity?.seq)+'/'+row.connection
      if (stage.dataset.stage!==key) {
        stage.dataset.stage=key
        stage.innerHTML='<b>'+esc(taskPhase(row))+'</b>'+liveActivity(row)
      }
    }
    const view=currentSheet?.timeline
    if(view && view.runId===row.activity?.runId && view.lastSeq<row.activity.seq) {
      view.lastSeq=row.activity.seq
      readTimeline(view)
    }
  }
}

function timelinePanel(j) {
  if (!j.attempts.length) return j.status==='queued' ? '' : hint('没有保留这次任务的执行过程。')
  const selectRun=j.attempts.length>1 ? `<select aria-label="查看执行尝试" id="timelineRun">${options(
    j.attempts.map((r,i)=>[r.runId,(i?'此前检查':'最近执行')+' · '+traceTime(r.started)+' · '+agentLabel(r.agent)]),j.activity.runId)} </select>` : ''
  const open=state.demo && j.status!=='succeeded' || ['failed','unverified'].includes(j.status) || page==='monitor'
  return `<details id="timeline" ${open?'open':''}>
    <summary>执行过程 <span id="timelineStatus"></span>${j.activity.simulated?chip('模拟活动','warm'):''}</summary>
    ${selectRun}
    <div class="between timeline-controls">
      <span id="timelineRange"></span>
      <span class="group">${action('timelineIssue','定位异常','link','error','hidden')}
        ${action('timelineLatest','回到最新','link','down','hidden')}</span>
    </div>
    <div class="timeline-list" tabindex="0" role="region" aria-label="按时间排列的执行活动">
      <div class="timeline-older">${action('timelineOlder','查看更早的活动','link','','hidden')}</div>
      <ol class="selectable"></ol>
    </div>
  </details>`
}

function activityRows(events) {
  const done=new Map(events.filter(e=>e.type==='tool_completed').map(e=>[e.toolCallId,e]))
  const paired=new Set()
  const rows=[]
  for (const entry of events) {
    let e=entry
    if(e.type==='tool_started' && done.has(e.toolCallId)) {
      paired.add(e.toolCallId)
      const end=done.get(e.toolCallId)
      e={...end,timestamp:e.timestamp,seq:e.seq,completionSeq:end.seq}
    } else if(e.type==='tool_completed' && paired.has(e.toolCallId)) continue
    const prev=rows.at(-1)
    if(prev && e.type===prev.type && e.status===prev.status && e.summary===prev.summary &&
      !isIssue(e) && ['message_completed','tool_completed','file_changed'].includes(e.type)) {
      prev.count++
    } else rows.push({...e,count:1})
  }
  return rows
}

function activityText(e,live) {
  let text=e.summary, detail=''
  if(e.type==='usage_updated') {
    const m=e.metadata||{}
    text=m.contextTokens!=null?'上下文 · '+m.contextTokens.toLocaleString('zh-CN')+' / '+m.contextWindow.toLocaleString('zh-CN')+' tokens':
      '用量 · '+[['inputTokens','输入'],['outputTokens','输出'],['cacheReadTokens','读缓存'],['cacheWriteTokens','写缓存']]
      .filter(([key])=>m[key]!=null).map(([key,title])=>title+' '+m[key].toLocaleString('zh-CN')).join(' / ')+' tokens'
  } else if(e.type==='tool_started') detail=live?'调用中':'未收到结束事件'
  else if(e.type==='tool_completed') {
    detail=e.status==='failed'?'失败':e.status==='completed'?'完成':'状态未知'
    if(e.durationMs!=null && e.count===1) detail+=' · '+(e.durationMs<1000?e.durationMs+' ms':(e.durationMs/1000).toFixed(1)+' 秒')
  } else if(e.type==='agent_completed' && !live) text='Agent 已返回结果'
  const origin=e.remoteSeq?' · 远端 #'+e.remoteSeq+' · 本机 #'+e.seq:''
  return `<span class="event-time" title="${esc(traceTime(e.timestamp)+origin)}">${activityTime(e.timestamp)}</span>
    <span class="event-icon">${icon(activityIcon(e),14)}</span><span class="event-text">${esc(text)}
    ${e.count>1?' × '+e.count:''}</span>${detail?`<span class="event-detail">${esc(detail)}</span>`:''}`
}

function drawTimeline(view,mode) {
  const list=$('#timeline .timeline-list'), items=list.querySelector('ol')
  const rows=activityRows(view.entries)
  const keys=new Set(rows.map(row=>String(row.seq)))
  const position=list.scrollTop
  const anchor=[...items.children].find(el=>el.offsetTop+el.offsetHeight>position && keys.has(el.dataset.seq))
  const offset=anchor && anchor.offsetTop-position
  const follow=mode==='latest'||mode==='initial'||(mode!=='older' && list.scrollHeight-list.clientHeight-position<=12)
  const existing=new Map([...items.children].map(el=>[el.dataset.seq,el]))
  for(const [key,el] of existing) if(!keys.has(key)) el.remove()
  let cursor=items.firstElementChild
  for(const row of rows) {
    const key=String(row.seq)
    const el=existing.get(key)||document.createElement('li')
    const live=view.status==='running'
    const signature=[row.type,row.status,row.count,live].join('/')
    if(el.rendered!==signature) {
      el.dataset.seq=key
      if(isIssue(row)) el.dataset.issue=String(row.completionSeq ?? row.seq)
      el.rendered=signature
      el.innerHTML=activityText(row,live)
      el.className=isIssue(row)?'issue':live && row.type==='tool_started'?'active':row.status==='succeeded'?'success':''
    }
    if(el!==cursor) items.insertBefore(el,cursor)
    cursor=el.nextElementSibling
  }
  const older=$('[data-action="timelineOlder"]')
  older.hidden=!view.earlier
  $('#timelineRange').textContent=(view.gaps?'远端缺少 '+view.gaps+' 条 · ':'')+
    (view.truncated?'早期已清理 · ':'')+(rows.length?'已显示 '+rows.length+' 项活动':'暂无活动')
  $('[data-action="timelineIssue"]').hidden=!view.issueSeq
  if(follow) list.scrollTop=list.scrollHeight
  else if(anchor?.isConnected) list.scrollTop=anchor.offsetTop-offset
  else list.scrollTop=position
  list.onscroll=()=>{ $('[data-action="timelineLatest"]').hidden=list.scrollHeight-list.clientHeight-list.scrollTop<14 }
  list.onscroll()
}

function timelineStatus(view) {
  const type=view.protocol==='text'?'文本模式':view.status==='running'?'实时更新':'活动记录'
  $('#timelineStatus').textContent=type+' · '+view.lastSeq+' 条'
}

async function readTimeline(view,mode='update') {
  if(currentSheet?.timeline!==view) return
  timelineStatus(view)
  if(view.busy) {
    if(mode!=='update') view.request=mode
    return
  }
  if(!$('#timeline').open || (!view.entries.length && !view.lastSeq)) return
  if(!view.entries.length) mode='initial'
  if(mode==='update' && view.entries.at(-1).seq>=view.lastSeq) return
  view.busy=true
  const first=view.entries[0]?.seq, last=view.entries.at(-1)?.seq
  const older=mode==='older', incremental=mode==='update'
  const query={id:currentSheet.id,runId:view.runId,limit:40}
  if(older) query.before=first
  if(incremental) query.after=last
  try {
    const page=await rpc('executionEvents',query)
    if(currentSheet?.timeline!==view || !$('#timeline').open) return
    view.issueSeq=page.issueSeq
    view.status=page.runStatus
    view.lastSeq=Math.max(page.lastSeq,view.lastSeq)
    let rows=older?[...page.events,...view.entries]:incremental?[...view.entries,...page.events]:page.events
    rows=rows.filter(e=>e.seq>=page.firstSeq)
    // Keep the live view small until the user explicitly asks for history.
    const list=$('#timeline .timeline-list')
    if(older) view.history=true
    if(mode==='latest') view.history=false
    if(!view.history && list.scrollHeight-list.clientHeight-list.scrollTop<=12) rows=rows.slice(-100)
    view.entries=rows
    view.truncated=page.truncated
    view.gaps=page.runner?.gaps
    view.earlier=rows[0]?.seq>page.firstSeq
    timelineStatus(view)
    drawTimeline(view,mode)
    if(view.locate) locateIssue()
    if(!view.request && (rows.at(-1)?.seq ?? 0)<view.lastSeq) view.request='update'
  } catch(error) {
    if(currentSheet?.timeline===view) {
      $('#timelineRange').textContent='暂时无法读取活动'
      $('[data-action="timelineLatest"]').hidden=false
      report(error)
    }
  } finally {
    view.busy=false
    const next=view.request
    view.request=null
    if(next) queueMicrotask(()=>readTimeline(view,next))
  }
}

function attachTimeline(run) {
  const panel=$('#timeline')
  if(!panel || !run) return
  panel.querySelector('ol').replaceChildren()
  const view=currentSheet.timeline={runId:run.runId,lastSeq:run.seq,protocol:run.protocol,status:run.status,entries:[]}
  panel.ontoggle=()=>{ if(panel.open) readTimeline(view) }
  readTimeline(view)
}
function locateIssue() {
  const view=currentSheet.timeline
  const item=$$('#timeline li.issue').find(el=>Number(el.dataset.issue)===view.issueSeq)
  view.locate=!item && view.earlier && view.issueSeq && view.issueSeq<view.entries[0].seq
  if(view.locate) return readTimeline(view,'older')
  if(item) {
    item.scrollIntoView({block:'center'})
    item.tabIndex=-1
    item.focus({preventScroll:true})
  }
}
