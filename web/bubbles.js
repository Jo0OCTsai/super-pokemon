'use strict'

function bubbleRow() {
  const { enabled, tone, packs } = state.smartBubbles
  const source = packs[tone] ? (state.demo ? '演示生成' : agentLabel(packs[tone].agent)+' 生成') : '内置文案'
  const description = enabled ? Object.fromEntries(state.bubbleTones)[tone]+' · '+source+' · 收到通知时在本机生成，不调用模型。' :
    '按任务、会话和队列状态提醒你。内置文案无需模型，可先预览语气。'
  return toggle('toggleBubbles','智能气泡生成',description,enabled,action('bubbleEdit','预览与设置','small-btn','eye'))
}

function bubbleSheet() {
  const { enabled, tone, agent, packs } = state.smartBubbles
  const agents = Object.entries(state.agents).filter(([,item])=>!item.custom)
    .map(([id,item])=>[id,agentLabel(id)+(item.path || state.demo ? '' : ' · 未检测到')])
  const tones = state.bubbleTones.map(([id,label])=>
    action('bubbleTone/'+id,esc(label),'tab','','aria-pressed="'+(tone===id)+'"')).join('')
  const help = state.demo ? '演示模式使用模拟短句，不连接模型。保存后，临时库中的桌宠就会用上新气泡。' :
    '仅点击生成时调用本机 Agent，可能产生费用。只提供固定场景和语气。'
  sheet('bubbles','智能气泡生成',
    `<div class="between"><h3>气泡语气</h3><div id="bubbleTones" class="tabbar" role="group" aria-label="气泡语气">${tones}</div></div>
    <div class="bubble-preview">
      <div id="bubbleExample" role="status"></div>
      <div class="col"><label>预览场景<select id="bubbleScene"></select></label>
        <div class="between" id="bubbleSource"></div>
      </div>
    </div>
    <details id="bubbleDetails"><summary>查看全部场景</summary><div class="summary-grid selectable" id="bubbleList"></div></details>
    <div class="col"><div class="between"><h3>用 Agent 改写第二行</h3>${chip('可选')}</div>
      ${agents.length ? `<div class="flex"><select id="bubbleAgent" aria-label="生成气泡的本机 Agent">${options(agents,agent)}</select>
      <div id="bubbleActions" aria-live="polite"></div></div>` : hint('没有可用的内置 Agent，仍可使用内置文案。')}
      ${notice(help,'shield')}</div>`+
    (state.hidden || quiet() ? hint('桌宠当前已隐藏或处于免打扰，恢复显示和提醒后即可看到新气泡。') : ''),
    action('dismiss','取消')+action('saveBubbles',enabled?'保存设置':'启用并保存','btn','check','disabled'),
    { tone, packs:{...packs}, previewId:0 })
  return refreshBubbles()
}

function showBubbleScene() {
  const example = currentSheet.examples.find(item=>item.key===val('bubbleScene'))
  const box = $('#bubbleExample')
  box.innerHTML = '<span></span>'+sprite(example.pose)
  box.firstChild.textContent = example.text
  drawArt(box)
}

function bubbleActions() {
  const dialog = currentSheet
  const waiting = !!dialog.request
  $('[data-action="saveBubbles"]').disabled = waiting || !dialog.examples
  if (!$('#bubbleAgent')) return
  $('#bubbleAgent').disabled = waiting
  $('#bubbleActions').innerHTML = waiting ? action('stopBubbles','取消生成','ghost','busy') :
    action('generateBubbles',dialog.packs[dialog.tone]?'重新生成':'生成一组','ghost','star')
}

async function refreshBubbles() {
  const dialog = currentSheet
  const tone = dialog.tone
  const pack = dialog.packs[tone]
  const id = ++dialog.previewId
  const scene = val('bubbleScene')
  for (const el of $$('#bubbleTones button')) el.setAttribute('aria-pressed',el.dataset.action==='bubbleTone/'+tone)
  dialog.examples = null
  $('#bubbleScene').disabled = true
  bubbleActions()
  const examples = await rpc('previewBubbles',{tone,lines:pack?.lines ?? null})
  if (currentSheet!==dialog || id!==dialog.previewId) return
  dialog.examples = examples
  $('#bubbleScene').innerHTML = options(examples.map(({key,text})=>[key,text.split('\n')[0]]),scene)
  $('#bubbleScene').disabled = false
  $('#bubbleSource').innerHTML = pack ? chip(state.demo?'演示生成':agentLabel(pack.agent)+' 生成','good')+action('resetBubbles','恢复内置','link') : chip('内置文案')
  $('#bubbleDetails summary').textContent = '查看全部 '+examples.length+' 个场景'
  $('#bubbleList').innerHTML = examples.map(({text})=>{
    const [title,line] = text.split('\n')
    return '<b>'+esc(title)+'</b><span>'+esc(line)+'</span>'
  }).join('')
  showBubbleScene()
  bubbleActions()
}

function stopBubbles() {
  const request = currentSheet?.request
  if (currentSheet?.kind!=='bubbles' || !request) return
  currentSheet.request = null
  rpc('cancelBubbles',{request}).catch(()=>{})
  bubbleActions()
}

async function generateBubbles() {
  const dialog = currentSheet
  if (dialog.request) return
  const request = String(++seq)
  const agent = val('bubbleAgent')
  const tone = dialog.tone
  dialog.request = request
  bubbleActions()
  try {
    const lines = await rpc('generateBubbles',{request,tone,agent})
    if (dialog.request!==request || dialog!==currentSheet) return
    dialog.packs[tone] = {agent,lines}
    await refreshBubbles()
  } catch (err) {
    if (dialog.request===request && dialog===currentSheet) report(err)
  } finally {
    if (dialog.request===request && dialog===currentSheet) {
      dialog.request = null
      bubbleActions()
    }
  }
}

async function saveBubbles() {
  const dialog = currentSheet
  const value = await rpc('smartBubbles',{ enabled:true, tone:dialog.tone,
    agent:val('bubbleAgent') || state.smartBubbles.agent, packs:dialog.packs })
  if (currentSheet!==dialog) return
  state.smartBubbles = value
  dismiss()
  toast('智能气泡已启用')
}
