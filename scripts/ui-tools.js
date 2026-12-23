void (async()=>{
  const delay=ms=>rpc('testDelay',{ms})
  const assert=(v,msg)=>{ if(!v) throw new Error(msg) }
  const active=()=>$('.guide-shell')?.dataset.screen
  const control=name=>$('[data-action="'+name+'"]')
  const wait=async (pred,label)=>{
    for (let n=0;n<80;n++) {
      if(pred()) return
      if ($('#guideError:not([hidden])')) throw new Error($('#guideError').textContent)
      await delay(50)
    }
    throw new Error('等待超时 '+label)
  }
  const click=async name=>{
    const btn=control(name)
    assert(btn && !btn.disabled && btn.getClientRects().length,'找不到可用操作 '+name)
    btn.click()
    await wait(()=>!btn.dataset.pending,name)
    await delay(80)
    assert(!$('#guideError:not([hidden])'),name+' '+$('#guideError')?.textContent)
  }
  const shot=async name=>{
    await delay(140)
    const el=Guide.active()?$('#guide'):$('#main')
    assert(el.scrollWidth<=el.clientWidth+1,'横向溢出 '+name)
    await rpc('capture',{name:'m2a-'+name})
  }
  try {
    await click('job/1')
    await wait(()=>$('#preview details'),'等待草稿')
    await click('connectDraft')
    await wait(()=>active()==='tools','接入 AI 工具')
    await rpc('testSize',{compact:true})
    await shot('tools')
    await click('guide/manage/codex:managed')
    await click('guide/confirm/install')
    assert($('#guide').textContent.includes('registry.npmjs.org') && $('#guide').textContent.includes('按量计费'),'展示下载来源与费用')
    await shot('install')
    await click('guide/back')
    await click('guide/back')
    await click('guide/back')
    await wait(()=>$('#preview details'),'返回原草稿')
    assert(val('prompt')==='检查天气' && $('#sendNow').disabled,'未选择安装')
    await click('dismiss')
    await click('guide/welcome')
    await click('guide/tools')
    await click('guide/manage/codex:external')
    await click('guide/check')
    await wait(()=>control('guide/confirm/login'),'完成账号检查')
    await click('guide/confirm/login')
    await click('guide/start')
    await wait(()=>control('guide/useTool'),'收到官方回复')
    assert($('#guide').textContent.includes('尚未验证'),'区分登录与模型调用')
    await shot('signed-in')
    await click('guide/confirm/verify')
    await click('guide/start')
    await wait(()=>control('guide/useTool') && $('#guide').textContent.includes('验证成功'),'完成验证')
    await shot('verified')
    await click('guide/useTool')
    await click('guide/resume/1')
    await wait(()=>$('#preview details') && !$('#sendNow').disabled,'恢复草稿并允许确认')
    assert(val('agent')==='codex:external' && val('prompt')==='检查天气','复用所选实例与正文')
    assert(state.jobs[0].status==='proposed','任务仍需确认')
    await shot('draft')
    await click('sendNow')
    await wait(()=>state.jobs[0].status==='succeeded','真实进程返回')
    await rpc('testDone')
  } catch(error) {
    await rpc('capture',{name:'m2a-failure'})
    await rpc('testDone',{error:error.message+' · '+active()+' · '+$('#guideError')?.textContent+' · '+error.stack})
  }
})()
