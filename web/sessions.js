'use strict'

// The rail gets summaries only. Fetch visible text for one selected session.
// Keep the composer and in-progress decisions mounted across monitor frames.
const Chats=(()=>{
  const statuses={idle:'空闲',queued:'排队中',creating:'正在创建',recovering:'正在恢复',running:'执行中',
    waiting_approval:'等待审批',waiting_input:'等待补充',interrupting:'正在停止',disconnected:'连接中断',
    closed:'已关闭',archived:'已归档',failed:'需要检查'}
  const deliveries={queued:'待发送',sending:'发送中',received:'节点已接收',written:'已写入',accepted:'已接收',
    rejected:'未接受',unknown:'送达待核实',withdrawn:'已撤回',resolved:'已处理'}
  const kinds={prompt:'你',steer:'你 · 追加',follow_up:'你 · 后续',answer:'你 · 答复'}
  const tone=s=>({running:'good',waiting_approval:'warm',waiting_input:'warm',recovering:'sky',queued:'sky',
    disconnected:'bad',failed:'bad',creating:'sky'})[s] || ''
  const filters={workspace:'',agent:'',status:''}
  const drafts=new Map(),reading=new Map(),responses=new Set(),markup=new WeakMap()
  let selected='',detail,provisional,history=false,activeKey,generation=0,fetching=false,again=false,sending=false
  let following=true
  let turns=new Map(),older=false,filterOpen=false,picker=false,sendMode='auto',lastKey
  const title=s=>agentLabel(s.agent)+(s.target?.tool?' · '+(s.target.tool.instance==='codex:managed'?'托管':'外部'):'')+' · '+labelOf(s.space ?? s.workspace)
  const status=s=>chip(statuses[s.status] || s.status,tone(s.status))
  const earlier=new Map()
  let boundary,opening=0
  const nextPage=()=>boundary===undefined?state.olderSessions:boundary
  function rows() {
    const list=new Map(state.managedSessions.map(s=>[s.id,s]))
    for (const [id,s] of earlier) if (!list.has(id)) list.set(id,s)
    return [...(provisional && !list.has(provisional.id)?[provisional]:[]),...list.values()]
  }
  const matches=s=>(!filters.workspace || s.space===filters.workspace) && (!filters.agent || s.agent===filters.agent) &&
    (!filters.status?s.status!=='archived':filters.status==='all' || s.status===filters.status)
  const agentTag=s=>`<span class="agent-tag" aria-hidden="true">${esc(agentLabel(s.agent).slice(0,1).toUpperCase())}</span>`
  function patch(el,html) {
    if (!el || markup.get(el)===html) return false
    const open=[...el.querySelectorAll('details[open]')].map(d=>d.dataset.keep)
    el.innerHTML=html
    for(const node of el.querySelectorAll('details[data-keep]')) if(open.includes(node.dataset.keep)) node.open=true
    markup.set(el,html)
    return true
  }
  // Reuse unchanged nodes. In particular a new activity must not clear an
  // answer currently being typed into a pending user-input request.
  function reconcile(el,entries) {
    const old=new Map([...el.children].map(node=>[node.dataset.ref,node]))
    let i=0
    for (const [ref,html,klass] of entries) {
      const node=old.get(ref) || document.createElement('div')
      old.delete(ref)
      node.dataset.ref=ref
      node.className=klass || ''
      if (el.children[i]!==node) el.insertBefore(node,el.children[i] ?? null)
      patch(node,html)
      i++
    }
    for (const node of old.values()) node.remove()
  }
  function filterRow(key,label,choices) {
    return `<select data-filter="${key}" aria-label="${label}">${options([['',label],...choices],filters[key])}</select>`
  }
  function renderList(all) {
    const panel=$('#chatHistory'),list=all.filter(matches)
    const filtered=Object.values(filters).some(Boolean)
    const top=$('#chatList')?.scrollTop || 0
    const other=state.sessions
    const external=other.length?`<details data-keep="external" class="external-sessions"><summary>外部 dsh · ${other.length}</summary>
      ${hint('仅观察状态，请在原会话中操作。')}
      ${other.map(s=>`<div class="between">${hint(labelOf(s.space))}${chip(s.phase==='busy'?'执行中':'等待回应')}</div>`).join('')}</details>`:''
    const content=`<div class="between history-head"><b>最近会话</b>
      ${action('chat/filters',filtered?'已筛选':'筛选','link','',`aria-expanded="${filterOpen}"`)}</div>
      ${filterOpen?`<div class="chat-filters">${filterRow('workspace','全部工作区',state.spaces.map(s=>[s.id,s.label]))}
      ${filterRow('agent','全部 Agent',[...new Set(all.map(s=>s.agent))].map(id=>[id,agentLabel(id)]))}
      ${filterRow('status','未归档',[['all','所有状态'],...Object.entries(statuses)])}</div>`:''}
      <div id="chatList" role="list" aria-label="最近会话">${list.map(s=>`<button type="button" class="chat-choice ${selected===s.id?'current':''}"
        data-action="chat/open/${s.id}" aria-current="${s.id===selected}" title="${esc(s.title)}">
        <span class="group"><i class="dot ${({good:'',bad:'error',warm:'warm',sky:'sky'})[tone(s.status)] ?? 'off'}"></i>
        <strong class="ell grow">${esc(s.title)}</strong></span>
        <span class="ell">${esc(title(s))}</span>
        <span class="between"><small>${statuses[s.status]}</small>${hint(relative(s.updatedAt))}</span></button>`).join('') ||
        `<p class="chat-none">${filtered?'没有符合条件的会话':'还没有进行中的会话'}</p>`}
        ${nextPage()?action('chat/moreSessions','载入更早会话','small-btn'):''}
        ${external}</div>`
    patch(panel,content)
    $('#chatList').scrollTop=top
    $('#chatSplit').classList.toggle('picking',picker)
  }
  function saveView() {
    const box=$('#chatScroll')
    if(box && detail) reading.set(detail.id,atEnd(box)?'end':box.scrollTop)
  }
  function reset() {
    saveView()
    detail=undefined
    generation++
    turns.clear()
    older=false
    activeKey=null
    sendMode='auto'
    lastKey=undefined
  }
  function leave() {
    reset()
    ++opening
    earlier.clear()
    boundary=undefined
    picker=false
    $('#page').replaceChildren()
  }
  function render() {
    if (page==='approvals') return center()
    if (provisional && state.managedSessions.some(s=>s.id===provisional.id)) provisional=null
    const all=rows()
    const list=all.filter(matches)
    if (!list.some(s=>s.id===selected)) {
      reset()
      selected=list[0]?.id || ''
    }
    if (!$('#chatSplit')) {
      $('#page').innerHTML=`<section id="chatSplit"><aside id="chatHistory"></aside>
        <div id="chatPane"></div></section>`
    }
    renderList(all)
    const pane=$('#chatPane')
    if (!selected) {
      const first=!state.spaces.length,filter=Object.values(filters).some(Boolean)
      const html=`<div class="chat-empty">${round('chat','good')}
        <h2>${filter?'没有匹配的会话':first?'先添加一个工作区':'从一条消息开始'}</h2>
        <p>${filter?'试试其他工作区、Agent 或状态。':first?'登记项目目录后，选择支持交互的 Agent。':
          '选择工作区和 Agent。第一条消息创建原生会话，之后可以在这里继续追问。'}</p>
        ${filter?action('chat/resetFilters','重置筛选','ghost'):first?action('spaceNew','添加工作区','btn','plus'):
          action('chat/new','新建会话','btn','plus')}
        ${state.demo?hint('演示模式 · 试试用 Codex 为溪流 API 增加登录功能。'):''}</div>`
      patch(pane,html)
      return
    }
    if (!$('#chatScroll') || pane.dataset.selected!==selected) {
      pane.dataset.selected=selected
      markup.delete(pane)
      patch(pane,`<div id="chatHead"></div><div id="chatBanner"></div>
        <div id="chatScroll" tabindex="0" aria-label="会话消息"><div id="chatEarlier"></div>
          <div id="chatTurns"></div><div id="chatWelcome"></div></div>
        <div id="composeDock">
          ${action('chat/jump','有新内容','small-btn jump','down','hidden')}
          <div id="chatCompose">
          <textarea rows="2" id="chatText" maxlength="12000" aria-label="给 Agent 发送消息" disabled
            placeholder="输入消息，Shift + Enter 换行"></textarea>
          <div class="between"><div id="chatModes"></div><div class="group">
            ${action('chat/interrupt','停止','danger','stop','id="chatStop" hidden')}
            ${action('chat/send','发送','btn','plane','id="chatSend" disabled')}</div></div></div>
          <small id="chatHint"></small></div>`)
      $('#chatText').value=drafts.get(selected) || ''
      $('#chatScroll').addEventListener('scroll',()=>{
        const box=$('#chatScroll')
        if(!box) return
        following=atEnd(box)
        updateJump()
      })
    }
    update()
  }
  let focusTurn
  async function open(id,position) {
    const ticket=++opening
    if (!rows().some(s=>s.id===id)) {
      const {items}=await rpc('sessions',{window:true,id})
      if (ticket!==opening) return
      provisional=items[0]
    }
    if(selected!==id) reset()
    if(!rows().some(s=>s.id===id && matches(s))) {
      filters.workspace=filters.agent=''
      filters.status=rows().some(s=>s.id===id && s.status==='archived')?'archived':''
    }
    selected=id
    focusTurn=Number.isSafeInteger(position)?{id,position}:null
    if (focusTurn) activeKey=null
    picker=false
    navigate('sessions')
  }
  function update(force=false) {
    if (page==='approvals') return loadCenter(force)
    if (page!=='sessions' || !selected) return
    const s=rows().find(x=>x.id===selected)
    const running=state.monitor.running.find(r=>r.sessionId===selected)
    const key=JSON.stringify([s,running?.revision,running?.activity?.seq,state.counts.requests,state.paused])
    if(!force && key===activeKey) return
    activeKey=key
    read()
  }
  async function read() {
    if(fetching) { again=true;return }
    const id=selected,epoch=generation
    fetching=true
    try {
      const watch=[...turns.values()].filter(t=>['running','queued','unverified'].includes(t.status)).map(t=>t.position)
      const target=focusTurn?.id===id?focusTurn:null
      if (target && !watch.includes(target.position)) watch.push(target.position)
      const data=await rpc('session',{id,watch})
      if (epoch!==generation || page!=='sessions' || id!==selected) return
      const initial=!detail
      detail=data
      for (const t of data.turns) turns.set(t.position,t)
      older=turns.size && !turns.has(1)
      drawDetail(initial)
      if (target && focusTurn===target) {
        const t=turns.get(target.position)
        const heading=[...$('#chatTurns').children].find(n=>n.dataset.ref==='turn:'+t?.id)
        heading?.scrollIntoView({block:'start'})
        focusTurn=null
      }
    } catch(e) {
      if(epoch===generation) {
        activeKey=null
        report(e)
      }
    } finally {
      fetching=false
      if (again) {again=false;update(true)}
    }
  }
  function header(s) {
    const info=title(s)+' · '+environment(s.target)+' · '+(s.mode==='plan'?'分析模式':'工作区可写')
    return `<div class="group">
      ${square('chat/pick','grid','切换会话','list-toggle')}
      ${agentTag(s)}<div class="grow"><div class="group"><h2 class="ell" title="${esc(s.title)}">${esc(s.title)}</h2>${status(s)}</div>
      <div class="ell sub" title="${esc(showPath(s.target))}">${esc(info)}</div></div>
      ${s.lifecycle!=='open'?action('chat/resume','恢复','small-btn','retry',s.canResume?'':'disabled'):''}
      ${s.mission?square('mission/open/'+s.mission+'/'+s.step,'branch','返回超级任务 · '+s.step):''}
      ${s.environment?square('env/open/'+s.environment,'layers','执行环境与成果'):''}
      ${square('chat/manage','dots','会话详情与管理')}</div>`
  }
  function banner(s) {
    const hold=s.status==='disconnected',closed=['closed','archived'].includes(s.status)
    const last=s.turns.find(t=>t.jobId===s.jobId)
    let text=[s.error,s.reason].filter(Boolean).join(' · ') || (hold?(s.simulated?'模拟离线中，恢复连接后核对最新请求。':
      (last?.error || '正在核对执行状态。')+' 工作区仍受保护。'):closed?'会话已'+(s.status==='closed'?'关闭':'归档')+'，恢复后可继续对话。':
      state.paused?'分发已暂停，新轮次会留在队列。':'')
    if (s.offline) text='模拟离线中，恢复连接后核对最新请求。'
    const button=s.simulated && s.jobId && !['queued','interrupting'].includes(s.status)?
      action(s.offline?'chat/reconnect':'chat/disconnect',s.offline?'恢复连接':'模拟断线','small-btn','retry'):
      hold && s.jobId?action('job/'+s.jobId,'核实现场','small-btn','shield'):''
    if(!text && !button) return ''
    return `<div class="chat-state between ${text?'caution':''}">
      <span>${esc(text || '演示中，未连接真实模型。')}</span>${button}</div>`
  }
  const atEnd=box=>box.scrollHeight-box.scrollTop-box.clientHeight<42
  function pendingOutside(box) {
    const pending=$('#chatScroll .request-card.pending')
    if (!pending) return
    const bounds=box.getBoundingClientRect()
    const card=pending.getBoundingClientRect()
    // Leave tall cards readable while the user moves between detail and
    // controls. Only offer a jump for a card outside the current view.
    if (card.bottom<=bounds.top+32 || card.top>=bounds.bottom-32 ||
        (card.top>=bounds.top && card.bottom>bounds.bottom+2)) return pending
  }
  function updateJump(newContent=false) {
    const box=$('#chatScroll'),jump=$('.jump')
    if(!box || !jump) return
    const pending=pendingOutside(box)
    if (pending) {
      const up=pending.getBoundingClientRect().top<box.getBoundingClientRect().top
      patch(jump,icon(up?'up':'down',14)+(pending.querySelector('.request-questions')?'查看提问':'查看待审批'))
      jump.dataset.request=pending.dataset.request
      jump.hidden=false
    } else {
      if (jump.dataset.request) {
        delete jump.dataset.request
        patch(jump,icon('down',14)+'有新内容')
        jump.hidden=true
      }
      if (atEnd(box)) jump.hidden=true
      else if (newContent) jump.hidden=false
    }
  }
  function jumpToUpdate() {
    const box=$('#chatScroll'),pending=pendingOutside(box)
    if (pending) {
      const card=pending.getBoundingClientRect()
      const rect=box.getBoundingClientRect()
      box.scrollTop+=card.height>box.clientHeight?card.top-rect.top:card.bottom-rect.bottom+9
    } else box.scrollTop=box.scrollHeight
    $('.jump').hidden=true
  }
  function offset(box) {
    const y=box.getBoundingClientRect().top
    const mark=[...box.querySelectorAll('[data-ref]')].find(el=>el.getBoundingClientRect().bottom>y)
    return {mark,top:mark?.getBoundingClientRect().top,sticky:atEnd(box),height:box.scrollHeight}
  }
  function drawDetail(initial=false,prepend=false) {
    const s=detail
    const box=$('#chatScroll'),anchor=offset(box)
    patch($('#chatHead'),header(s))
    patch($('#chatBanner'),banner(s))
    patch($('#chatEarlier'),older?action('chat/older','加载更早的对话','link','retry'):'')
    const content=[...turns.values()].sort((a,b)=>a.position-b.position)
    const entries=[]
    for (const [i,turn] of content.entries()) {
      const gap=i && turn.position-content[i-1].position-1
      if (gap>0) entries.push(['gap:'+turn.id,action('chat/older/'+turn.position,'加载中间的 '+gap+' 轮','link','retry')])
      entries.push(...turnEntries(turn,s))
    }
    reconcile($('#chatTurns'),entries)
    const example=state.demo?(s.agent==='pi' || s.mode==='plan'?'请检查登录失败的异常处理':'帮我实现登录功能，并请求审批'):''
    const welcome=content.length?'':`<div class="chat-empty">${round('chat','good')}<h2>开始与 ${esc(agentLabel(s.agent))} 对话</h2>
      <p>${s.bound?'下一轮会核对已有原生会话。':'发送后核对协议、目录和权限。可见消息保存在本机，原生上下文由 Agent 管理。'}</p>
      ${example?action('chat/example',example,'light','plane'):''}</div>`
    patch($('#chatWelcome'),welcome)
    composer()
    refreshClocks()
    const saved=reading.get(s.id)
    if (initial) box.scrollTop=typeof saved==='number'?saved:box.scrollHeight
    else if (anchor.sticky && !prepend) box.scrollTop=box.scrollHeight
    else {
      if(anchor.mark?.isConnected) box.scrollTop+=anchor.mark.getBoundingClientRect().top-anchor.top
    }
    if (atEnd(box)) {
      // Keep the top of an otherwise visible approval above the next queued
      // turn. Preserve the reader's anchor when they navigated further away.
      const card=$('#chatScroll .request-card.pending')?.getBoundingClientRect()
      const obscured=card && box.getBoundingClientRect().top-card.top
      if (obscured>0 && obscured<32 && card.height<box.clientHeight-8) box.scrollTop-=obscured+6
    }
    following=atEnd(box)
    updateJump(!prepend && !initial && anchor.height!==box.scrollHeight)
  }

  // Deliberately small Markdown subset. Tokens are escaped before inserting
  // markup. Links, media and embedded HTML stay inert, including in code.
  const inline=text=>esc(text).replace(/`([^`\n]{1,1024})`|\*\*([^*\n]{1,1024})\*\*/g,
    (_,code,strong)=>code?'<code>'+code+'</code>':'<strong>'+strong+'</strong>')
  function richText(message) {
    const lines=message.body.split('\n')
    let result='',code=null,language='',part=0
    const block=()=>{
      result+=`<div class="code-block"><div class="between">${esc(language || '代码')}
        ${square('chat/code/'+message.id+'-'+part,'copy','复制代码')}</div>
        <pre id="code-${message.id}-${part++}">${esc(code.join('\n'))}</pre></div>`
      code=null
    }
    let text=[]
    const flush=()=>{if(text.length) result+=`<div>${inline(text.join('\n'))}</div>`;text=[]}
    for (const line of lines) {
      const fence=/^```([\w.+-]{0,30})\s*$/.exec(line)
      if (code) {
        if (fence && !fence[1]) block()
        else code.push(line)
      } else if (fence && part<64) {flush();code=[];language=fence[1]}
      else if(/^#{1,4} /.test(line)) {flush();result+='<b>'+inline(line.replace(/^#+ /,''))+'</b>'}
      else text.push(line)
    }
    if(code) block()
    flush()
    return result
  }
  function messageItem(m,s) {
    const user=m.role==='user'
    const label=user?kinds[m.kind] || '你':agentLabel(s.agent)
    const delivery=user && m.delivery!=='accepted'?' · '+(deliveries[m.delivery]||''):''
    return `<article class="chat-message ${user?'mine':'theirs'}">
      <div class="group"><b>${esc(label)}</b>${hint(activityTime(m.createdAt)+delivery)}
      ${square('chat/copy/'+m.id,'copy','复制消息')}</div>
      <div class="chat-body selectable">${user?esc(m.body):richText(m)}</div></article>`
  }
  function turnEntries(t,s) {
    const start=t.status==='running',waiting=t.status==='queued',held=t.status==='unverified'
    const stats=t.events || []
    const usage=stats.findLast(e=>e.type==='usage_updated')?.metadata
    const token=usage?.contextTokens!=null?' · 上下文 '+usage.contextTokens+' / '+usage.contextWindow:
      usage?.inputTokens!=null || usage?.outputTokens!=null?' · 输入 '+(usage.inputTokens ?? '—')+' / 输出 '+(usage.outputTokens ?? '—')+' tokens':''
    const time=t.started?' · '+duration(t.started,t.finished):''
    const title='第 '+t.position+' 轮 · '+formatTime(t.createdAt)+(waiting?' · 排队中':'')
    const cancel=waiting?action('cancel/'+t.jobId,'取消排队','link'):
      !state.demo && !s.environment && !s.jobId && t.status==='succeeded' && s.target?.kind==='local'?
        action('harness/transfer/'+t.jobId,'交给其他工具','link'):''
    const items=[['turn:'+t.id,`<div class="between wrap"><span>${title}${time}${esc(token)}</span>
      <div class="group">${cancel}${action('job/'+t.jobId,'执行 #'+t.jobId,'link','activity')}</div></div>`,'turn-head']]
    const data=t.messages.map(m=>({type:'message',m,at:m.createdAt}))
    for (const a of t.requests) data.push({type:'request',a,at:a.createdAt})
    const activity=activityRows(stats.filter(e=>['tool_started','tool_completed','warning','error','file_changed'].includes(e.type)))
    if(activity.length) {
      const files=[...new Set(activity.filter(e=>e.type==='file_changed').map(e=>e.metadata?.path).filter(Boolean))]
      const last=activity.at(-1)
      const blocked=start && last.type==='tool_started' && ['waiting_input','waiting_approval'].includes(s.status)
      const title=(blocked?'等待回应 · ':start && last.type==='tool_started'?'正在':'')+last.summary
      const summary=files.length?'已变更 '+files.length+' 个文件':activity.length+' 项活动'
      const html=`<details class="chat-tools" data-keep="tools"><summary>${icon('terminal',15)}
        <span>${summary}</span><span class="ell dim">${esc(title)}</span>${icon('down',14)}</summary>
        <ol class="selectable">${activity.map(e=>`<li>${activityText(e,start)}</li>`).join('')}</ol>
        ${t.hasEarlier?action('job/'+t.jobId,'查看完整执行记录','link','go'):''}</details>`
      data.push({type:'activity',at:Math.max(t.createdAt,activity[0].timestamp),html})
    }
    // Host and node clocks can differ. Keep the first input and the final
    // answer at their logical boundaries regardless of remote timestamps.
    const rank=row=>row.m?.kind==='prompt'?-1:row.m?.role==='assistant' && row.m.kind==='answer'?1:0
    data.sort((a,b)=>rank(a)-rank(b) || a.at-b.at)
    for(const part of data) {
      if(part.m) items.push(['msg:'+part.m.id,messageItem(part.m,s)])
      if(part.a) items.push(['req:'+part.a.id,card(part.a)])
      if(part.html) items.push(['activity:'+t.id,part.html])
    }
    if (start && t.preview && !s.offline) {
      items.push(['preview:'+t.id,`<article class="chat-message theirs"><div class="group"><b>${esc(agentLabel(s.agent))}</b>
        ${hint('正在回复…')}</div><div class="chat-body selectable">${esc(t.preview)}</div></article>`])
    }
    const last=stats.at(-1)
    const notice=held?'需要核实执行现场':
      start?(s.status==='waiting_approval'||s.status==='waiting_input'?'':s.offline?'正在等待重连':
        s.status==='interrupting'?'正在停止本轮':last?.summary || statuses[s.status]):
        t.status==='cancelled'?(t.issue==='declined'?t.error:'已停止本轮'):t.error || ''
    if (notice) items.push(['notice:'+t.id,`<div class="group">${icon(waiting?'wait':held?'shield':start?'busy':'error',14)}
      <span>${esc(notice)}</span></div>`,'turn-notice'])
    return items
  }
  function composer() {
    if(!detail || !$('#chatText')) return
    const s=detail
    const choices=[['auto',s.canSteer?'本轮追加':s.jobId?'排到下一轮':'发送消息']]
    if (s.canSteer) choices.push(['next','排到下一轮'])
    if (s.canFollow) choices.push(['follow_up','原生后续消息'])
    if (!choices.some(([value])=>value===sendMode)) sendMode='auto'
    patch($('#chatModes'),choices.length>1?
      `<select aria-label="发送方式" id="chatMode">${options(choices,sendMode)}</select>`:
      `<span>${s.jobId?'下一轮':'Enter 发送'}</span>`)
    const input=$('#chatText'),send=$('#chatSend')
    input.disabled=!s.canSend
    send.hidden=!!s.mission
    $('#chatModes').hidden=!!s.mission
    input.hidden=!!s.mission
    send.disabled=!s.canSend || !input.value.trim() || sending
    $('#chatStop').hidden=!s.canInterrupt
    const text=sendMode==='follow_up'?'跟进':s.canSteer && sendMode==='auto'?'追加':s.jobId?'排队':'发送'
    patch(send,icon('plane',16)+text)
    const info=s.mission?'由超级任务管理，请在原步骤发起后续执行。':!s.canSend?(s.status==='disconnected'?'连接中断期间，暂停发送和审批。':
      s.reason?'请核对原执行环境。':s.status==='interrupting'?'正在等待停止证据。':'请先恢复会话，再发送新消息。'):
      sendMode==='follow_up'?'由 Pi 在当前工作完成后处理。':s.canSteer && sendMode==='auto'?'立即追加到当前轮次。':
      s.jobId?(s.canSteer?'等待当前轮次结束。':'当前无法实时追加，消息会按顺序排到下一轮。'):
      s.bound?'继续原生上下文 · Shift + Enter 换行':'首次发送时建立原生会话 · Shift + Enter 换行'
    $('#chatHint').textContent=info+(s.queued?' 已排队 '+s.queued+' 轮。':'')
  }
  async function send() {
    const s=detail,text=val('chatText')
    if(!s?.canSend || !text.trim() || sending || composing) return
    const mode=sendMode==='auto'?(s.canSteer?'steer':'next'):sendMode
    const key=JSON.stringify([s.id,text,mode,s.runId])
    if(lastKey?.key!==key) lastKey={key,id:crypto.randomUUID()}
    sending=true
    composer()
    try {
      await rpc('sendMessage',{id:s.id,text,mode,clientKey:lastKey.id,expectedRun:s.runId})
      if(drafts.get(s.id)===text) drafts.delete(s.id)
      lastKey=null
      if(selected===s.id && $('#chatText') && val('chatText')===text) {
        $('#chatText').value=''
        $('#chatText').style.height=''
        $('#chatText').focus()
      }
      if(s.id===selected && page==='sessions') await read()
    } finally { sending=false;composer() }
  }

  function answerFields(a) {
    if (a.requestType!=='input' || !a.valid) return ''
    return `<div class="request-questions">${a.questions.map((q,i)=>{
      const id='response-'+a.id+'-'+i
      return q.free?`<label>${esc(q.question)}<input id="${id}" maxlength="1000" autocomplete="off" placeholder="输入答复，不要填写密码或密钥" list="${id}-options">
        <datalist id="${id}-options">${q.options.map(item=>`<option value="${esc(item)}"></option>`).join('')}</datalist></label>`:
        select(q.question,id,[['','请选择'],...q.options.map(item=>[item,item])],'')
    }).join('')}</div>`
  }
  function card(a,inCenter=false) {
    const target=a.target,input=a.requestType==='input'
    const open=a.status==='pending',valid=a.valid && a.expiresAt>Date.now()
    const label=({pending:valid?input?'等待补充':'待审批':'待核实',expired:'已过期',revoked:'已撤回',cancelled:'已取消',
      decided:({allow:'已允许本次',deny:'已拒绝',answer:'已答复'})[a.decision]})[a.status]
    const delivery=a.status==='decided'?' · '+(deliveries[a.deliveryStatus] || '送达待核实'):''
    const notes=[target.runnerId?'实例 '+target.runnerId:'',target.containerId?'容器 '+target.containerId:'',
      '请求 '+a.id,'执行 '+a.runId,'发起于 '+traceTime(a.createdAt),
      a.decidedAt?'决定于 '+traceTime(a.decidedAt):''].filter(Boolean).map(text=>`<div class="path">${esc(text)}</div>`).join('')
    const controls=valid?`<div class="group request-buttons">
        ${action('chat/deny/'+a.id,input?'跳过':'拒绝','ghost')}
        ${input?action('chat/answer/'+a.id,'提交答复','btn','plane'):
          a.options.includes('allow')?action('chat/allow/'+a.id,'仅允许本次','btn','check'):
            action('chat/allow/'+a.id,'仅允许本次','ghost','','disabled title="'+esc(a.scope)+'"')}</div>`:''
    return `<section class="request-card ${valid?'pending':''}" data-request="${a.id}" data-expires="${a.expiresAt}">
      <div class="between"><div class="group">${icon(input?'chat':'shield',18)}<h3>${esc(a.summary)}</h3>
        ${a.simulated?chip('演示'):''}</div>${chip(label+delivery,valid?'warm':a.deliveryStatus==='unknown'?'bad':'')}</div>
      ${inCenter?`<button class="link ell open-session" data-action="chat/open/${a.sessionId}">${esc(a.title)} ${icon('go',14)}</button>`:''}
      <div class="request-place">${esc(title(a))} · ${esc(environment(target))} · ${a.mode==='work'?'工作区可写':'分析模式'}
        <div class="path">${esc(showRoot(target))}</div>${a.environment?Env.tag(a.environment):''}</div>
      ${input && valid?answerFields(a):`<div class="request-op selectable">${esc(a.operation)}</div>`}
      <div class="between wrap"><span class="request-scope">${esc(a.scope)}</span>
      <small>${activityTime(a.createdAt)}${open?' 发起 · '+activityTime(a.expiresAt)+' 到期':''}</small></div>
      ${open && !valid?hint(a.issue || '当前无法处理，请重连或核实会话状态。'):''}
      <div class="request-end"><details data-keep="request"><summary>查看标识</summary>${notes}</details>${controls}</div>
    </section>`
  }
  async function respond(kind,id) {
    if(responses.has(id)) return
    responses.add(id)
    try {
      const fields=$$('[data-request="'+id+'"] .request-questions input,[data-request="'+id+'"] .request-questions select')
      const answers=kind==='answer'?fields.map(el=>el.value.trim()):undefined
      if(answers?.some(x=>!x)) throw new Error('请先填写全部答复。')
      const result=await rpc('respond',{id,decision:kind,answers})
      toast(kind==='answer'?'答复已登记，正在送达':kind==='allow'?'已登记本次允许，正在送达':'已登记拒绝，正在送达')
      for(const el of $$('[data-request="'+id+'"]')) patch(el.parentElement,card(result,page==='approvals'))
    } finally {
      responses.delete(id)
      update(true)
    }
  }

  let centerKey,centerVersion=0
  function center() {
    if (!$('#requestList')) {
      centerKey=null
      $('#page').innerHTML=`<section class="approval-view">
        <div id="requestTabs" class="between"></div>
        <div id="requestList"></div></section>`
    }
    patch($('#requestTabs'),`<div class="tabbar">
      ${action('chat/pending','待处理 '+((state.counts.requests+(state.counts.missions||0)) || ''),'tab'+(!history?' active':''))}
      ${action('chat/history','已处理','tab'+(history?' active':''))}</div>
      ${hint(history?'最近 200 项记录':'仅限本机处理 · 每次独立授权')}`)
    loadCenter()
  }
  async function loadCenter(force=false) {
    const key=JSON.stringify([history,state.counts.requests,state.missions?.lastDecision,state.missions?.pending,state.missions?.requests,state.managedSessions.map(s=>[s.id,s.status,s.updatedAt,s.requestId,s.title])])
    if (key===centerKey && !force) return
    centerKey=key
    const version=++centerVersion
    try {
      const [list,decisions]=await Promise.all([rpc('approvals',{history}),history?rpc('missionDecisions'):[]])
      if (page!=='approvals' || version!==centerVersion) return
      const empty=`<div class="chat-empty">${round('shield','good')}<h2>${history?'还没有处理记录':'暂无待处理请求'}</h2>
        <p>${history?'允许、拒绝、过期和撤回的请求都可以在这里查看。':'超级任务的待确认事项、会话请求和需要补充的信息会显示在这里。'}</p>
        ${action('page/sessions','查看会话','ghost','chat')}</div>`
      const rows=list.map(a=>[a.id,card(a,true),a.decidedAt || a.createdAt])
      if (history) {
        rows.push(...Missions.decisions(decisions))
        rows.sort((a,b)=>b[2]-a[2]).splice(200)
        for (const row of rows) row.pop()
      } else rows.push(...Missions.pending())
      reconcile($('#requestList'),rows.length?rows:[['empty',empty]])
    } catch(e) {centerKey=null;report(e)}
  }
  let choiceVersion=0
  async function newSheet(envId,resume) {
    if(!state.spaces.length) return showSpace()
    const chosen=envId && state.environments.find(e=>e.id===envId)
    if (envId && !chosen) throw new Error('执行环境状态已变化，请刷新列表')
    const initial=space(chosen?.space || resume?.selected) || space(filters.workspace) || space(focusSpace) || (state.demo && space('stream')) || state.spaces[0]
    sheet('chatNew','新建会话',`<div class="cols">${select('工作区','chatSpace',spaceOptions(),initial.id)}
      ${select('AI 工具','chatAgent',[],initial.agent)}</div><div id="envPicker"></div><div id="chatLimit"></div>
      ${field('会话名称','chatTitle','','例如，登录与授权','maxlength="80"')}
      ${area('第一条消息（可稍后发送）','chatFirst',resume?.prompt || '',state.demo?'试试「帮我实现登录功能」':'描述目标和约束，避免输入凭据',12000)}
      ${resume?hint('从任务带入了项目和正文，不附加项目摘录或原生历史。取消可返回原任务。'):''}
      ${hint(state.demo?'演示使用临时数据，不连接模型或远端。':'仅发送本轮消息。涉及的原生历史与工具权限由目标环境管理。')}`,
      action('dismiss','取消')+action('chat/create','创建会话','btn','chat','id="createChat" disabled'),{key:crypto.randomUUID(),chosen,resume,
        requestedInstance:resume && !resume.automatic?resume.tool:null,
        analysisOnly:!!resume && !resume.write && initial.mode==='work',commands:!!resume?.commands})
    if (chosen || resume) $('#chatSpace').disabled=true
    await chooseAgent()
  }
  async function chooseAgent() {
    const s=space(val('chatSpace'))
    const request=++choiceVersion
    $('#createChat').disabled=$('#chatAgent').disabled=true
    const prompt=val('chatFirst').trim()
    const {analysisOnly,commands}=currentSheet
    const data=await rpc('sessionOptions',{space:s.id,detailed:true,prompt,analysisOnly,commands})
    if (request!==choiceVersion || currentSheet?.kind!=='chatNew') return
    const chosen=currentSheet.chosen
    const choices=data.choices
    currentSheet.previewText=prompt
    currentSheet.choices=choices
    currentSheet.suggestion=data
    for (const a of choices) {
      if (a.tool) a.label=AITools.title(a.tool)+
        (a.available?a.agent===data.preferred?' · 推荐':'':' · '+a.reason)
      else if (a.copyAvailable && !s.runner) a.label=agentLabel(a.agent)+' · 仅独立环境'
      else if (a.available && data.mode && !state.agents[a.agent]?.custom) a.label=agentLabel(a.agent)+' · 命令配置'
    }
    const list=choices.filter(a=>a.available || a.containerAvailable || a.copyAvailable)
    const requested=currentSheet.requestedInstance
    const best=list.find(a=>a.agent===(chosen?.agent || requested || data.preferred))
    const placeholder=requested?'此处无法使用原工具，请重新选择':data.mode?'请选择本次会话工具':'请选择其他工具'
    $('#chatAgent').disabled=!list.length || !!chosen
    $('#chatAgent').innerHTML=(!best && (requested || list.length)?'<option value="" selected disabled>'+placeholder+'</option>':'')+choices.map(a=>`<option value="${esc(a.agent)}" ${a.available || a.containerAvailable || a.copyAvailable?'':'disabled'}
      ${(best?.agent ?? (!list.length && !requested?s.agent:''))===a.agent?'selected':''}>${esc(a.label || agentLabel(a.agent)+(a.available?'':a.copyAvailable?' · 独立环境 '+s.environmentAgents[a.agent]:a.containerAvailable?' · 需托管容器':' · 单次任务'))}</option>`).join('')
    syncEnvironment()
  }
  function syncEnvironment() {
    const s=space(val('chatSpace'))
    const agent=val('chatAgent')
    if (!currentSheet.resume) CopyChoice.mount(s,agent,currentSheet.chosen?.id)
    const c=CopyChoice.current()
    const info=currentSheet.suggestion
    const view=info?.permission?{...s,mode:info.permission}:s
    const primary=currentSheet.choices?.find(a=>a.agent===(agent || (info?.mode?null:s.agent)))
    const viaDocker=c?.selected?.mode==='docker'
    const available=!!(agent && (primary?.available || (viaDocker && primary?.containerAvailable) || (c?.selected && primary?.copyAvailable)))
    $('#createChat').disabled=!available || !CopyChoice.ready() ||
      !!info?.mode && currentSheet.previewText!==val('chatFirst').trim()
    $('#createChat').textContent=val('chatFirst').trim()?'创建并发送':'创建会话'
    if (c?.selected) {
      $('#chatLimit').innerHTML=hint('每一轮复用同一环境及基线，关闭后仍保留成果。归档会话后才可回收。')
      return
    }
    if (!CopyChoice.ready()) { $('#chatLimit').innerHTML='';return }
    const unavailable=primary && !primary.available && primary
    const observed=primary?.probe
    const nodeInfo=observed?.available?'上次检查支持会话 v'+observed.version+'，发送前会重新核对。':
      observed?'策略变更后请重新检查。':'首次发送前将核对交互协议与节点策略。'
    $('#chatLimit').innerHTML=`<div class="chat-target"><div class="group">${icon(s.kind)}
        <b>${esc(environment(s))}</b>${chip(modes[view.mode],view.mode==='work'?'warm':'good')}</div>
        <div class="path">${esc(showRoot(s))}</div>
        ${primary?.tool?.version?hint(AITools.title(primary.tool)+' · '+primary.tool.version):''}</div>`+
      (info?.summary && (!agent || primary?.tool && agent===info.preferred)?hint(info.summary):'')+
      (currentSheet.requestedInstance && !agent?hint(currentSheet.choices.find(c=>c.agent===currentSheet.requestedInstance)?.reason || '原工具不可用，请重新选择。'):'')+
      (primary?.tool?notice(esc(AITools.scope(primary.tool,view)+' · '+(primary.tool.model || '默认模型')),'shield','warm'):
        agent && !state.demo && !unavailable?hint('由目标程序管理账号与模型，可能计费。创建后不能更换工具、目录或权限。'):'')+
      (unavailable?notice(esc(agentLabel(primary.agent)+' · '+unavailable.reason),'error','warm'):'')+
      (s.runner?`<div class="between">${hint(nodeInfo)}${action('chat/probe','检查节点','small-btn','retry')}</div>`:'')
  }
  async function probeSession() {
    const sheet=currentSheet,id=val('chatSpace')
    const button=$('[data-action="chat/probe"]')
    if (!button || button.disabled || !space(id)?.runner) return
    button.disabled=true
    button.textContent='检查中…'
    try {
      const result=await rpc('runnerProbe',{space:id})
      if (sheet!==currentSheet || id!==val('chatSpace')) return
      if (result.status!=='ready') toast(result.detail)
      else if (result.interaction && !result.interaction.available) toast(result.interaction.detail)
      else toast('节点检查完成，未发送会话内容')
      await chooseAgent()
    } finally {
      button.disabled=false
      button.textContent='检查节点'
    }
  }
  async function create() {
    if ($('#createChat').disabled) return
    const data={space:val('chatSpace'),...AITools.selection(val('chatAgent')),title:val('chatTitle'),text:val('chatFirst').trim(),
      clientKey:currentSheet.key,environment:CopyChoice.value()}
    const dialog=currentSheet
    if (!data.environment) {
      data.stamp=dialog.choices.find(c=>c.agent===val('chatAgent'))?.stamp
      data.analysisOnly=dialog.analysisOnly
      data.commands=dialog.commands
      data.selection=!dialog.requestedInstance && data.instance?'auto':'manual'
    }
    const result=await rpc('newSession',data)
    if (dialog!==currentSheet) return
    dialog.resume=null
    provisional=result
    dismiss()
    open(result.id)
    if(!data.text) await read()
    $('#chatText')?.focus()
  }
  function manage() {
    const s=detail
    if(!s) return
    const inactive=!s.jobId
    const caps=s.capabilities
    const features=caps?[['sessionResume','原生恢复'],['steering','实时追加'],['followUp','原生跟进'],
      ['approvals','工具审批'],['userInput','提问'],['historyReplay','历史重放']].filter(([k])=>caps[k]).map(([,v])=>v).join(' · '):
      '首次发送后协商'
    const body=field('会话名称','chatRename',s.title,'','maxlength="80"')+
      `<div class="summary-grid">
        <b>Agent</b><span>${esc(agentLabel(s.agent))} ${esc(s.simulated?'演示':s.version)}</span>
        <b>工作区</b><span class="path">${esc(labelOf(s.space))} · ${esc(modes[s.mode])}</span>
        ${destinationInfo(s.target,s.target.containerId)}
        ${s.environment?'<b>独立环境</b>'+Env.tag(s.environment):''}
        ${s.target?.decision?`<b>创建时选择</b><span>${esc(HarnessUI.label(s.target.decision.selected)+' · '+s.target.decision.summary)}</span>`:''}
        <b>原生会话</b><span class="path">${esc(s.nativeId || '尚未建立')}</span>
        <b>本地会话</b><span class="path">${esc(s.id)}</span>
        <b>已协商</b><span>${esc(features)}</span></div>
        ${hint(s.reason || (inactive?'关闭和归档都保留原生历史。恢复后发送新消息时会核对原生会话，不重发旧消息。':
          '请先停止或等待活动轮次结束，再关闭或归档。'))}
        <div class="group wrap">
          ${s.canResume && s.lifecycle!=='open'?action('chat/resume','恢复会话','ghost','retry'):''}
          ${!['closed','archived'].includes(s.status)?action('chat/close','关闭会话','ghost','close',inactive?'':'disabled'):''}
          ${s.status==='archived'?(s.mission?'':action('chat/delete','清理本地记录','danger','archive')):
            action('chat/archive','归档','ghost','archive',inactive?'':'disabled')}
        </div>`
    sheet('chatManage','会话详情',body,action('dismiss','取消')+action('chat/rename','保存名称','btn'),{id:s.id})
  }
  async function change(action) {
    const s=detail
    const id=currentSheet?.id || s?.id
    if (!id) return
    const result=await rpc('changeSession',{id,action,title:val('chatRename'),expectedRun:s?.runId,expectedTurn:s?.turnId})
    if (modal.open) dismiss()
    if (action==='clear') {
      drafts.delete(id);reading.delete(id);provisional=null
      earlier.delete(id)
      if (boundary===id) boundary=undefined
      reset()
      selected=''
      toast('已清理本地会话，保留原生历史与执行记录')
      return
    }
    if (action==='resume') {
      filters.status=''
      toast('已重新打开，下次发送时核对原生上下文')
    }
    if (action==='interrupt') toast('已请求停止当前轮次')
    if (action==='archive') toast('已归档，可在状态筛选中找回')
    if (action==='reconnect') toast('已恢复连接，已同步原来的轮次')
    if (action==='disconnect') toast('模拟离线，演示任务继续保留')
    if (result.id===selected) update(true)
  }
  async function handle(cmd) {
    const [,actionName,id]=cmd.split('/')
    switch(actionName) {
      case 'new': return newSheet(id)
      case 'probe': return probeSession()
      case 'create': return create()
      case 'open': return open(id)
      case 'moreSessions': {
        const before=nextPage()
        if (!before) return
        const {items,next}=await rpc('sessions',{window:true,before})
        if (page!=='sessions' || before!==nextPage()) return
        for (const row of items) earlier.set(row.id,row)
        boundary=next
        return render()
      }
      case 'pick': picker=!picker;return render()
      case 'filters':filterOpen=!filterOpen;return render()
      case 'resetFilters':filters.workspace=filters.agent=filters.status='';return render()
      case 'history':case 'pending': history=actionName==='history';$('#main').scrollTop=0;return center()
      case 'manage':return manage()
      case 'example': {
        const input=$('#chatText')
        if (!input.value) {
          input.value=$('#chatWelcome button').textContent.trim()
          input.dispatchEvent(new Event('input',{bubbles:true}))
        }
        input.focus()
        return
      }
      case 'send':return send()
      case 'deny':case 'allow':case 'answer':return respond(actionName,id)
      case 'delete':return sheet('chatDelete','清理本地会话记录？',
        notice('可见消息、审批和本地绑定将删除，无法通过工作台继续此会话。仍保留执行摘要、Runner 记录与原生历史。','error','warm'),
        action('dismiss','取消')+action('chat/clear','仅清理本地会话','danger'),{id:currentSheet?.id || detail.id})
      case 'interrupt':case 'close':case 'resume':case 'archive':case 'clear':case 'rename':case 'disconnect':case 'reconnect':
        return change(actionName)
      case 'jump':return jumpToUpdate()
      case 'older': {
        const epoch=generation
        const before=id?Number(id):Math.min(...turns.keys())
        const prior=id?Math.max(0,...[...turns.keys()].filter(n=>n<before)):0
        const data=await rpc('session',{id:selected,before,limit:id?Math.max(1,Math.min(50,before-prior-1)):12})
        if (generation!==epoch) return
        for (const turn of data.turns) if(!turns.has(turn.position)) turns.set(turn.position,turn)
        older=turns.size && !turns.has(1)
        return drawDetail(false,true)
      }
      case 'code':case 'copy': {
        const text=actionName==='code'?$('#code-'+id)?.textContent:
          [...turns.values()].flatMap(t=>t.messages).find(m=>String(m.id)===id)?.body
        if (text) {await rpc('copy',{text});toast(actionName==='code'?'代码已复制':'消息已复制')}
      }
    }
  }
  document.addEventListener('input',e=>{
    const el=e.target
    if(el.id!=='chatText') return
    if(selected) drafts.set(selected,el.value)
    const pin=atEnd($('#chatScroll'))
    el.style.height=''
    el.style.height=Math.min(148,Math.max(52,el.scrollHeight))+'px'
    composer()
    if(pin) $('#chatScroll').scrollTop=$('#chatScroll').scrollHeight
  })
  window.addEventListener('resize',()=>{
    const box=$('#chatScroll')
    if (box && following) box.scrollTop=box.scrollHeight
    if (box) updateJump()
  })
  document.addEventListener('change',e=>{
    const el=e.target
    if(el.id==='chatSpace') chooseAgent().catch(report)
    if(el.id==='chatAgent') {
      currentSheet.requestedInstance=el.value || null
      syncEnvironment()
    }
    if(el.id==='chatMode') {sendMode=el.value;composer()}
    if(el.dataset.filter) {filters[el.dataset.filter]=el.value;render()}
  })
  document.addEventListener('keydown',e=>{
    if(e.target.id!=='chatText' || modal.open || e.key!=='Enter' || e.shiftKey || composing || e.isComposing || e.keyCode===229) return
    e.preventDefault()
    if(!e.repeat) send().catch(report)
  })
  let firstTimer
  function firstChanged(event) {
    if (currentSheet?.kind!=='chatNew' || event.target.id!=='chatFirst') return
    $('#createChat').textContent=val('chatFirst').trim()?'创建并发送':'创建会话'
    if (!space(val('chatSpace'))?.harness || currentSheet.chosen || CopyChoice.selected()) return
    const dialog=currentSheet
    ++choiceVersion
    clearTimeout(firstTimer)
    $('#createChat').disabled=true
    if (!event.isComposing) firstTimer=setTimeout(()=>{
      if (dialog===currentSheet) chooseAgent().catch(report)
    },150)
  }
  document.addEventListener('input',firstChanged)
  document.addEventListener('compositionend',firstChanged)
  function forProject(id) {
    filters.workspace=id
    filters.agent=filters.status=''
    filterOpen=true
    navigate('sessions')
  }
  return {render,leave,open,update,handle,syncEnvironment,newSheet,forProject}
})()
