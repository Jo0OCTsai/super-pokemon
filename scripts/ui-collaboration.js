// Runs only in --test. All approvals below are made against the disposable
// three-repository fixture from smoke-progress.mjs. No real accounts or nodes.
async function exerciseCollaboration({wait,assert,enter,button,click,change,delay,shot,small,lookup}) {
  const use=key=>click('mission/'+key)
  const step=async (name,status)=>{
    const action='mission/step/'+name
    await wait(()=>button(action)?.textContent.includes(status),name+' '+status,30000)
    await click(action)
    await wait(()=>$('.mc-detail')?.dataset.step===name,'选中 '+name)
  }
  const save=async (n,capture)=>{
    assert(currentSheet?.kind==='workflowEdit' && $$('.mc-edit-row').length===n,'可修改的 '+n+' 个步骤')
    await use('edit/save')
    await use('approve')
    const id=currentSheet.m.id
    const boxes=$$('input[name="mcPermission"]')
    assert(boxes.length===n && boxes.every(b=>b.checked),'计划包含的执行范围')
    if (capture) await shot(capture)
    await use('confirmPlan')
    const approved=await rpc('mission',{id})
    assert(approved.status==='approved' && approved.history.length===0,'批准后尚未启动')
    await use('start')
    return id
  }
  async function accept(id) {
    await wait(()=>$('.mc-bar')?.innerText.includes('待最终验收'),'等待验收报告',30000)
    await use('report')
    assert(currentSheet.m.id===id && button('mission/accept'),'确认本次验收对象')
    await use('accept')
    await wait(()=>$('.mc-bar')?.innerText.includes('已验收'),'已记录最终验收')
  }
  async function grant(stepId) {
    await step(stepId,'待授权交接')
    const actions=$$('.mc-handoff').filter(b=>b.textContent.includes('待确认')).map(b=>b.dataset.action)
    const summary=stepId==='summary'
    assert(actions.length===(summary?3:stepId.startsWith('checks')?1:2),'核对交接数量')
    for (const [index,cmd] of actions.entries()) {
      await click(cmd)
      const h=currentSheet.h
      assert(h.scope.target.step===stepId,'接收步骤')
      if (summary) {
        assert(!val('mExcerpt') && !button('mission/confirmInput') && !$('#sheet input[name="mcPermission"]'),'先选段，再授权')
        assert($('#sheet').textContent.includes('按用量计费') && $('#sheet').textContent.includes('比较接口'),'用途和费用')
        const origin=h.scope.source.workspace
        const text={backend:'接口 orderId',console:'后台 id',mobile:'移动端 id'}[origin]
        if (origin==='mobile') {
          $('#sheet .content details').open=true
          await shot('excerpt')
        }
        enter('mExcerpt','order.json 第 1 行 · '+text)
        await use('excerpt')
        assert(!$('#sheet').textContent.includes('内部备注'),'未选内容不保留在发送预览')
        if (origin==='mobile') {
          await small(true)
          await shot('grants-small','#mExcerpt')
          await small(false)
        }
      } else assert(h.scope.source.workspace===h.scope.target.workspace,'实测及成果只在本项目交接')
      const boxes=$$('input[name="mcPermission"]')
      assert(boxes.length===3 && boxes.every(b=>!b.checked),'逐项权限默认未授权')
      for (const box of boxes) box.click()
      if (stepId==='review1' && index===1) await shot('evidence-transfer')
      await use('confirmInput')
      await wait(()=>!modal.open,'本次授权已记录')
    }
  }
  if (state.demo) {
    await click('page/progress')
    await wait(()=>button('progress/exercise'),'练习入口')
    await shot('start')
    await click('progress/exercise')
    assert($$('.p-project-check input:checked').length===3,'只预选三个演示项目')
  } else {
    await lookup('后端订单接口发生了变化，帮我检查运营后台和移动端是否需要同步调整。')
    await click('progress/intent')
  }
  await click('collab/pick/apply')
  enter('pcTopic','订单详情查询参数')
  change('pcProvider','backend')
  change('pcReceiver','backend')
  for (let i=0;!state.demo && i<3;i++) {
    change('pcAgent'+i,'inspector')
    change('pcCopy'+i,'worktree')
  }
  if (!state.demo) change('pcCompare','inspector')
  await click('collab/preview')
  const first=await save(4,'contract-approval')
  await step('summary','待授权交接')
  await shot('contract-running')
  await grant('summary')
  await step('summary','已完成')
  const answer=$('.mc-detail details')
  assert(answer?.textContent.includes('兼容期'),'汇总保留未知的兼容期')
  answer.open=true
  await shot('comparison')
  await accept(first)
  await use('delivery')
  assert(!$$('.p-project-check input:checked').length,'手动指定要改动的项目')
  for (const project of ['console','mobile']) $('.p-project-check input[value="'+project+'"]').click()
  await click('collab/pick/apply')
  assert($('.content details')?.innerText.includes('核对前次汇总') && !val('pcBrief0') && !val('pcTopic'),'汇总不自动转发')
  $('.content details').open=true
  for (let i=0;i<2;i++) {
    if (!state.demo) {
      change('pcAgent'+i,'editor')
      change('pcReview'+i,'reviewer')
    }
    enter('pcBrief'+i,'将查询请求的 id 调整为 orderId，核对参数序列化。')
  }
  $('.content').scrollTop=0
  await shot('delivery-scope')
  await click('collab/preview')
  await shot('delivery-plan')
  const second=await save(6)
  for (const k of [1,2]) {
    await step('develop'+k,'待验收成果')
    await use('result')
    await wait(()=>button('artifact/accept') && !button('artifact/accept').disabled,'核对开发变更')
    if (k===1) await shot('change')
    await click('artifact/accept')
    await click('artifact/approve')
    await wait(()=>!modal.open && !button('artifact/accept'),'本版变更已验收')
    await use('open/'+second)
  }
  for (const key of ['checks1','checks2','review1','review2']) await grant(key)
  await step('review2','已完成')
  await shot('delivery-result')
  await accept(second)
  await click('page/progress')
  if (state.demo) {
    await wait(()=>$$('.p-record').filter(el=>el.innerText.includes('已归档')).length===2,'演示结果只计归档')
    await click('progress/filter/completed')
    await wait(()=>!$$('.p-record').length,'演示不计实际完成')
    await click('progress/report')
    assert(!/受控测试通过 · 退出码|独立审查通过|用户已最终验收/.test(val('pMarkdown')),'演示不输出实测结论')
    await rpc('testDone')
    return
  }
  await wait(()=>$$('.p-record').length===2,'十个步骤归入两项目标')
  await click('progress/filter/completed')
  assert($$('.p-record').length===2,'两项最终验收')
  await click('progress/detail/0')
  for (const text of ['开发步骤完成','受控测试通过','独立审查通过','用户已最终验收'])
    assert($('#sheet').innerText.includes(text),'核对来源 '+text)
  await shot('final-proof')
  await small(true)
  await shot('final-small')
  await click('dismiss')
  await click('progress/report')
  const markdown=val('pMarkdown')
  assert(markdown.includes('受控测试通过') && markdown.includes('独立审查通过'),'报告展示实际证据')
  await small(false)
  await shot('delivery-report')
  await delay(90)
  await rpc('testDone')
}
