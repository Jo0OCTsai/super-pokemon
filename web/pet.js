(() => {
  const host = document.querySelector('.sprite')
  const badge = document.getElementById('badge')
  const speech = document.getElementById('bubble')
  let state = { skin:'皮卡丘', mood:'idle', nickname:'皮卡丘' }, images, last, temporary, timer, showing
  const quiet = () => state.quiet > Date.now()
  function speak(text, duration = 3800, mood, eventId) {
    clearTimeout(timer)
    showing = eventId
    temporary = mood
    speech.firstChild.textContent = text
    speech.classList.toggle('on', !!text)
    window.webkit?.messageHandlers.superPokemon.postMessage({action:'bubble',data:{on:!!text}})
    render()
    if (text) timer = setTimeout(() => speak(''),duration)
  }
  function render() {
    SuperPokemonArt.avatar(host, state.skin, temporary || state.mood, images, state.reduced)
    badge.textContent = !quiet() && state.unread ? Math.min(99,state.unread) : ''
  }
  window.receive = msg => {
    if (msg.type === 'skin') { images = msg.images; render() }
    if (msg.type === 'state') {
      const old = state
      state = msg.state
      const e = state.latest
      if (quiet() || (showing && showing !== e?.id)) speak('')
      if (e && e.id !== last && !quiet() && (!last || e.id > last) &&
        (e.created > Date.now()-30000 || !old.now && e.kind === 'proposal')) {
        const mood = {success:'success',error:'error',message:'waiting',attention:'waiting',proposal:'waiting',note:'waiting'}[e.kind]
        const message = { success:'任务已完成', error:'有一项工作未完成', message:'收到新消息', attention:'有件事需要你确认', proposal:'有新任务待确认', note:'有笔记待审核' }
        speak(message[e.kind] || '工作台有新动态', 8500, mood, e.id)
      }
      if (e) last = Math.max(e.id, last || 0)
      render()
    }
    if (msg.type === 'touch' && !quiet()) {
      const phrases = ['收到一颗小星星！','我在呢，双击打开工作台。','休息一下吧。','右键可以让我打个盹。','电力满格！','拖着我，换个好位置。']
      speak(phrases[Math.floor(Math.random() * phrases.length)], 2900, 'happy')
    }
    if (msg.type === 'hover') {
      host.dataset.look = msg.on ? 1 : 0
      if (msg.on && !speech.classList.contains('on') && !quiet()) {
        const n = state.counts?.proposed
        speak(n ? n + ' 个任务等你确认' : '双击打开工作台 · 右键菜单',2600)
      }
    }
  }
  render()
})()
