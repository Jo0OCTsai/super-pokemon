// Runs only inside the native test window. The browser must stay closed.
void (async()=>{
  const delay=ms=>rpc('testDelay',{ms})
  const assert=(ok,msg)=>{if (!ok) throw new Error(msg)}
  const action=id=>$('[data-action="'+id+'"]')
  const contains=text=>$('#guide').textContent.includes(text)
  const wait=async (pred,why)=>{
    for (let n=0;n<400;n++) {
      if (pred()) return
      if ($('#guideError:not([hidden])')) throw new Error($('#guideError').textContent)
      await delay(75)
    }
    throw new Error('超时 · '+why)
  }
  const click=async id=>{
    const el=action(id)
    assert(el && !el.disabled && el.getClientRects().length,id)
    el.click()
    await wait(()=>!el.dataset.pending,id)
    await delay(80)
    assert(!$('#guideError:not([hidden])'),id+' '+$('#guideError')?.textContent)
  }
  const shot=async (phase,pet=false)=>{
    await delay(180)
    assert($('#guide').scrollWidth<=$('#guide').clientWidth+1,'窗口溢出 '+phase)
    await rpc('capture',{name:'m2a-'+phase})
    if (pet) await rpc('capture',{name:'pet-m2a-'+phase})
  }
  const tool='guide/manage/codex:managed'
  try {
    await rpc('testSize',{compact:true})
    const status=await rpc('toolStatus')
    if (!status.result) {
      await click('guide/practice')
      await click('practice/ask')
      await click('practice/source/1/0')
      await click('practice/plan')
      await click('practice/allow')
      await click('practice/confirm')
      await click('guide/tools')
      assert(contains('推荐 Codex'),'空环境推荐')
      await click(tool)
      await click('guide/confirm/install')
      await shot('official')
      await click('guide/start')
      await wait(()=>$('#toolProgress')?.value>=1,'首次下载')
      const cancel=action('guide/cancelTool')
      cancel.focus()
      await wait(()=>$('#toolProgress')?.value>=2,'更新进度')
      assert(document.activeElement===cancel && cancel.isConnected,'更新进度保留键盘焦点')
      return await rpc('testDone')
    }
    assert(status.result.state==='interrupted' && !status.operation,'没有自动重放')
    await click('guide/tools')
    assert(contains('上次操作中断'),'中断恢复提示')
    await shot('restart')
    await click(tool)
    await click('guide/retryInstall')
    await click('guide/start')
    await wait(()=>action('guide/check'),'完成安装')
    await shot('installed',true)
    await click('guide/check')
    await wait(()=>action('guide/confirm/login'),'检查空白账号')
    assert(action('guide/confirm/key') && contains('尚未登录') && !action('guide/useTool'),'托管版登录选择')
    await shot('account')
    await click('guide/confirm/login')
    await click('guide/start')
    await wait(()=>contains('正在登录'),'官方授权')
    await delay(900)
    await shot('waiting',true)
    await click('guide/cancelTool')
    await wait(()=>contains('登录已取消') && action('guide/check'),'取消登录')
    await shot('cancelled')
    await click('guide/check')
    await wait(()=>action('guide/confirm/login'),'核实未登录')
    $('.tool-advanced').open=true
    await rpc('testSize',{compact:false})
    await shot('maintenance')
    await click('guide/confirm/uninstall')
    await click('guide/start')
    await wait(()=>action('guide/confirm/install'),'程序已卸载')
    await rpc('testDone')
  } catch(error) {
    await rpc('capture',{name:'m2a-managed-failure'})
    await rpc('testDone',{error:error.message+' · '+error.stack})
  }
})()
