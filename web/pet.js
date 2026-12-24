(() => {
  const host = document.querySelector('.sprite')
  const badge = document.getElementById('badge')
  const speech = document.getElementById('bubble')
  let state = { skin:'皮卡丘', mood:'idle', nickname:'皮卡丘' }, images, last, temporary, timer, showing, guided
  const practiceTips = {findings:'练习 · 点开文件依据', permission:'练习 · 请核对改动',
    review:'练习 · 差异已就绪',complete:'离线练习完成啦！'}
  const toolTips={installed:'AI 工具已安装',waiting:'请在浏览器登录',confirm:'请选择验证方式',
    verified:'AI 连接已验证',response:'工具已响应，请核对'}
  const quiet = () => state.hidden || state.quiet > Date.now()
  const messages = { success:'结果已返回', error:'有一项工作未完成', message:'收到新消息', attention:'有件事需要你确认',
    goal:'新目标等待确认',proposal:'有新任务待确认', note:'有笔记待审核', plan:'分工已就绪',
    mission_plan:'计划等待确认',mission_execute:'有步骤需要你批准',mission_handoff:'交接范围待确认',
    mission_result:'有成果等待验收',mission_test:'测试发现问题',mission_attention:'超级任务需要处理',
    mission_final:'等待最终验收',mission_done:'超级任务已完成' }
  const progressText=p=>({confirm:(p.count>99?'99+':Number(p.count) || 1)+' 项工作等你确认',testFailed:'验证步骤未通过，请核对',verify:'有修改待验证和复核',
    blocked:'有工作受阻，请查看原因',unverified:'有执行状态待核实'})[p.scene]
  const notice = event => event.progress?progressText(event.progress):event.hasCandidate && state.taskTips?'结果就绪，有知识待审核':event.text || (event.kind==='attention' && state.counts?.requests ?
    state.counts.questions?'会话等待补充信息':'会话等待审批':'') || messages[event.kind] || '工作台有新动态'
  function speak(text, duration = 3800, mood, eventId, tool=false) {
    clearTimeout(timer)
    guided = tool?'tool':false
    showing = eventId
    temporary = mood
    speech.firstChild.textContent = text
    speech.classList.toggle('on', !!text)
    const tip = !!text && !eventId && !!state.touchText
    const progress=eventId && state.latest?.progress?eventId:0
    window.webkit?.messageHandlers.superPokemon.postMessage({action:'bubble',data:{on:!!text,tip,...(tool?{tool:true}:{}),...(progress?{progress}:{})}})
    render()
    if (text) timer = setTimeout(() => speak(''),duration)
  }
  function render() {
    SuperPokemonArt.avatar(host, state.skin, temporary || state.mood, images, state.reduced)
    badge.textContent = !quiet() && state.unread ? Math.min(99,state.unread) : ''
  }
  window.receive = msg => {
    if (msg.type === 'toolTip') {
      if (guided==='tool') speak('')
      const text=toolTips[msg.phase]
      if (text && !showing && !quiet() && state.toolTips)
        speak(text,4800,['verified','installed'].includes(msg.phase)?'success':'waiting',null,true)
    }
    if (msg.type === 'practice') {
      if (guided) speak('')
      const tip=practiceTips[msg.phase]
      if (tip && !showing && !quiet() && state.practiceTips) {
        speak(tip,4800,msg.phase==='complete'?'success':'waiting')
        guided=true
      }
    }
    if (msg.type === 'skin') { images = msg.images; render() }
    if (msg.type === 'state') {
      const old = state
      state = msg.state
      const e = state.latest
      if (quiet() || (guided && !(guided==='tool'?state.toolTips:guided==='task'?state.taskTips:state.practiceTips)) ||
        (showing && (showing !== e?.id || e?.progress && !e.progress.scene))) speak('')
      else if (showing) speech.firstChild.textContent = notice(e)
      else if (old.touchText !== state.touchText || old.hoverText !== state.hoverText) speak('')
      if (e && (!e.progress || e.progress.show) && e.id !== last && !quiet() && (!last || e.id > last) &&
        (e.created > Date.now()-30000 || !old.now && e.kind === 'proposal')) {
        const mood = {mission_done:'success',mission_test:'error',success:'success',error:'error',message:'waiting',attention:'waiting',proposal:'waiting',note:'waiting',plan:'waiting'}[e.kind]
        speak(notice(e), 8500, mood, e.id)
      }
      if (state.taskTips && old.now && !showing && !e?.progress && (!guided || guided==='task') && !quiet()) {
        const phase=!old.hasProject && state.hasProject?'首个项目已准备好':
          !old.counts?.running && state.counts?.running?'任务正在处理':
          (state.counts?.proposed||0)>(old.counts?.proposed||0)?'任务等待确认':''
        if (phase) {
          speak(phase,3600,state.counts?.running?'busy':'waiting')
          guided='task'
        }
      }
      if (e) last = Math.max(e.id, last || 0)
      render()
    }
    if (msg.type === 'touch' && !quiet()) {
      const phrases = ['收到一颗小星星！','我在呢，双击打开工作台。','休息一下吧。','右键可以让我打个盹。','电力满格！','拖着我，换个好位置。']
      speak(state.touchText || phrases[Math.floor(Math.random() * phrases.length)], 2900, state.tipPose || 'happy')
    }
    if (msg.type === 'hover') {
      host.dataset.look = msg.on ? 1 : 0
      if (msg.on && (!speech.classList.contains('on') || guided==='task' && state.hoverText) && !quiet()) {
        const n = state.taskTips===false?0:state.counts?.proposed
        const text=state.counts?.requests?'有会话等待回应':state.counts?.missions?'有超级任务待处理':state.taskTips!==false && state.counts?.unverified?'有任务待核实':n?n+' 个任务等你确认':
          state.taskTips!==false && state.counts?.issues?'执行中有异常提示':state.taskTips!==false && state.counts?.tools?'正在使用工具':'双击打开工作台 · 右键菜单'
        speak(state.hoverText || text,2600,state.tipPose)
      }
    }
  }
  render()
})()
