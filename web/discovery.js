'use strict'

window.Discovery=(()=>{
  const host=document.getElementById('guide')
  const pages=DiscoveryPages
  let current,dropEnabled=false
  const call=(d,name,data={})=>rpc('discovery'+name,{...data,session:d.session})
  const control=name=>host.querySelector('[data-action="discover/'+name+'"]')
  const accepting=d=>d && ['choose','results'].includes(d.step)
  const highlight=on=>host.classList.toggle('accepting',!!on && dropEnabled)
  function mounted(visible) {
    const on=!!(visible && accepting(current) && (current.step==='results' || current.kind==='local'))
    if (on!==dropEnabled) {
      dropEnabled=on
      highlight(false)
      void rpc('projectDropTarget',{on}).catch(()=>{})
    }
  }
  function close() {
    const d=current
    current=null
    mounted(false)
    if (!d) return
    clearTimeout(d.timer)
    if (d.session) void call(d,'Close').catch(()=>{})
  }
  const locationState=()=>({kind:'local',ssh:'',container:'',hosts:null,containers:null,connectionNote:'',
    remoteRoot:'',remotePaste:'',hintSource:'',external:[],hints:[]})
  async function open(refresh,error) {
    close()
    const d=current={...locationState(),step:'choose',refresh,error,selected:new Set(),allowed:new Set(),added:new Map(),
      review:[],paste:'',scan:'',depth:'4',order:'default',search:'',source:'',status:{}}
    const view=await rpc('discoveryOpen')
    if (d!==current) return void rpc('discoveryClose',{session:view.session}).catch(()=>{})
    Object.assign(d,view)
  }
  const render=()=>`<div class="discovery-layout" data-step="${current.step}">${pages[current.step](current)}</div>`
  function show(d,step,retain=false) {
    if (current!==d) return
    const scroll=host.scrollTop
    d.step=step
    d.refresh()
    if (retain) host.scrollTop=scroll
  }
  function filter(d) {
    $('#discoverRows').innerHTML=pages.candidates(d)
    count(d)
  }
  function count(d) {
    $('#discoverCount').textContent='已选 '+d.selected.size+' 项'
    control('review').disabled=control('none').disabled=!d.selected.size
  }
  function showResults(d,status,retain=false) {
    if (current!==d) return
    clearTimeout(d.timer)
    d.rows=status.rows
    d.hints=status.hints
    if (d.hintSource && !d.hints.some(h=>h.source===d.hintSource)) d.remotePaste=d.hintSource=''
    d.external=status.external
    d.status=status
    if (!d.rows.some(r=>r.sources.includes(d.source))) d.source=''
    d.selected=new Set(d.rows.filter(r=>pages.eligible(r) && d.selected.has(r.id)).map(r=>r.id))
    show(d,'results',retain)
  }
  function track(d,status) {
    if (current!==d) return
    if (!status.active && status.type==='containers') {
      d.containers=status.containers || []
      d.connectionNote=status.canceled?'已取消列出容器。':pages.issues[status.issue] ||
        (d.containers.length?'请选择容器，查找时将按完整 ID 核对。':'未发现可用的运行中容器，可检查 Docker 或手动输入。')
      if (status.truncated || status.skipped) d.connectionNote+=' 部分容器已跳过。'
      return show(d,'choose')
    }
    if (!status.active) return showResults(d,status)
    d.status=status
    if (d.step!=='progress') show(d,'progress')
    else $('#discoverProgress').textContent=pages.progressText(d)
    const {operation}=status
    clearTimeout(d.timer)
    d.timer=setTimeout(async()=>{
      try {
        const update=await call(d,'Status',{operation})
        if (current===d && d.status===status) track(d,update)
      } catch (error) {
        if (current!==d || d.status!==status) return
        show(d,'choose')
        d.error(error)
      }
    },130)
  }
  async function start(d,type,input) {
    const recover=d.step==='review' && type==='retry'
    if (d!==current || !accepting(d) && !recover) return
    const status=await call(d,'Start',{type,...input})
    if (current!==d) return
    if (recover) {
      d.selected.delete(input.id)
      d.review=d.review.filter(p=>p.id!==input.id)
    }
    if (recover || type!=='retry') d.source=d.search=''
    d.allowed.clear()
    if (type==='paste') d.paste=''
    track(d,status)
  }
  async function cancel(d) {
    clearTimeout(d.timer)
    const operation=d.status.operation
    d.status={...d.status,canceled:true}
    control('cancel').disabled=true
    control('cancel').textContent='正在取消…'
    track(d,await call(d,'Cancel',{operation}))
  }
  function updateRow(d,p) {
    const row=d.rows.find(r=>r.id===p.id)
    row.existing=p.project.id
    row.label=p.project.label
    row.recommended=null
    d.added.set(p.project.id,p.project)
    d.selected.delete(p.id)
  }
  async function verify(d,action,input) {
    const layout=host.querySelector('.discovery-layout')
    layout.inert=true
    layout.setAttribute('aria-busy','true')
    try { return await call(d,action,input) }
    finally {
      layout.removeAttribute('aria-busy')
      layout.inert=false
    }
  }
  async function review(d,id) {
    const ids=id?[id]:[...d.selected]
    const btn=control(id?'recheck/'+id:'review')
    const label=btn.innerHTML
    let response
    btn.disabled=true
    btn.textContent='正在核对目录…'
    try { response=await verify(d,'Preview',{ids}) }
    finally {btn.disabled=false;btn.innerHTML=label}
    if (d!==current) return
    const updated=response.map(p=>{
      const previous=d.review.find(item=>item.id===p.id)
      if (p.existing) {
        p.project=p.existing
        updateRow(d,p)
      } else if (previous?.edits) {
        // Keep only deliberate edits. Changed automatic suggestions need
        // another visible review, never a silent retry of the failed write.
        Object.assign(p,previous.edits,{edits:previous.edits,edited:true})
      }
      return p
    })
    if (id) d.review=d.review.map(item=>item.id===id?updated[0]:item)
    else d.review=updated
    show(d,'review',!!id)
  }
  async function commit(d) {
    const items=d.review.filter(p=>!p.error && !p.project).map(({id,token,label,summary,keywords})=>({id,token,label,summary,keywords}))
    const btn=control('commit')
    btn.disabled=true
    btn.textContent='正在添加…'
    let results
    try { results=await verify(d,'Commit',{confirm:true,items}) }
    finally {
      btn.disabled=false
      btn.textContent='确认添加 '+items.length+' 个项目'
    }
    if (d!==current) return
    for (const r of results) {
      const p=d.review.find(p=>p.id===r.id)
      Object.assign(p,r)
      if (p.project) updateRow(d,p)
    }
    if (d.review.some(p=>p.error)) {
      show(d,'review')
      const error=host.querySelector('.error-text')
      if (error && error.getBoundingClientRect().bottom>host.getBoundingClientRect().bottom)
        error.scrollIntoView({block:'center'})
    } else return task(d)
  }
  function task(d,selected) {
    if (selected) d.added.set(selected.id,selected)
    const projects=[...d.added.values()]
    if (!projects.length) throw new Error('请先确认要使用的项目。')
    return {projects,target:selected?.id || (projects.length===1?projects[0].id:'')}
  }
  function position(d,kind) {
    if (!['local','ssh','docker','ssh-docker'].includes(kind)) return
    d.kind=kind
    d.container=d.connectionNote=d.remoteRoot=d.remotePaste=d.hintSource=''
    d.containers=null
    d.allowed.clear()
  }
  function target(d) {
    const ssh=pages.needsHost(d.kind)?d.ssh.trim():''
    const container=pages.needsContainer(d.kind)?d.container.trim():''
    const containerId=d.containers?.find(t=>t.container===container)?.containerId || ''
    return {kind:d.kind,ssh,container,containerId}
  }
  function remoteControls(d) {
    const ready=pages.ready(d)
    control('remoteScan').disabled=!ready || !d.remoteRoot.trim()
    control('remotePaths').disabled=!ready || !d.remotePaste.trim()
    control('remoteHistory').disabled=!ready || !d.allowed.size
    if (control('containers')) control('containers').disabled=pages.needsHost(d.kind) && !d.ssh.trim()
  }
  function remoteInput(d,el) {
    if (el.id==='discoverRemoteRoot') d.remoteRoot=el.value
    if (el.id==='discoverRemotePaste') d.remotePaste=el.value
    const hostChanged=el.id==='discoverHost' && d.ssh!==el.value
    if (hostChanged || el.id==='discoverContainer' && d.container!==el.value) {
      d.allowed.clear()
      for (const box of host.querySelectorAll('[name="remoteHistorySource"]')) box.checked=false
      if (hostChanged) {
        d.ssh=el.value
        if ($('#discoverHosts')) $('#discoverHosts').value=d.ssh
        d.containers=null
        if ($('#discoverContainer')) {
          d.container=$('#discoverContainer').value=''
          $('#discoverContainers').hidden=true
        }
      } else {
        d.container=el.value
        $('#discoverContainers').value=d.container
      }
      d.connectionNote=''
      host.querySelector('.discover-connection-note').textContent='请核对目标。更换主机或容器后需重新选择工具记录。'
    }
    remoteControls(d)
  }
  async function handle(cmd,arg,paths) {
    const d=current
    if (!d) return
    switch(cmd) {
      case 'position':
        if (arg===d.kind) return
        position(d,arg)
        return show(d,'choose')
      case 'location': {
        const h=d.hints[Number(arg)]
        if (!h) return
        position(d,h.ssh?'ssh':'docker')
        d.remotePaste=h.paths.join('\n')
        d.hintSource=h.source
        const port=h.port && h.port!==22
        d.ssh=port?'':h.ssh || ''
        d.container=h.container || ''
        d.connectionNote=port?'ZCode 记录了 '+h.ssh+' 的端口 '+h.port+'，请填写指向该端口的 SSH 别名。':
          '已填入 ZCode 的目录线索。请核对执行位置和路径，点击「连接并检查目录」后才会访问。'
        return show(d,'choose')
      }
      case 'hosts': {
        const {hosts,skipped,truncated}=await call(d,'Hosts',{confirm:true})
        if (d!==current) return
        d.hosts=hosts
        d.connectionNote=hosts.length?'已列出 '+hosts.length+' 个主机，尚未连接。':'未找到具体的 SSH 别名，可直接输入 user@host。'
        if (skipped || truncated) d.connectionNote+=' 部分配置已跳过。'
        return show(d,'choose',true)
      }
      case 'containers':
        return start(d,'containers',{ssh:target(d).ssh,confirm:true})
      case 'remoteScan':
        return start(d,'remoteScan',{target:target(d),path:d.remoteRoot,depth:Number(d.depth),confirm:true})
      case 'remotePaths':
        return start(d,'remotePaths',{target:target(d),text:d.remotePaste,confirm:true})
      case 'remoteHistory':
        return start(d,'remoteHistory',{target:target(d),sources:[...d.allowed],confirm:true})
      case 'choose': {
        const paths=await rpc('choose',{multiple:true})
        if (paths?.length) await start(d,'choose',{paths})
        return
      }
      case 'drop': if (dropEnabled) return start(d,'drop',{paths});return
      case 'paste': return start(d,'paste',{text:val('discoverPaste')})
      case 'hint': return start(d,'hint',{path:state.directoryHint?.path})
      case 'root': {
        const path=await rpc('choose')
        if (!path || current!==d) return
        d.scan=$('#discoverRoot').value=path
        control('scan').disabled=false
        return
      }
      case 'scan': return start(d,'scan',{path:val('discoverRoot').trim(),depth:Number(val('discoverDepth'))})
      case 'history': {
        const sources=d.sources.filter(t=>d.allowed.has(t.instance)).map(({instance,stamp})=>({instance,stamp}))
        return start(d,'history',{sources,confirm:true})
      }
      case 'again':
      case 'refresh': {
        const {rows,sources,...status}=await call(d,'Refresh')
        if (current!==d) return
        Object.assign(d,{rows,sources,status,hints:status.hints,external:status.external,review:[]})
        if (d.hintSource && !d.hints.some(h=>h.source===d.hintSource)) d.remotePaste=d.hintSource=''
        d.allowed.clear()
        d.selected=new Set(rows.filter(r=>pages.eligible(r) && d.selected.has(r.id)).map(r=>r.id))
        if (!rows.some(r=>r.sources.includes(d.source))) d.source=''
        return show(d,'choose')
      }
      case 'more': d.allowed.clear();return show(d,'choose')
      case 'cancel': return cancel(d)
      case 'clear': {
        const status=await call(d,'Clear')
        if (current!==d) return
        Object.assign(d,locationState(),{rows:[],status,source:'',search:'',review:[],scan:'',paste:''})
        d.allowed.clear()
        d.selected.clear()
        d.added.clear()
        return show(d,'choose')
      }
      case 'results': return show(d,'results')
      case 'remove': {
        const source=d.source
        const status=await call(d,'Remove',{source})
        d.allowed.delete(source)
        d.source=''
        d.review=[]
        return showResults(d,status)
      }
      case 'retry': return start(d,'retry',{id:arg,confirm:true})
      case 'ignore': {
        const status=await call(d,'Ignore',{id:arg})
        d.review=d.review.filter(p=>p.id!==arg)
        return showResults(d,status,true)
      }
      case 'all':
        for (const row of pages.filter(d).filter(pages.eligible)) {
          if (d.selected.size>=100) {toast('单次最多添加 100 项，请分批确认。');break}
          d.selected.add(row.id)
        }
        return filter(d)
      case 'none': d.selected.clear();return filter(d)
      case 'review': return review(d)
      case 'recheck': return review(d,arg)
      case 'commit': return commit(d)
      case 'use': {
        const id=d.rows.find(r=>r.id===arg)?.existing
        const project=d.added.get(id) || space(id)
        if (!project) throw new Error('项目已变化，请重新发现。')
        return task(d,project)
      }
      case 'task': return task(d)
    }
  }
  async function back() {
    const d=current
    if (!d) return false
    if (d.step==='progress') await cancel(d)
    else if (d.step==='choose') return false
    else if (d.step==='results') {d.allowed.clear();show(d,'choose')}
    else show(d,'results')
    return true
  }

  host.addEventListener('change',event=>{
    const el=event.target,d=current
    if (!d) return
    if (['discoverHosts','discoverContainers'].includes(el.id)) {
      const input=$(el.id==='discoverHosts'?'#discoverHost':'#discoverContainer')
      input.value=el.value
      remoteInput(d,input)
    }
    if (el.name==='remoteHistorySource' || el.name==='historySource') {
      if (el.checked) d.allowed.add(el.value)
      else d.allowed.delete(el.value)
      if (el.name==='remoteHistorySource') remoteControls(d)
      else control('history').disabled=!d.allowed.size
    }
    if (el.name==='candidate') {
      if (el.checked && d.selected.size>=100) {el.checked=false;toast('单次最多添加 100 项，请分批确认。');return}
      if (el.checked) d.selected.add(el.value)
      else d.selected.delete(el.value)
      el.closest('.discover-row').classList.toggle('picked',el.checked)
      count(d)
    }
    if (el.id==='discoverSource') {d.source=el.value;show(d,'results')}
    if (el.id==='discoverOrder') {d.order=el.value;filter(d)}
    if (el.id==='discoverDepth') d.depth=el.value
  })
  function onInput(event) {
    const el=event.target,d=current
    if (!d) return
    if (['discoverHost','discoverContainer','discoverRemoteRoot','discoverRemotePaste'].includes(el.id)) remoteInput(d,el)
    if (el.id==='discoverPaste') {d.paste=el.value;control('paste').disabled=!el.value.trim()}
    if (el.id==='discoverRoot') {d.scan=el.value;control('scan').disabled=!el.value.trim()}
    if (el.id==='discoverSearch' && !event.isComposing) {d.search=el.value;filter(d)}
    const card=el.closest('[data-candidate]')
    if (card) {
      const item=d.review.find(p=>p.id===card.dataset.candidate)
      const k=el.id.startsWith('name')?'label':el.id.startsWith('words')?'keywords':'summary'
      item.edits??={}
      item[k]=item.edits[k]=el.value
      if (!item.edited) {
        item.edited=true
        card.querySelector('[data-profile-status]').innerHTML=chip('已调整','sky')
      }
    }
  }
  host.addEventListener('input',onInput)
  host.addEventListener('compositionend',onInput)
  function abortCheck() {
    if (current?.session) void call(current,'AbortCheck').catch(()=>{})
  }
  return {open,close,handle,back,render,mounted,highlight,abortCheck,active:()=>!!current}
})()
