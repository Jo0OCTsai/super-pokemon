void (async()=>{
  const {first,knowledge,excerpt}=fixture
  const delay=ms=>rpc('testDelay',{ms})
  const btn=key=>(modal.open?modal:Guide.active()?$('#guide'):document).querySelector('[data-action="'+key+'"]')
  const assert=(value,label)=>{if (!value) throw new Error(label)}
  const small=async compact=>{await rpc('testSize',{compact});await delay(130)}
  const wait=async (predicate,label,ms=14000)=>{
    const start=performance.now()
    while (performance.now()-start<ms) {
      if (await predicate()) return
      const error=$('#inline-error.on,#guideError:not([hidden])')
      if (error) throw new Error(label+' · '+error.textContent)
      await delay(60)
    }
    throw new Error('等待超时 · '+label+' · '+($('#sheet').innerText || $('#guide').innerText).slice(0,260))
  }
  const click=async key=>{
    await wait(()=>btn(key) && !btn(key).disabled && btn(key).getClientRects().length,key)
    const el=btn(key)
    el.scrollIntoView({block:'nearest'})
    el.click()
    await wait(()=>!el.dataset.pending,'完成操作 '+key)
    await delay(70)
  }
  const enter=(id,value)=>{
    const el=$('#'+id)
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
    el.value=value
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,data:value}))
    if (id==='prompt') assert($('#sendNow').disabled,'中文输入期间不得确认')
    el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))
  }
  const shot=async (name,target)=>{
    if (target) $(target).scrollIntoView({block:'center'})
    await delay(180)
    const box=modal.open?$('.content'):Guide.active()?$('#guide'):$('#main')
    assert(box.scrollWidth<=box.clientWidth+1,'横向溢出 '+name)
    if (modal.open) {
      const foot=$('#sheet .foot')
      assert(foot.scrollWidth<=foot.clientWidth+1 && foot.getBoundingClientRect().bottom<=innerHeight,'底部按钮溢出 '+name)
    }
    await rpc('capture',{name:'m4-'+name})
  }
  const find=id=>state.jobs.find(j=>j.id===id)
  const ready=()=>$('#taskContext') && !$('#sendNow').disabled
  const result=async id=>{
    await wait(()=>{
      if (['failed','unverified'].includes(find(id)?.status)) throw new Error('任务未完成 #'+id)
      return find(id)?.status==='succeeded' && $('#output') && currentSheet?.id===id
    },'收到任务 #'+id+' 的结果',26000)
    assert(!$('#output example'),'模型文本不可注入 DOM')
  }
  const change=(id,value)=>{
    const el=$('#'+id)
    el.value=value
    assert(el.value===value,'缺少选项 '+id+' '+value)
    el.dispatchEvent(new Event('change',{bubbles:true}))
  }
  const c='codex:external',d='dsh:external'
  const tie=()=>$('#taskContext') && !val('agent') && $('#sendNow').disabled && $('#scopeSummary').textContent.includes('多个工具')
  const chosen=value=>ready() && val('agent')===value
  const policy=()=>click('harness/policy/mobile')
  const allow=(key,value)=>{
    const control=$('.h-allow[data-tool="'+key+'"]')
    control.value=value
    control.dispatchEvent(new Event('change',{bubbles:true}))
  }
  const compare=()=>{$('#hCompare').open=true}
  const use=async key=>{compare();await click('harness/choose/'+key);await wait(()=>chosen(key),'手选 '+key)}
  const start=async text=>{
    await click('newJob')
    enter('prompt',text)
    // Reproduce an independent snapshot update during the first RPC. A
    // stale tool-only refresh used to lose the entire project suggestion.
    await updateDraft(false)
    await wait(()=>$('#taskContext') && val('space')==='mobile','推荐移动端')
  }
  try {
    await click('spaceNew')
    await shot('add-local','#spaceToolPolicy')
    const collapsed=()=>$('#agent').closest('details')===$('#legacyLaunch') && !$('#legacyLaunch').open
    assert(!$('#spaceToolPolicy').hidden && $('#spaceToolPolicy').textContent.includes('智能选择'),'新建本机项目智能选择')
    assert(collapsed(),'新建本机项目无需先选 Agent')
    change('transport','runner')
    assert($('#spaceToolPolicy').hidden && !$('#agent').closest('details') && $('#agent').getClientRects().length,'Runner 仍使用显式主 Agent')
    change('agent','pi')
    change('transport','local')
    assert(!$('#spaceToolPolicy').hidden && collapsed() && val('agent')==='codex','切回本机，原值互不串用')
    change('transport','runner')
    assert(val('agent')==='pi','恢复未保存的节点选择')
    await click('dismiss')
    await start(first)
    await wait(()=>chosen(c),'唯一检查通过的工具')
    assert($('#scopeSummary').textContent.includes('智能推荐') && !checked('allowWrite'),'仅推荐，默认分析')
    await shot('single')
    await click('connectDraft')
    await click('guide/manage/'+d)
    await click('guide/confirm/version')
    await click('guide/start')
    await wait(()=>$('#guide').innerText.includes('版本符合'),'外部 dsh 版本检查')
    await click('guide/back')
    await click('guide/back')
    await wait(tie,'双工具并列，不擅自选择')
    assert(val('prompt')===first && !state.jobs.length,'原任务恢复，不自动发送')
    compare()
    await shot('compare','#hCompare')
    $('.h-facts').open=true
    await shot('capabilities','.h-facts')
    $('.h-facts').open=false
    await use(d)
    await policy()
    allow(d,'off')
    assert(checked('hClosed'),'选择不在名单后要明确限制今后安装')
    $('#hGlobal').closest('details').open=true
    change('hGlobal',d)
    await click('harness/save')
    await wait(()=>val('agent')===d && $('#sendNow').disabled && $('#scopeSummary').textContent.includes('不在项目允许'),
      '项目许可优先于手选和全局偏好，保留失效选择')
    await shot('restriction','#scopeSummary')
    await click('harness/auto')
    await wait(()=>chosen(c),'本人恢复推荐后再推荐符合范围的安装')
    await policy()
    $('#hClosed').click()
    allow(d,'exclude')
    await click('harness/save')
    await wait(()=>chosen(c) && $('#hCompare').textContent.includes('项目已排除'),'开放名单仍排除指定工具')
    await policy()
    allow(d,'allow')
    await click('harness/save')
    await wait(()=>chosen(d) && $('#scopeSummary').textContent.includes('全局偏好'),'恢复范围后偏好重新适用')
    await policy()
    await click('harness/clear')
    await click('harness/save')
    await wait(tie,'清除偏好后双工具仍需用户选择')
    assert(!state.jobs.length,'工具比较、偏好或权限变更均不执行任务')
    await use(d)
    enter('prompt',first+'，将发现记录到 cache-check.md。')
    await wait(()=>chosen(d),'改写问题保留手选')
    $('#allowWrite').click()
    await wait(()=>chosen(d) && $('#scopeSummary').textContent.includes('允许修改'),'手选后允许修改')
    await click('harness/auto')
    await wait(tie,'恢复推荐')
    change('agent',d)
    await wait(()=>chosen(d) && checked('allowWrite'),'下拉改选')
    $('#hCompare').open=false
    await shot('choice')
    await click('sendNow')
    await result(1)
    $('#trace').open=true
    assert($('#trace').textContent.includes('派发实例') && $('#trace').textContent.includes('用户指定') &&
      $('#trace').textContent.includes('原工具配置') && $('#trace').textContent.includes('选择变化'),'分发时选择的实际工具及授权')
    await shot('trace','#trace')
    $('#trace').open=false
    await click('useful/1')
    await click('readClaim/0')
    assert($('.source-line.cited')?.textContent.includes('M4-LOCAL-FILE'),'真实文件证据')
    await click('citeClaim/0')
    enter('factBody',knowledge)
    await click('saveFact')
    await wait(()=>$('.saved-fact'),'审核结论')
    await click('harness/transfer/1')
    assert($$('.h-item').length>=3 && !$('input[name=hPart]:checked'),'交接默认不勾选')
    const file=$$('.h-item').find(el=>el.textContent.includes('M4-LOCAL-FILE'))
    file.querySelector('input').click()
    $('#hAnswer').closest('details').open=true
    const i=val('hAnswer').indexOf(excerpt)
    assert(i>=0,'有可选原文')
    $('#hAnswer').setSelectionRange(i,i+excerpt.length)
    await click('harness/excerpt')
    assert(val('hExcerpt')===excerpt,'只带选段')
    await shot('transfer','.h-item')
    await click('harness/prepare')
    await wait(()=>chosen(c),'新任务使用不同工具')
    const items=$('#taskContext').textContent
    assert(items.includes(excerpt) && items.includes('M4-LOCAL-FILE') && !items.includes(knowledge) && !items.includes(first),'只发送勾选材料')
    assert($('#writeBox').hidden && !checked('allowWrite'),'交接始终分析')
    await shot('review','#taskContext')
    await click('sendNow')
    await result(2)
    $('#sentMaterials').open=true
    await click('compareMaterials')
    assert($('#comparedItems').textContent.includes(excerpt) && $('#comparedItems').textContent.includes('M4-LOCAL-FILE') &&
      !$('#sentMaterials').textContent.includes('M4-LOCAL-OVERVIEW'),'复核后准确还原交接输入')
    await click('dismiss')
    await start('请再次排查移动端图片缓存加载失败的原因')
    await wait(tie,'写权限不同，历史不影响只读推荐')
    $('#allowWrite').click()
    await wait(()=>chosen(d) && $('#scopeSummary').textContent.includes('有帮助'),'同项目历史影响推荐')
    compare()
    await click('harness/source/1')
    assert($('#h-history-1-dsh').textContent.includes(first),'可检查历史来源')
    const records=$('#h-history-1-dsh').closest('.h-candidate').querySelector('.h-facts')
    assert(records.textContent.includes('有记录'),'最近调用证据')
    await shot('history','#hCompare')
    await small(true)
    await shot('history-small','#scopeSummary')
    await policy()
    assert($$('.h-allow').length>40 && checked('hHistory'),'长列表和历史开关')
    await shot('policy-small')
    $('.h-list').scrollTop=$('.h-list').scrollHeight
    await shot('long-small','.h-list')
    $('#hHistory').click()
    await click('harness/save')
    await wait(tie,'关闭历史后回到并列')
    assert(checked('allowWrite') && $('#taskContext').textContent.includes(knowledge),'知识与推荐开关相互独立')
    $('#allowWrite').click()
    await wait(tie,'取消写入')
    await use(c)
    $('#hCompare').open=false
    $('#taskContext').open=true
    await shot('reuse-small','#taskContext')
    await small(false)
    await click('sendNow')
    await result(3)
    await click('dismiss')
    const discussion='移动端持续对话，仅在本次对话核对图片地址'
    await start(discussion)
    assert($('#sendNow').disabled && btn('harness/dialog'),'多轮需求不可作为单次任务执行')
    await click('harness/dialog')
    await wait(()=>!$('#chatAgent').disabled && $('#chatAgent option[value="dsh:external"]'),'会话候选')
    assert(!val('chatAgent') && $('#createChat').disabled,'会话新建时同等条件先选工具')
    assert(val('chatFirst')===discussion && val('chatSpace')==='mobile' && $('#chatSpace').disabled,'只带入项目和首条消息')
    enter('chatFirst',discussion+'，要求运行中追加')
    await wait(()=>val('chatAgent')===c && !$('#createChat').disabled,'首条消息能力变化后重新推荐')
    await click('dismiss')
    await wait(()=>val('prompt')===discussion && btn('harness/dialog'),'返回原任务仍为原文')
    change('agent',d)
    await wait(()=>val('agent')===d && $('#scopeSummary').textContent.includes('本次选择'),'手选交互工具')
    await shot('dialog')
    await click('harness/dialog')
    await wait(()=>val('chatAgent')===d && !$('#createChat').disabled,'转入原项目下的指定安装')
    enter('chatTitle','原生会话 · 图片缓存')
    assert($('#chatLimit').textContent.includes('费用待核实') && $('#chatLimit').textContent.includes('分析模式') &&
      $('#createChat').textContent==='创建并发送','会话费用、权限与发送提示')
    await shot('session-choice')
    await click('chat/create')
    const idle=()=>state.managedSessions[0]?.status==='idle'
    await wait(()=>idle() && $('#chatTurns')?.textContent.includes('第一轮只核对请求地址'),'ACP 首轮',25000)
    const id=state.managedSessions[0].id
    const prior=await rpc('session',{id})
    enter('chatText','第二轮再检查什么')
    await click('chat/send')
    await wait(()=>idle() && $('#chatTurns')?.textContent.includes('第二轮补充检查缓存键'),'ACP 恢复原会话',25000)
    const later=await rpc('session',{id})
    assert(prior.nativeId && prior.nativeId===later.nativeId && later.turns.length===2,'两轮原生 ID 相同')
    await shot('session','#chatTurns')
    await click('harness/transfer/5')
    assert(!$('#sheet').textContent.includes('仅在本次对话') && val('hAnswer').includes('第二轮'),'会话只提供已完成的选中轮次')
    await shot('turn')
    await click('dismiss')
    await click('page/home')
    await start('检查额度异常时移动端任务的恢复方式')
    await use(c)
    await click('harness/fixed')
    assert(val('hMode')==='fixed' && val('hPreferred')===c,'固定当前实例')
    $('#hGlobal').closest('details').open=true
    change('hGlobal',d)
    await click('harness/clear')
    assert(!val('hGlobal') && val('hMode')==='fixed' && val('hPreferred')===c,'清除偏好不能解除固定要求')
    await click('harness/save')
    await wait(()=>chosen(c),'固定后返回')
    await click('sendNow')
    await wait(()=>find(6)?.status==='failed','回环额度错误',25000)
    await click('dismiss')
    await start(first)
    await wait(()=>$('#scopeSummary').textContent.includes('固定的工具不可用'),'固定工具失败暂停')
    assert($('#sendNow').disabled && val('agent')===c,'不能替换固定工具')
    await shot('fixed')
    await policy()
    change('hMode','prefer')
    await shot('policy')
    await click('harness/save')
    await wait(()=>chosen(d) && $('#scopeSummary').textContent.includes('首选工具'),'优先失败时解释备选')
    await shot('fallback')
    assert(!find(7),'等待确认')
    await rpc('testDone')
  } catch(error) {
    await rpc('capture',{name:'m4-debug'})
    await rpc('testDone',{error:error.message+' · '+error.stack})
  }
})()
