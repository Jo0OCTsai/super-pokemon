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
    const on=!!(visible && accepting(current))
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
    clearTimeout(d.recommend)
    if (d.session) void call(d,'Close').catch(()=>{})
  }
  async function open(refresh,error) {
    close()
    const d=current={step:'choose',refresh,error,selected:new Set(),allowed:new Set(),added:new Map(),
      review:[],paste:'',scan:'',depth:'4',order:'default',search:'',source:'',status:{},prompt:'',
      agent:'',project:'',manual:false,match:null,revision:0}
    const view=await rpc('discoveryOpen')
    if (d!==current) return void rpc('discoveryClose',{session:view.session}).catch(()=>{})
    Object.assign(d,view)
  }
  const render=()=>`<div class="discovery-layout" data-step="${current.step}">${pages[current.step](current)}</div>`
  function show(d,step,retain=false) {
    if (current!==d) return
    const scroll=host.scrollTop
    d.step=step
    d.revision++
    clearTimeout(d.recommend)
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
    d.status=status
    if (!d.rows.some(r=>r.sources.includes(d.source))) d.source=''
    d.selected=new Set(d.rows.filter(r=>pages.eligible(r) && d.selected.has(r.id)).map(r=>r.id))
    show(d,'results',retain)
  }
  function track(d,status) {
    if (current!==d) return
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
  async function review(d,id) {
    const ids=id?[id]:[...d.selected]
    const response=await call(d,'Preview',{ids})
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
    try { results=await call(d,'Commit',{confirm:true,items}) }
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
    } else task(d)
  }
  function decision(d) {
    if (current!==d || d.step!=='task' || !$('#discoverMatch')) return
    $('#discoverProject').value=d.project
    $('#discoverMatch').innerHTML=pages.suggestion(d)
    control('preview').disabled=!d.project || !d.prompt.trim() || !!d.editing
  }
  async function recommend(d) {
    const revision=++d.revision
    const prompt=d.prompt
    d.match=null
    if (!d.manual) d.project=d.added.size===1?[...d.added.keys()][0]:''
    decision(d)
    if (!prompt.trim()) return
    try {
      const match=await rpc('projectRecommend',{spaces:[...d.added.keys()],prompt})
      if (d!==current || revision!==d.revision) return
      d.match=match
      if (!d.manual && d.added.size>1) d.project=match.space || ''
      decision(d)
    } catch(error) { if (current===d && d.revision===revision) d.error(error) }
  }
  function task(d,selected) {
    if (selected) {
      d.added.set(selected.id,selected)
      d.project=selected.id
      d.manual=true
    }
    d.editing=''
    show(d,'task')
    void recommend(d)
    $('#discoverPrompt')?.focus({preventScroll:true})
  }
  async function handle(cmd,arg,paths) {
    const d=current
    if (!d) return
    switch(cmd) {
      case 'choose': {
        const paths=await rpc('choose',{multiple:true})
        if (paths?.length) await start(d,'choose',{paths})
        return
      }
      case 'drop': return start(d,'drop',{paths})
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
        Object.assign(d,{rows,sources,status,review:[]})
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
        Object.assign(d,{rows:[],status,source:'',search:'',review:[],scan:'',paste:'',prompt:'',agent:'',project:'',manual:false,match:null})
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
      case 'retry': return start(d,'retry',{id:arg})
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
      case 'auto': d.manual=false;d.editing='';return task(d)
      case 'edit': d.editing=d.project;return show(d,'task',true)
      case 'editCancel': d.editing='';return show(d,'task',true)
      case 'update': {
        const {id,touched}=d.added.get(d.editing)
        const result=await rpc('projectUpdate',{id,touched,summary:val('roleEdit'),keywords:val('wordsEdit')})
        if (current!==d) return
        d.added.set(id,result)
        return task(d)
      }
      case 'preview': {
        const project=d.added.get(d.project)
        if (!project || !d.prompt.trim()) throw new Error('请先指定项目并写下任务。')
        return {project,prompt:d.prompt,agent:val('discoverAgent'),reason:pages.matchText(d)}
      }
    }
  }
  async function back() {
    const d=current
    if (!d) return false
    if (d.step==='progress') await cancel(d)
    else if (d.step==='choose') return false
    else if (d.step==='results') {d.allowed.clear();show(d,'choose')}
    else if (d.editing) {d.editing='';show(d,'task')}
    else show(d,'results')
    return true
  }

  host.addEventListener('change',event=>{
    const el=event.target,d=current
    if (!d) return
    if (el.name==='historySource') {
      if (el.checked) d.allowed.add(el.value)
      else d.allowed.delete(el.value)
      control('history').disabled=!d.allowed.size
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
    if (el.id==='discoverAgent') d.agent=el.value
    if (el.id==='discoverProject') {
      d.manual=!!el.value
      d.project=el.value
      if (d.editing) {d.editing='';show(d,'task',true)}
      if (d.manual) decision(d)
      else void recommend(d)
    }
  })
  function onInput(event) {
    const el=event.target,d=current
    if (!d) return
    if (el.id==='discoverPaste') {d.paste=el.value;control('paste').disabled=!el.value.trim()}
    if (el.id==='discoverRoot') {d.scan=el.value;control('scan').disabled=!el.value.trim()}
    if (el.id==='discoverSearch' && !event.isComposing) {d.search=el.value;filter(d)}
    if (el.id==='discoverPrompt') {
      d.prompt=el.value
      d.revision++
      clearTimeout(d.recommend)
      control('preview').disabled=true
      if (!event.isComposing) d.recommend=setTimeout(()=>recommend(d),160)
    }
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
  return {open,close,handle,back,render,mounted,highlight,active:()=>!!current}
})()
