'use strict'

window.Guide = (() => {
  const host = document.getElementById('guide')
  let screen, tools, agent, scan, practice, practicePrompt, serial=0, busy=false
  let catalog,focus,confirmation,poll,returnDraft,service='unsure'
  let discoveryFrom,pendingNav
  const detected = () => tools.filter(AITools.canChoose)
  const focused=()=>tools.find(t=>t.instance===focus)
  function applyCatalog(data) {
    catalog=data
    tools=data.tools
    state.onboarding.tools=tools
  }
  async function refreshOperation() {
    const view=screen,token=serial
    try {
      const data=await rpc('toolStatus')
      if (token!==serial || screen!==view || busy) return
      if (catalog.operation?.id!==data.operation?.id || catalog.operation?.phase!==data.operation?.phase) {
        applyCatalog(data)
        return show(view==='manage' && !focused()?'tools':view)
      }
      // A long transfer must not reset scrolling or take keyboard focus
      // away from the cancel button on every percentage point.
      if (catalog.operation?.percent!==data.operation?.percent) {
        catalog.operation=data.operation
        const progress=host.querySelector('#toolProgress')
        if (progress) {
          progress.value=data.operation.percent
          host.querySelector('#toolPercent').textContent=data.operation.percent+'%'
        }
      }
    } catch (error) { if (token===serial) reportError(error) }
    finally { if (token===serial && view===screen && catalog?.operation) schedule() }
  }
  function schedule() {
    clearTimeout(poll)
    if (['tools','manage'].includes(screen) && catalog?.operation) poll=setTimeout(refreshOperation,450)
  }
  async function startTask(projects=[],target,fromDiscovery=false) {
    const resume=returnDraft
    const job=resume?.job || {}
    const tool=agent ?? (resume?.automatic?null:resume?.tool)
    const batch=fromDiscovery?projects.map(s=>s.id):resume?.batch
    await leave('completed')
    for (const item of projects) if (!space(item.id)) state.spaces.push(item)
    const selected=target ?? (fromDiscovery && !batch.includes(resume?.selected)?'':resume?.selected || '')
    jobDraft(job,target,{...resume,selected,batch,automatic:tool?false:resume?.automatic,
      write:resume && selected!==resume.selected?false:resume?.write,
      fixed:target!==undefined || !selected?!!target:resume?.fixed,fromGuide:true},tool)
  }
  async function resumeDraft(id) {
    if (returnDraft) return startTask()
    const saved=await rpc('job',{id})
    if (saved.status!=='proposed' || saved.environment || saved.space && space(saved.space)?.kind!=='local')
      throw new Error('草稿状态已变化，请回到工作台检查。')
    const chosen=agent
    await leave('completed')
    jobDraft(saved,'',null,chosen)
  }
  function useTool(t) {
    agent=AITools.choice(t)
    if (returnDraft) return startTask()
    show('project')
  }
  function welcome() {
    const available=detected()
    const beginner=!available.length && !state.directoryHint
    const summary=beginner?'用示例文件提问、查看依据和确认修改。无需登录或联网。':
      state.directoryHint?'已收到你的文件夹，先查看项目，或直接描述想做的事。':'本机找到 '+available.length+' 个 AI 工具。描述要做的事，再核对项目和工具。'
    const items = {
      learn:['leaf','了解如何使用','看看怎样提问、核对依据和批准修改。'],
      project:['local','打开我的项目','选择一个文件夹，预览任务或保存草稿。'],
      tools:['layers','接入 AI 工具',available.length?'检查已有工具的版本与账号。':'查看可用工具和安装方式。'],
      ...(beginner?{write:['edit','先描述任务','保留你的想法，稍后添加项目和工具。']}:
        {practice:['play','先离线体验','用示例文件模拟整理下周计划。']}),
    }
    const recommended=beginner?'write':state.onboarding.recommended
    const entries=[recommended,...Object.keys(items).filter(k=>k!==recommended)].map(key=>{
      const [ic,title,copy]=items[key]
      return action('guide/'+key,`<span class="guide-icon">${icon(ic,22)}</span>
        <span class="grow"><span class="tags"><strong>${title}</strong>${!beginner && key===recommended?chip('推荐','good'):''}</span>
          <span class="guide-copy">${copy}</span></span>${icon('next',18)}`,'guide-choice '+key+(!beginner && key===recommended?' recommended':''))
    }).join('')
    return `<section class="hero guide-hero"><canvas aria-hidden="true" class="view"></canvas>
      <div class="hero-copy"><h1>${beginner?'从一次离线练习开始':'你想先做什么？'}</h1><p>${summary}</p>${beginner?action('guide/practice','开始免费练习','btn','play'):action('guide/write','先描述任务','btn','edit')}</div>
      ${action('pet',sprite('happy'),'hero-pet','','aria-label="和桌宠互动"')}</section>
      ${action('guide/discover',`<span class="guide-icon">${icon('search',21)}</span><strong>找回我使用过的项目</strong>
        <span class="grow">从 AI 工具或多个文件夹中选择，批量添加。</span>${icon('next',18)}`,'guide-discover')}
      <div class="guide-grid">${entries}</div>
      <p class="guide-note">${icon('shield',15)}只在你选择后打开项目。随时可以从工作台重新进入引导。</p>`
  }
  function projectPage() {
    const drafts=agent && !returnDraft?state.jobs.filter(j=>j.status==='proposed' && !j.environment && (!j.space || space(j.space)?.kind==='local') && j.origin==='manual').slice(0,3):[]
    const dir=state.directoryHint
    return `<div class="guide-title"><h1>打开我的项目</h1><p>代码仓库或普通文件夹都可以。文件留在原处，不用先整理资料。</p></div>
      ${agent && !returnDraft?action('guide/write','先描述任务，再推荐项目','ghost','edit'):''}
      ${drafts.length?`<section class="rows guide-recent">${drafts.map(j=>`<button class="row" data-action="guide/resume/${j.id}">
        ${icon('inbox')}<span class="grow ell">继续草稿 #${j.id} · ${esc(labelOf(j.space))}　${esc(j.prompt)}</span>${icon('next')}</button>`).join('')}</section>`:''}
      <section class="panel guide-picker">${round('local','good')}<h2>选择一个熟悉的文件夹</h2>
        <p>先在本机查看常见说明文件的开头和项目标记。确认后才添加。</p>
        ${action('guide/choose','选择文件夹','btn','local')}
        ${action('guide/discover','找回已有项目或批量添加','link','search')}
        <details><summary>或输入文件夹位置</summary><div class="flex">
          <input id="guidePath" aria-label="文件夹位置" placeholder="粘贴完整路径">${action('guide/inspect','查看','ghost','eye')}</div></details></section>
      ${dir?`<section class="panel between"><div class="grow"><h3>刚才打开的目录</h3>
        <p class="path">${esc(dir.path)}</p></div>${action('guide/hint','预览这个文件夹','ghost','eye')}</section>`:''}
      ${state.spaces.some(s=>s.kind==='local')?`<section class="rows guide-recent">
        ${state.spaces.filter(s=>s.kind==='local').slice(0,3).map(s=>`<button class="row" data-action="guide/existing/${s.id}">
          ${icon('local')}<span class="grow"><strong>${esc(s.label)}</strong><span class="path sub">${esc(s.root)}</span></span>已添加${icon('next')}</button>`).join('')}</section>`:''}`
  }
  function inspectPage() {
    return `<div class="guide-title"><h1>这是你要打开的项目吗？</h1><p class="path">${esc(scan.root)}</p></div>
      <section class="panel col">
        ${field('项目名称','guideName',scan.label,'给项目起个名字','maxlength="64"')}
        ${field('项目简介（选填）','guideSummary',scan.summary,'例如，帮助徒步者在山里查看路线','maxlength="800"')}
        ${field('关键词（选填）','guideWords',scan.keywords,'可补充业务词或常用缩写','maxlength="360"')}
        <div class="sep"></div><h3>本机识别依据</h3>
        <div class="tags">${[...scan.refs.map(ref=>chip(ref,'sky')),...scan.markers.map(marker=>chip(marker))].join('')||hint('没有找到常见说明文件或项目标记。空文件夹也可以继续。')}</div>
        ${hint('说明文件只读取开头。初始权限为分析模式，不附带个人资料。')}
      </section>
      <div class="guide-footer">${action('guide/project','换个文件夹','ghost','back')}${action('guide/add','添加并准备任务','btn','arrow')}</div>`
  }
  function show(next) {
    screen=next
    const top=screen==='welcome', sample=screen==='practice'
    const nav=top?`<div class="guide-brand"><img src="pikatail-256.png" alt="">超级精灵 <small>Super Pokémon</small></div>`:
      sample?group('<strong>离线练习</strong>',chip('模拟执行','warm')):
        action('guide/back',returnDraft && ['tools','project'].includes(screen)?'返回任务':'返回','link','back')
    const end=sample?`<label class="group"><input type="checkbox" id="practiceTips" ${state.practiceTips?'checked':''}>桌宠提醒</label>
      ${action('guide/welcome','退出练习','ghost','close')}`:
      returnDraft && ['tools','project'].includes(screen)?'':action('guide/exit',returnDraft?'返回任务':top?'跳过，进入工作台':'进入工作台','link','arrow')
    const renderers={welcome,discover:Discovery.render,learn:Practice.introduction,tools:()=>AITools.hub(catalog,service,returnDraft),
      manage:()=>AITools.detail(catalog,focused(),service),
      confirm:()=>AITools.confirm(catalog,focused(),confirmation.action,confirmation.version),project:projectPage,inspect:inspectPage,
      practice:()=>Practice.render(practice,practicePrompt)}
    host.innerHTML=`<div class="guide-shell ${top?'wide':''}" data-screen="${screen}">
      <div class="guide-bar between">${nav}<div class="group">${end}</div></div>
      <div class="guide-content">${renderers[screen]()}</div>
      <p id="guideError" role="alert" hidden></p></div>`
    host.hidden=false
    document.body.classList.add('guiding')
    host.scrollTop=0
    Discovery.mounted(screen==='discover')
    schedule()
    drawArt(host)
    const heading=host.querySelector('h1')
    heading.tabIndex=-1
    heading.focus({preventScroll:true})
  }
  function reset() {
    Discovery.close()
    discoveryFrom=null
    pendingNav=null
    serial++
    busy=false
    screen=tools=agent=scan=practice=practicePrompt=null
    clearTimeout(poll)
    returnDraft=catalog=focus=confirmation=null
    service='unsure'
    host.hidden=true
    host.replaceChildren()
    document.body.classList.remove('guiding')
  }
  async function leave(status) {
    await rpc('onboarding',{status})
    reset()
    navigate('home')
  }
  function selectProject(item) {
    if (!item || item.kind!=='local') throw new Error('项目已变化，请重新选择文件夹。')
    return startTask([item],item.id)
  }
  function open() {
    tools=state.onboarding.tools
    show('welcome')
  }
  function reportError(error) {
    const line=$('#guideError')
    if (!line) return report(error)
    line.textContent=error.message
    line.hidden=false
    line.scrollIntoView({block:'nearest'})
  }
  async function handle(command,paths) {
    const [kind,cmd,arg,index]=command.split('/')
    if (state.demo) return
    if (busy) {
      // Keep a navigation click across async replies. A long remote review
      // can be interrupted without authorizing the next screen or a write.
      if (kind==='guide' && (cmd==='exit' || cmd==='back')) {
        pendingNav=command
        if (screen==='discover') Discovery.abortCheck()
      }
      return
    }
    const before=screen
    if (kind==='discover' && screen!=='discover') return
    if (!screen) open()
    const current=serial
    busy=true
    $('#guideError').hidden=true
    try {
      if (kind==='discover') {
        const task=await Discovery.handle(cmd,arg,paths)
        if (current!==serial || pendingNav || !task?.projects) return
        return await startTask(task.projects,task.target,true)
      }
      if (kind==='practice') {
        if (!practice) return
        if (cmd==='source') practicePrompt=val('practiceText')
        const result=await rpc('practice',{action:cmd,revision:practice.revision,
          ...(cmd==='source'?{file:Number(arg),item:Number(index)}:{}),
          ...(['ask','plan'].includes(cmd)?{prompt:val('practiceText')}:{})})
        if (current!==serial) return
        practice=result
        return show('practice')
      }
      if (practice) {
        await rpc('practice',{action:'exit'})
        if (current!==serial) return
        practice=practicePrompt=null
      }
      switch(cmd) {
        case 'discover': {
          discoveryFrom=before
          await Discovery.open(()=>show('discover'),reportError)
          if (current===serial) show('discover')
          return
        }
        case 'back':
          if (screen==='discover') {
            if (await Discovery.back()) return
            if (current!==serial) return
            Discovery.close()
            if (!returnDraft) agent=null
            if (!discoveryFrom) {reset();render();return}
            return show(discoveryFrom)
          }
          if (['tools','project','welcome'].includes(screen) && returnDraft) return await startTask()
          return show(({manage:'tools',confirm:'manage',inspect:'project',tools:'welcome'})[screen] || 'welcome')
        case 'exit': return returnDraft?await startTask():await leave(screen==='welcome'?'skipped':'completed')
        case 'welcome': case 'learn': return show(cmd)
        case 'write': return await startTask()
        case 'practice': {
          const result=await rpc('practice',{action:'start'})
          if (current!==serial) return
          practice=result
          return show('practice')
        }
        case 'refresh': case 'tools': {
          if(cmd==='refresh') await rpc('localTools')
          const data=await rpc('toolStatus')
          if (current!==serial) return
          applyCatalog(data)
          show('tools')
          if (cmd==='refresh') toast('已重新检测，找到 '+tools.filter(t=>t.detected).length+' 个程序')
          return
        }
        case 'manage':
          focus=arg
          if (!focused()) throw new Error('请重新检测工具。')
          return show('manage')
        case 'site': return await rpc('officialPage',{page:arg})
        case 'retryInstall':
          confirmation={action:catalog.result.action,version:catalog.result.version}
          return show('confirm')
        case 'confirm':
          confirmation={action:arg,version:arg==='repair'?catalog.installed:val('toolVersion') || catalog.releases[0].version}
          return show('confirm')
        case 'model': case 'check': case 'start': case 'cancelTool': {
          const input=cmd==='start'?confirmation:{action:'check',model:cmd==='model'?val('toolModel').trim():focused().modelOverride}
          const next=cmd==='cancelTool'?await rpc('toolCancel',{id:catalog.operation.id}):
            await rpc('toolStart',{...input,stamp:catalog.stamp,instance:focus,confirm:cmd==='start'})
          if (current!==serial) return
          if (next) applyCatalog(next)
          return show('manage')
        }
        case 'select':
          if (detected().includes(tools[arg])) return await useTool(tools[arg])
          return
        case 'useTool': if (detected().includes(focused())) return await useTool(focused());return
        case 'resume': return await resumeDraft(Number(arg))
        case 'project':
          if (screen==='tools' && returnDraft) return await startTask()
          return show('project')
        case 'choose': case 'inspect': case 'hint': {
          const path=cmd==='choose'?await rpc('choose'):cmd==='hint'?state.directoryHint?.path:val('guidePath').trim()
          if (current!==serial || !path && cmd==='choose') return
          if (!path) throw new Error('请选择文件夹或输入完整路径。')
          const info=await rpc('inspectProject',{path,profile:true})
          if (current!==serial) return
          if (info.existing) return await selectProject(info.existing)
          scan=info
          return show('inspect')
        }
        case 'add': {
          const item=await rpc('addProject',{path:scan.root,stamp:scan.stamp,label:val('guideName'),summary:val('guideSummary'),keywords:val('guideWords'),profile:true})
          if (current===serial) await selectProject(item)
          return
        }
        case 'existing': return await selectProject(space(arg))
      }
    } catch (error) {
      if (current===serial && !pendingNav) reportError(error)
    } finally {
      if (current===serial) {
        busy=false
        const nav=pendingNav
        pendingNav=null
        if (nav && screen && command!==nav && command!=='guide/exit') await handle(nav)
      }
    }
  }
  function boardClosed() {
    if (!screen) return
    serial++
    pendingNav=null
    busy=false
    if (Discovery.active()) {
      Discovery.close()
      if (!returnDraft) agent=null
      if (!discoveryFrom) {reset();render();return}
      show('welcome')
    } else if (practice) {
      practice=practicePrompt=null
      show('welcome')
    } else if (['tools','manage','confirm'].includes(screen)) {
      // A start reply can race window closure. Reattach to the daemon's
      // operation instead of leaving a stale confirmation on screen.
      if (screen==='confirm') show('manage')
      void refreshOperation()
    }
  }
  host.addEventListener('change',event=>{
    if(event.target.id==='toolService') { service=val('toolService');show('tools') }
    if(event.target.id==='toolTips') rpc('toolTips',{on:event.target.checked}).catch(reportError)
    if(event.target.id==='practiceTips') rpc('practiceTips',{on:event.target.checked}).catch(reportError)
  })
  function connect(job,value,project=false) {
    returnDraft=job
    agent=job?.automatic?null:value
    return handle(project?'guide/project':'guide/tools')
  }
  return {open,handle,connect,boardClosed,active:()=>!!screen,drop:paths=>handle('discover/drop',paths),
    escape:()=>handle(screen==='welcome'?'guide/exit':practice?'guide/welcome':'guide/back')}
})()
