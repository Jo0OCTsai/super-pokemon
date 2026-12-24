void (async()=>{
  const {manual,decline,projects,scanned,missing}=fixture
  const pause=ms=>rpc('testDelay',{ms})
  const assert=(value,label)=>{if (!value) throw new Error(label)}
  const step=()=>$('.discovery-layout')?.dataset.step
  const guide=()=>$('.guide-shell')?.dataset.screen
  const btn=key=>$('[data-action="'+key+'"]')
  const tools=()=>$$('[name="historySource"]')
  const rows=()=>$$('.discover-row')
  const selected=()=>$$('[name="candidate"]:checked')
  const set=(id,value,type='input')=>{
    const el=$('#'+id)
    assert(el,'缺少输入 '+id)
    if (type==='input') el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
    el.value=value
    el.dispatchEvent(new Event(type,{bubbles:true}))
    if (type==='input') el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))
  }
  const selectValue=(id,value)=>set(id,value,'change')
  async function wait(pred,what) {
    for (let n=0;n<160;n++) {
      const message=$('#guideError:not([hidden])')
      if (message) throw new Error(message.textContent)
      if(pred()) return
      await pause(60)
    }
    throw new Error('等待超时 '+what)
  }
  async function click(key,settle=true) {
    const b=btn(key)
    assert(b && b.getClientRects().length && !b.disabled,'找不到操作 '+key)
    b.scrollIntoView({block:'nearest'})
    b.click()
    await wait(()=>!b.dataset.pending,key)
    if (settle) await pause(45)
  }
  const run=cmd=>click('discover/'+cmd)
  async function size(compact) {
    await rpc('testSize',{compact})
    await pause(130)
  }
  async function shot(name) {
    await pause(135)
    const el=Guide.active()?$('#guide'):$('#main')
    assert(el.scrollWidth<=el.clientWidth+1,'横向溢出 '+name)
    assert(!el.textContent.includes('MUST-STAY-PRIVATE'),'不得展示标题或对话')
    const clipped=$$('.discovery-layout button,.discovery-layout .discover-row,.discovery-layout .discover-item').find(e=>e.clientWidth>0 && e.scrollWidth>e.clientWidth+2)
    assert(!clipped,'控件横向溢出 '+clipped?.dataset.action)
    await rpc('capture',{name:'m2b-'+name})
  }
  const results=async()=>wait(()=>step()==='results','候选清单')
  const matched=async name=>wait(()=>$('#discoverMatch')?.textContent.includes(name),'推荐 '+name)
  let start,journeyMs
  try {
    await wait(()=>guide()==='welcome','首次引导')
    assert(!state.spaces.length && !state.jobs.length,'空白资料库')
    if (!manual) await shot('welcome')
    const actions=[]
    if (decline) {
      // Supply only the native selection response. The UI request, store,
      // filtering, preview and draft still run through the production bridge.
      const native=rpc
      rpc=async(action,data)=>{
        if (action==='discoveryStart') actions.push(data.type)
        if (action==='choose') {
          assert(data.multiple===true,'应请求多选目录')
          return projects
        }
        return native(action,data)
      }
    }
    start=performance.now()
    await click('guide/discover')
    assert(step()==='choose' && !tools().some(el=>el.checked),'不得默认读取')
    if (decline) {
      assert(tools().length===1 && btn('discover/history').disabled,'可见的 Codex 没有读取授权')
      await shot('decline')
      await run('choose')
      await results()
      assert(rows().length===3 && rows().every(row=>!row.textContent.includes('Codex')),'手动选择没有读取历史')
      await run('all')
      await run('review')
      await run('commit')
      await wait(()=>step()==='task' && state.spaces.length===3,'手动添加全部项目')
      set('discoverPrompt','图片在慢速网络下始终加载不出来')
      await matched('推荐 移动端')
      await run('preview')
      journeyMs=Math.round(performance.now()-start)
      assert(guide()==='preview' && !btn('guide/review'),'无需工具可直接预览')
      await click('guide/save')
      await wait(()=>state.jobs.length===1,'手动路径保存草稿')
      assert(actions.length===1 && actions[0]==='choose','全程只发出过一次手动多选发现请求')
      return await rpc('testDone',{journeyMs})
    }
    if (manual) {
      assert(!tools().length,'空白机器没有工具')
      await size(true)
      set('discoverPaste',projects.slice(0,2).join('\n'))
      await shot('manual-small')
      await run('paste')
      await results()
      assert(rows().length===2 && await rpc('testProjectDrop',{paths:[projects[2],missing,projects[0]]}),'接受原生拖放')
      await wait(()=>rows().length===4,'合并拖入、重复与失效路径')
      assert($('.unavailable') && !selected().length,'显示未挂载目录，不选中任何项目')
      await shot('unavailable-small')
      const retry=$('.unavailable [data-action^="discover/retry/"]').dataset.action
      await click(retry)
      await results()
      assert($('.unavailable'),'单项重试不删除其他候选')
      await click($('.unavailable [data-action^="discover/ignore/"]').dataset.action)
    } else {
      assert(btn('discover/history').disabled,'授权由用户逐次授予')
      const first=()=>tools().find(t=>t.value==='codex:external')
      first().click()
      await run('refresh')
      assert(!tools().some(t=>t.checked) && btn('discover/history').disabled,'重新检测安装不读取历史或保留勾选')
      first().click()
      await shot('sources')
      await run('history')
      await results()
      assert(rows().length===3 && rows().every(r=>r.textContent.includes('Codex') && r.textContent.includes('记录')),'三个父目录的 Codex 项目')
      assert(rows().every(r=>!r.textContent.includes('Pi')),'只读取已选来源')
      await shot('codex')
    }
    assert(rows().length===3 && !selected().length,'只展示可用项目')
    set('discoverSearch','海风 商店')
    assert(rows().length===1,'中文及空格搜索')
    await run('all')
    assert(selected().length===1,'仅勾选当前搜索命中项')
    set('discoverSearch','')
    selectValue('discoverOrder','name')
    await run('none')
    assert(!selected().length,'取消选择')
    await run('all')
    assert(selected().length===3,'全选')
    if (manual) await shot('selected-small')
    await run('review')
    assert(step()==='review' && $$('.discover-item').length===3 && !state.spaces.length,'未确认不登记')
    assert(!await rpc('testProjectDrop',{paths:[missing]}),'核对阶段不接收拖放')
    const who=$$('.discover-item').find(el=>el.textContent.includes('结算服务'))
    const words=who.querySelector('[id^="words"]')
    assert(words.value.includes('对账'),'建议关键词')
    if (manual) {
      assert($('#guide').scrollHeight>$('#guide').clientHeight,'小窗口允许滚动')
      $('#guide').scrollTop=$('#guide').scrollHeight
      await shot('review-small')
      const label=who.querySelector('[id^="name"]')
      set(label.id,'api_key=synthetic-invalid')
      await run('commit')
      await wait(()=>state.spaces.length===2 && $('.error-text'),'保留其余两项成功登记')
      await shot('retry-small')
      await click($('[data-action^="discover/recheck/"]').dataset.action)
      set(label.id,'结算服务')
    } else await shot('review')
    await run('commit')
    await wait(()=>step()==='task' && state.spaces.length===3,'一次添加三个项目')
    assert(!val('discoverAgent'),'不从历史选择工具')
    set('discoverPrompt','上周商户对账差了两分钱，能帮我查原因吗？')
    await matched('推荐 结算服务')
    assert(!btn('discover/preview').disabled,'任务可预览')
    await run('preview')
    await wait(()=>guide()==='preview','首次任务预览')
    journeyMs=Math.round(performance.now()-start)
    assert(journeyMs<300000 && !state.jobs.length && $('#guide').textContent.includes('AI 工具待选择'),'只预览、无执行')
    await shot(manual?'preview-small':'preview')
    await click('guide/task')
    assert(step()==='task','可返回更换项目')
    set('discoverPrompt','通知')
    await matched('同分')
    assert(!val('discoverProject') && btn('discover/preview').disabled,'并列不能直接使用')
    if (manual) await shot('clarify-small')
    const mobile=state.spaces.find(s=>s.label==='移动端')
    selectValue('discoverProject',mobile.id)
    set('discoverPrompt','导出图片时突然闪退，能否复现？')
    await matched('已指定 移动端')
    await pause(240)
    assert(val('discoverProject')===mobile.id,'手选保持')
    if (manual) {
      await run('edit')
      set('wordsEdit','图片、缓存、离线、通知、推送')
      await run('update')
      await wait(()=>space(mobile.id).keywords.includes('推送'),'补充关键词')
    }
    selectValue('discoverProject','')
    set('discoverPrompt','列表筛选后导出的表格少了几列')
    await matched('推荐 运营后台')
    if (!manual) {
      selectValue('discoverAgent','codex')
      await shot('task')
    }
    await run('preview')
    await click(manual?'guide/save':'guide/review')
    await wait(()=>!Guide.active() && state.jobs.length===1,'待确认任务')
    assert(state.jobs[0].status==='proposed','尚未执行')
    if (!manual) {
      await wait(()=>$('#preview details') && !$('#sendNow').disabled,'M2A 确认')
      await shot('approval')
      await click('dismiss')
    }
    await shot(manual?'home-small':'home')
    await click('guide/discover')
    if (manual) {
      const box=$('.discover-scan')
      box.open=true
      set('discoverRoot',scanned)
      box.scrollIntoView({block:'nearest'})
      await shot('scan-small')
      await click('discover/scan',false)
      await click('discover/cancel',false)
      await results()
      assert($('#guide').textContent.includes('已取消'),'取消保留部分进度')
      await run('clear')
      $('.discover-scan').open=true
      set('discoverRoot',scanned)
      selectValue('discoverDepth','1')
      await run('scan')
      await results()
      assert(rows().length===100,'受控扫描，跳过依赖目录')
      await run('all')
      assert(selected().length===100,'长表全选')
      $('#guide').scrollTop=$('#guide').scrollHeight
      await shot('scroll-small')
      await run('more')
      await run('refresh')
      await run('results')
      assert(selected().length===100,'重新检查工具不丢失手动选择')
      await run('clear')
    } else {
      for (const t of tools()) t.click()
      await size(true)
      await shot('sources-small')
      await run('history')
      await results()
      assert(rows().length===3 && rows().every(r=>r.textContent.includes('已登记')),'再次发现仍保留原配置')
      await shot('existing-small')
      await size(false)
      await shot('multiple')
      selectValue('discoverSource','codex:external')
      assert(rows().length===3,'筛选来源')
      await run('remove')
      assert(!rows().some(r=>r.textContent.includes('Codex')),'关闭来源')
      await run('clear')
      assert(tools().every(t=>!t.checked),'清除后不会自动读取')
      set('discoverPaste',projects.join('\n'))
      await run('paste')
      await results()
      assert(rows().every(r=>!r.textContent.includes('Codex')),'有工具但不同意读取时仍可手动完成')
    }
    assert(state.spaces.length===3 && state.jobs.length===1,'清除不删除已登记数据')
    await rpc('testReopen')
    await wait(()=>!Discovery.active(),'关窗释放候选')
    await rpc('testDone',{journeyMs})
  } catch (error) {
    await rpc('capture',{name:'m2b-failure'})
    await rpc('testDone',{error:error.message+' · '+guide()+' · '+step()+' · '+error.stack})
  }
})()
