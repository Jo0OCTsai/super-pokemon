import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { Store, acquire } from '../src/store.mjs'
import { cli } from '../src/common.mjs'
import { saveConfig } from '../src/settings.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { blockingJob } from '../src/scheduler.mjs'
import { recover, claim, verify } from '../src/jobs.mjs'
import { requestDetail, allowDecision, toolRequest, questionDetail } from '../src/session-permissions.mjs'
import { newSession, changeSession, sessionList, sessionDetail, sendMessage,
  requestList, requestInfo, answerRequest, sessionOptions } from '../src/sessions.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { installHarness, logAt } from './session-harness.mjs'
import { asV5, fixture, fixtureClient, until } from './fixture.mjs'

function setup(t,agent='codex',{mode='work',auto=true}={}) {
  let daemon
  const saved={...process.env}
  t.after(async()=>{
    await daemon?.close()
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env,saved)
  })
  const f=fixture(t)
  const {store,root,home}=f
  for (const key of Object.keys(process.env)) if (!['TMPDIR','LANG','SHELL'].includes(key)) delete process.env[key]
  process.env.HOME=root
  process.env.PATH=root+':/usr/bin:/bin'
  installHarness(root,agent)
  saveConfig(store,{timeoutSeconds:30,...agent==='generic'?{agents:{generic:{bin:'generic',args:[],acp:{version:'1.2.3',work:['--acp']}}}}:{}})
  const space=f.local('api',{agent,mode})
  const start=()=>daemon=startDaemon(store,{headless:true,pollMs:35})
  if (auto) start()
  const detail=id=>sessionDetail(store,{id})
  const begin=text=>newSession(store,{space:space.id,text}).id
  const wait=async(id,status,timeout=5300)=>{
    try { return await until(()=>{const d=detail(id);return d.status===status && d},timeout) }
    catch { assert.fail(JSON.stringify(detail(id)).slice(0,2500)) }
  }
  const calls=()=>logAt(space.root)
  const mark=name=>writeFileSync(join(space.root,name),'')
  const env={HOME:root,PATH:process.env.PATH,SUPER_POKEMON_HOME:home}
  return {...f,env,space,calls,mark,daemon,start,detail,begin,wait}
}

test('Codex · 创建、工具活动、审批占用、追加幂等、原生续聊、改名关闭与归档',async t=>{
  const {store,space,begin,wait,detail,calls}=setup(t)
  const id=begin('ask')
  const a=await wait(id,'waiting_approval')
  assert.equal(a.canSteer,true)
  assert.equal(a.capabilities.userInput,false)
  assert.equal(requestList(store).length,1)
  assert.equal(blockingJob(store,space).id,a.jobId)
  assert.equal(snapshot(store).monitor.running[0].sessionId,id)
  assert.equal(requestInfo(store,a.requestId).operation,'pwd')
  assert.throws(()=>changeSession(store,{id,action:'close'}),/所有轮次/)
  const msg={id,text:'请加入 GitHub OAuth',mode:'steer',clientKey:'k1',expectedRun:a.runId}
  assert.throws(()=>sendMessage(store,{...msg,expectedRun:'foreign'}),/原轮次/)
  const steer=sendMessage(store,msg)
  assert.equal(sendMessage(store,msg).commandId,steer.commandId)
  assert.throws(()=>sendMessage(store,{...msg,text:'换内容'}),/标识/)
  const queued=sendMessage(store,{id,mode:'next',text:'检查异常处理',clientKey:'k2'})
  assert.equal(queued.queued,true)
  assert.equal(detail(id).queued,1)
  await until(()=>detail(id).turns[0].messages.some(m=>m.kind==='steer' && m.delivery==='accepted'))
  answerRequest(store,{id:a.requestId,decision:'allow'})
  assert.throws(()=>answerRequest(store,{id:a.requestId,decision:'allow'}))
  const final=await wait(id,'idle')
  assert.equal(final.nativeId,a.nativeId)
  assert.equal(blockingJob(store,space),undefined)
  assert.equal(final.turns.length,2)
  assert.notEqual(final.turns[0].runId,final.turns[1].runId)
  assert.equal(final.turns[0].requests[0].deliveryStatus,'resolved')
  assert.match(final.turns[0].messages.at(-1).body,/accept 请加入/)
  assert.equal(final.turns[1].messages.at(-1).body,'收到 检查异常处理')
  assert.equal(calls().filter(c=>c.method==='turn/steer').length,1)
  assert.equal(calls().filter(c=>c.method==='turn/start').at(-1).params.input[0].text,'检查异常处理')
  assert.ok(calls().some(c=>c.method==='thread/read' && c.params.threadId===a.nativeId))
  assert.ok(calls().some(c=>c.method==='thread/resume' && c.params.threadId===a.nativeId))
  assert.ok(final.turns[0].events.find(e=>e.type==='usage_updated'))
  assert.equal(store.job(a.jobId).result,'')
  assert.equal(perform(store,'job',{id:a.jobId}).sessionId,id)
  assert.equal(sessionDetail(store,{id,limit:1}).hasEarlier,true)
  changeSession(store,{id,action:'rename',title:'认证模块'})
  changeSession(store,{id,action:'close'})
  assert.throws(()=>sendMessage(store,{id,text:'新消息'}))
  assert.equal(sessionList(store,{status:'closed',agent:'codex'})[0].title,'认证模块')
  changeSession(store,{id,action:'resume'})
  changeSession(store,{id,action:'archive'})
  changeSession(store,{id,action:'clear'})
  assert.equal(store.one('SELECT count(*) n FROM session_messages').n,0)
  assert.equal(store.one('SELECT count(*) n FROM session_requests').n,0)
  assert.deepEqual(store.many('PRAGMA foreign_key_check'),[])
  assert.equal(store.job(a.jobId).status,'succeeded')
})
test('多客户端竞争 · 独立 CLI 进程最多一个决定，队列和查询使用结构化输出',async t=>{
  const {store,env,root,wait,calls}=setup(t)
  const node=fixtureClient(root,['codex'])
  const run=(args,input)=>{
    const c=spawnSync(node,[cli,...args],{input,encoding:'utf8',env,timeout:5000})
    assert.equal(c.status,0,c.stderr)
    return JSON.parse(c.stdout)
  }
  const {id}=run(['session','new','--space','api','--title','登录','--stdin'],'ask')
  const d=await wait(id,'waiting_approval')
  assert.equal(run(['sessions','--status','waiting_approval'])[0].id,id)
  assert.equal(run(['approvals'])[0].id,d.requestId)
  assert.equal(run(['approval','show',d.requestId]).workspace,'api')
  const racers=['allow','deny'].map(choice=>once(spawn(node,[cli,'approval',choice,d.requestId],{env,stdio:'ignore'}),'exit'))
  const results=await Promise.all(racers)
  assert.deepEqual(results.map(([code])=>code).sort(),[0,1])
  await wait(id,'idle')
  assert.equal(calls().filter(f=>f.result?.decision).length,1)
  assert.equal(run(['approvals','--history'])[0].id,d.requestId)
  assert.equal(run(['session','show',id]).turns[0].jobId,d.jobId)
  const send=['session','send',id,'--key','once','--send-mode','next','补充']
  assert.equal(run(send).kind,'prompt')
  assert.equal(run(send).duplicate,true)
  await wait(id,'idle')
  assert.equal(run(['session','archive',id]).status,'archived')
  assert.equal(run(['session','clear',id,'--local-only']).cleared,true)
  assert.equal(sessionList(store).length,0)
})
test('超时、撤回、取消后不可批准；用户问题只接受明确选项，拒绝输入不会授权',async t=>{
  const {store,begin,wait,calls}=setup(t)
  for (const text of ['short','revoked','input','ask']) {
    const id=begin(text)
    const d=await wait(id,['input','short'].includes(text)?'waiting_input':'waiting_approval')
    const rid=d.requestId
    if (text==='input') {
      assert.equal(d.capabilities.userInput,true)
      assert.throws(()=>answerRequest(store,{id:rid,decision:'allow'}))
      assert.throws(()=>answerRequest(store,{id:rid,decision:'answer',answers:['非法选项']}))
      answerRequest(store,{id:rid,decision:'answer',answers:['中文']})
    }
    if (text==='ask') {
      changeSession(store,{id,action:'interrupt'})
      assert.throws(()=>answerRequest(store,{id:rid,decision:'allow'}))
    }
    const done=await wait(id,'idle')
    assert.throws(()=>answerRequest(store,{id:rid,decision:'allow'}))
    if (text==='short') assert.equal(requestInfo(store,rid).status,'expired')
    if (text==='revoked') assert.equal(requestInfo(store,rid).status,'revoked')
    if (text==='input') assert.equal(done.turns[0].messages.at(-1).body,'中文')
    if (text==='ask') assert.equal(done.turns[0].status,'cancelled')
  }
  assert.equal(calls().filter(f=>f.result?.decision==='accept').length,0)
})
test('审批安全 · plan、超范围命令、敏感参数、虚假请求文本、执行者身份',async t=>{
  const {store,begin,wait,calls}=setup(t,'codex',{mode:'plan'})
  for (const text of ['ask','unsafe','file']) {
    const id=begin(text)
    const d=await wait(id,'waiting_approval')
    const a=requestInfo(store,d.requestId)
    assert.deepEqual(a.options,['deny'])
    assert.doesNotMatch(JSON.stringify(a),/HIDDEN_INPUT/)
    assert.throws(()=>answerRequest(store,{id:a.id,decision:'allow'}))
    process.env.SUPER_POKEMON_WORKER='1'
    try {
      assert.throws(()=>answerRequest(store,{id:a.id,decision:'deny'}),/无权/)
      assert.throws(()=>sendMessage(store,{id,text:'x'}),/无权/)
    } finally { delete process.env.SUPER_POKEMON_WORKER }
    answerRequest(store,{id:a.id,decision:'deny'})
    await wait(id,'idle')
  }
  const id=begin('fake')
  assert.match((await wait(id,'idle')).turns[0].messages.at(-1).body,/requestApproval/)
  assert.equal(requestList(store).length,0)
  assert.equal(requestList(store,{history:true}).length,3)
  assert.equal(calls().filter(f=>f.result?.decision==='decline').length,3)
})
test('文件审批 · 不允许越界、隐藏配置、链接和审批后替换目录；工作区策略变化失效',async t=>{
  const {store,space,begin,wait,root}=setup(t)
  const target={root:space.root,mode:'work'}
  for (const p of ['../escape','/outside/file','./.git/config','.env','.ssh/id_rsa','.codex/config.toml']) {
    assert.deepEqual(requestDetail(target,{type:'file',paths:[p]}).options,['deny'],p)
  }
  const file=requestDetail(target,{type:'file',paths:['src/test.js']})
  assert.equal(allowDecision(target,file,'allow'),true)
  symlinkSync(root,join(space.root,'src'))
  assert.equal(allowDecision(target,file,'allow'),false)
  const id=begin('file')
  const d=await wait(id,'waiting_approval')
  assert.deepEqual(requestInfo(store,d.requestId).options,['allow','deny'])
  store.run("UPDATE spaces SET mode='plan' WHERE id='api'")
  assert.equal(requestInfo(store,d.requestId).valid,false)
  assert.throws(()=>answerRequest(store,{id:d.requestId,decision:'allow'}),/改变/)
  store.run("UPDATE spaces SET mode='work' WHERE id='api'")
  answerRequest(store,{id:d.requestId,decision:'deny'})
  await wait(id,'idle')
})
test('原生历史不存在时拒绝替代；只保存可见回答，不生成记忆或对外提示',async t=>{
  const {store,begin,wait,calls,mark}=setup(t)
  const id=begin('clean')
  const d=await wait(id,'idle')
  assert.doesNotMatch(JSON.stringify(d),/HIDDEN_RATIONALE|never-log/)
  assert.equal(store.one('SELECT count(*) n FROM notes').n,0)
  assert.doesNotMatch(JSON.stringify(snapshot(store).events),/SUPER_POKEMON_NOTE|visible/)
  mark('missing')
  sendMessage(store,{id,text:'原生历史已丢失'})
  const failed=await wait(id,'failed')
  assert.match(failed.error,/原 Codex 线程/)
  assert.equal(failed.nativeId,d.nativeId)
  assert.equal(calls().filter(c=>c.method==='turn/start').length,1)
  assert.equal(calls().filter(c=>c.method==='thread/start').length,1)
})
test('原生进程异常退出、非法协议、CLI 版本或沙箱不符时不重放，回收已停止的进程组',async t=>{
  const {store,begin,wait,space,mark,calls}=setup(t)
  for (const text of ['exit','crash','bad']) {
    await wait(begin(text),'failed')
    assert.equal(blockingJob(store,space),undefined)
  }
  mark('network')
  const first=await wait(begin('unused'),'failed')
  assert.equal(first.canResume,false)
  assert.match(first.reason,/请新建/)
  assert.throws(()=>changeSession(store,{id:first.id,action:'resume'}),/原生会话/)
  assert.equal(changeSession(store,{id:first.id,action:'archive'}).canResume,false)
  mark('incompatible')
  await wait(begin('unused'),'failed')
  assert.equal(calls().filter(c=>c.method==='turn/start').length,3)
})
for (const agent of ['dsh','generic','claude']) test(agent+' · 无 steer 自动排队，原生权限一次答复，按能力选择 resume 或 load',async t=>{
  const {store,begin,wait,detail,calls}=setup(t,agent)
  const id=begin('ask')
  const d=await wait(id,'waiting_approval')
  assert.equal(d.canSteer,false)
  assert.equal(d.capabilities.historyReplay,agent==='generic')
  assert.throws(()=>sendMessage(store,{id,mode:'steer',text:'错误方式'}))
  assert.equal(sendMessage(store,{id,text:'追问'}).kind,'prompt')
  assert.equal(detail(id).queued,1)
  assert.deepEqual(requestInfo(store,d.requestId).options,['allow','deny'])
  answerRequest(store,{id:d.requestId,decision:'allow'})
  const end=await wait(id,'idle')
  assert.equal(end.turns.length,2)
  assert.equal(end.nativeId,d.nativeId)
  assert.doesNotMatch(JSON.stringify(end),/HIDDEN_INPUT|HIDDEN_RATIONALE|replayed history/)
  if (agent==='claude') {
    assert.equal(calls().filter(f=>f.type==='control_response' && f.response.response.behavior==='allow').length,1)
  } else {
    assert.equal(calls().filter(f=>f.method===(agent==='generic'?'session/load':'session/resume')).length,1)
    assert.equal(calls().filter(f=>f.result?.outcome?.optionId==='once').length,1)
    assert.equal(calls().filter(f=>f.method==='session/close').length,agent==='dsh'?2:0)
  }
})
test('ACP · 未协商恢复、协议版本未知时不发送 prompt',async t=>{
  const {begin,wait,calls,mark}=setup(t,'generic')
  mark('none')
  assert.match((await wait(begin('not sent'),'failed')).error,/未声明/)
  mark('unknown')
  assert.match((await wait(begin('not sent'),'failed')).error,/ACP 版本/)
  assert.equal(calls().filter(f=>f.method==='session/prompt').length,0)
})
test('Pi · steer / follow_up 区分，extension_ui_request 仅提问，confirm 取消',async t=>{
  const {store,begin,wait,calls}=setup(t,'pi')
  const id=begin('hang')
  const d=await wait(id,'running')
  assert.equal(d.capabilities.approvals,false)
  sendMessage(store,{id,text:'立即',mode:'steer'})
  sendMessage(store,{id,text:'后续',mode:'follow_up'})
  await wait(id,'idle')
  assert.deepEqual(calls().slice(-2).map(c=>c.type),['steer','follow_up'])
  sendMessage(store,{id,text:'ask'})
  const q=await wait(id,'waiting_input')
  assert.equal(q.nativeId,d.nativeId)
  answerRequest(store,{id:q.requestId,decision:'answer',answers:['否']})
  assert.equal((await wait(id,'idle')).turns.at(-1).messages.at(-1).body,'否')
  sendMessage(store,{id,text:'confirm'})
  assert.equal((await wait(id,'idle')).turns.at(-1).messages.at(-1).body,'取消')
  assert.equal(requestList(store,{history:true}).length,1)
})
test('直连组合和文本模式不冒充会话；版本覆盖无原生协议只能单次执行',t=>{
  const {store,local}=setup(t,'codex',{auto:false})
  for (const [i,target] of [{ssh:'my-alias'},{container:'box'},{ssh:'my-alias',container:'box'},{output:'text'}].entries()) {
    const s=local('s'+i,target)
    assert.throws(()=>newSession(store,{space:s.id}),/单次/)
  }
  assert.equal(sessionOptions(store,'api').find(a=>a.agent==='qoder').available,false)
  saveConfig(store,{agents:{codex:{bin:'codex',args:[]}}})
  assert.throws(()=>newSession(store,{space:'api'}),/ACP/)
})
test('旧数据库迁移 · v5 外部 sessions 保留、锁冲突回滚，已派发本地任务不重放',t=>{
  const {store,home,begin,detail}=setup(t,'codex',{auto:false})
  asV5(store)
  store.run("INSERT INTO sessions VALUES('external',4,'busy','api',?)",Date.now())
  const release=acquire(store)
  try { assert.throws(()=>new Store(home),/后台/) } finally { release() }
  assert.equal(store.one('PRAGMA user_version').user_version,5)
  const peer=new Store(home)
  try {
    assert.equal(peer.one('PRAGMA user_version').user_version,6)
    assert.equal(peer.one('SELECT id FROM sessions').id,'external')
    assert.equal(sessionList(peer).length,0)
    assert.deepEqual(peer.many('PRAGMA foreign_key_check'),[])
    const id=begin('pending')
    const job=claim(peer)
    peer.run("UPDATE job_dispatch SET dispatched=?,connection='sent' WHERE job=?",Date.now(),job.id)
    recover(peer)
    assert.equal(detail(id).status,'disconnected')
    assert.throws(()=>sendMessage(peer,{id,text:'不要重放'}))
    verify(peer,job.id,{stopped:true})
    assert.equal(detail(id).status,'failed')
    assert.throws(()=>changeSession(peer,{id,action:'resume'}),/没有已核实/)
  } finally {peer.close()}
})

test('创建与发送幂等，排队上限内保持原顺序，当前审批不会被翻页挤掉',async t=>{
  const {store,wait,detail}=setup(t)
  const data={space:'api',clientKey:'client-1',text:'ask'}
  const {id}=newSession(store,data)
  assert.equal(newSession(store,data).id,id)
  assert.throws(()=>newSession(store,{...data,text:'另一个问题'}),/标识/)
  const d=await wait(id,'waiting_approval')
  for (let i=1;i<=32;i++) sendMessage(store,{id,text:'追问 '+i,mode:'next',clientKey:'key'+i})
  assert.throws(()=>sendMessage(store,{id,text:'太多了',mode:'next'}),/已有 32/)
  assert.throws(()=>sendMessage(store,{id,text:'追问 1',mode:'steer',clientKey:'key1'}),/发送方式/)
  const a=detail(id)
  assert.equal(a.turns.length,33)
  assert.equal(a.turns[0].requests[0].id,d.requestId)
  assert.equal(a.turns.at(-1).messages[0].body,'追问 32')
  assert.equal(sessionDetail(store,{id,before:25,limit:5}).turns[0].position,20)
  store.set('paused',true)
  answerRequest(store,{id:d.requestId,decision:'deny'})
  await wait(id,'queued')
  const first=detail(id)
  assert.equal(first.jobId,a.turns[1].jobId)
  changeSession(store,{id,action:'interrupt',expectedTurn:first.turnId})
  assert.throws(()=>changeSession(store,{id,action:'interrupt',expectedTurn:first.turnId}),/本轮已结束/)
  assert.equal(detail(id).jobId,a.turns[2].jobId)
})

test('流式可见文本仅保留安全预览，完成后清除，列表和事件不含对话',async t=>{
  const {store,begin,detail,wait}=setup(t)
  const id=begin('stream')
  const active=await until(()=>{const d=detail(id);return d.turns[0].preview && d})
  assert.match(active.turns[0].preview,/正在生成/)
  assert.doesNotMatch(JSON.stringify(active),/HIDDEN_RATIONALE|to-hide|sk-this/)
  assert.doesNotMatch(JSON.stringify(snapshot(store).managedSessions),/正在生成/)
  const done=await wait(id,'idle')
  assert.equal(done.turns[0].preview,null)
  assert.equal(done.turns[0].messages.at(-1).body,'正在生成的回答')
  assert.equal(done.turns[0].events.filter(e=>e.type==='message_delta').length,1)
})

test('工具范围冲突、附加参数、隐藏配置和登录 Shell 只允许拒绝，问题不会被静默截断',t=>{
  const {space}=setup(t,'codex',{auto:false})
  for (const [name,input] of [
    ['Write',{file_path:'a',path:'../b'}],['Write',{path:'a',cwd:'/etc'}],['Edit',{path:'a',target:'b'}],
    ['Shell',{cmd:'pwd',cwd:null}],['Shell',{cmd:'pwd',command:'rm -rf x'}],['Shell',{cmd:'pwd',run_in_background:true}],
    ['Shell',{cmd:"/bin/zsh -lc 'pwd'"}],['Shell',{cmd:'pwd && ls'}],
  ]) assert.deepEqual(toolRequest(space,{name,input}).options,['deny'],JSON.stringify(input))
  const long='在这种情况下应该'.repeat(60)+'允许吗？'
  assert.equal(questionDetail([{question:long}]).questions[0].question,long)
  assert.throws(()=>questionDetail([{question:'请输入密码',isSecret:true}]))
  assert.throws(()=>questionDetail([{question:'Bearer hide-me'}]))
})
test('ACP 工具开始和请求间冲突不给权限，等待中换参数撤回，陈旧批准失效',async t=>{
  const {store,begin,wait,calls}=setup(t,'generic')
  const id=begin('conflict')
  const a=await wait(id,'waiting_approval')
  assert.deepEqual(requestInfo(store,a.requestId).options,['deny'])
  answerRequest(store,{id:a.requestId,decision:'deny'})
  await wait(id,'idle')
  const changed=begin('changed')
  const b=await wait(changed,'waiting_approval')
  const done=await wait(changed,'failed')
  assert.equal(done.turns[0].requests[0].status,'revoked')
  assert.throws(()=>answerRequest(store,{id:b.requestId,decision:'allow'}))
  assert.equal(calls().filter(f=>f.result?.outcome?.optionId==='once').length,0)
})

test('ACP 只有实际上报使用量后才确认用量能力',async t=>{
  const {store,begin,wait}=setup(t,'dsh')
  const id=begin('plain')
  const first=await wait(id,'idle')
  assert.equal(first.capabilities.usage,false)
  sendMessage(store,{id,text:'usage'})
  const second=await wait(id,'idle')
  assert.equal(second.capabilities.usage,true)
  assert.equal(second.turns[1].events.find(e=>e.type==='usage_updated')?.metadata.contextTokens,238)
})

test('Codex · 原生审批已超时不续期，网络、目录、终端输入和脚本不能扩大授权',async t=>{
  const {store,begin,wait,calls}=setup(t)
  const old=begin('old')
  const result=await wait(old,'idle')
  const expired=result.turns[0].requests[0]
  assert.equal(expired.status,'expired')
  assert.equal(expired.valid,false)
  assert.equal(expired.expiresAt-expired.createdAt,300000)
  assert.throws(()=>answerRequest(store,{id:expired.id,decision:'allow'}))
  for (const [text,kind,title] of [['access','directory','assets'],['net','network','https'],
    ['unsafe','command','npm run migrate'],['stdin','command','终端输入']]) {
    const id=begin(text)
    const {requestId}=await wait(id,'waiting_approval')
    const a=requestInfo(store,requestId)
    assert.equal(a.type,kind)
    assert.ok(a.operation.includes(title),a.operation)
    assert.doesNotMatch(JSON.stringify(a),/HIDDEN_INPUT|--token/)
    assert.deepEqual(a.options,['deny'])
    assert.throws(()=>answerRequest(store,{id:requestId,decision:'allow'}))
    answerRequest(store,{id:requestId,decision:'deny'})
    await wait(id,'idle')
  }
  assert.equal(calls().filter(c=>c.result?.decision==='accept').length,0)
  assert.equal(calls().filter(c=>c.result?.decision==='decline').length,4)
  assert.deepEqual(calls().find(c=>c.result?.permissions)?.result,{permissions:{},scope:'turn'})
})

test('等待审批时同名文件被替换，即使立即决定也不会放行；无答复时主动撤回',async t=>{
  const {store,space,begin,wait,calls}=setup(t)
  const path=join(space.root,'app.js')
  writeFileSync(path,'old')
  for (const decide of [true,false]) {
    const id=begin('file')
    const pending=await wait(id,'waiting_approval')
    renameSync(path,path+'.prior-'+decide)
    writeFileSync(path,'new')
    if (decide) answerRequest(store,{id:pending.requestId,decision:'allow'})
    const done=await wait(id,'failed')
    assert.match(done.error,/文件/)
    const a=done.turns[0].requests[0]
    assert.equal(a.valid,false)
    assert.equal(a.deliveryStatus,decide?'rejected':'withdrawn')
    assert.throws(()=>answerRequest(store,{id:a.id,decision:'allow'}))
    assert.equal(calls().filter(c=>c.result?.decision==='accept').length,0)
  }
})

test('CLI · 管道输入限长、严格 UTF-8，配置损坏仍可查询和停止，不能发送或审批',async t=>{
  const {store,env,root,home,begin,wait,calls}=setup(t)
  const node=fixtureClient(root,['codex'])
  const run=(args,input)=>spawnSync(node,[cli,...args],{input,encoding:'utf8',env,timeout:5000})
  const add=['session','new','--space','api','--stdin']
  assert.match(run(add,Buffer.alloc(48001,65)).stderr,/过长/)
  assert.match(run(add,Buffer.from([0xc0,0xaf])).stderr,/UTF-8/)
  assert.equal(sessionList(store).length,0)
  const id=begin('ask')
  const {requestId}=await wait(id,'waiting_approval')
  writeFileSync(join(home,'config.json'),'{')
  const show=args=>{
    const out=run(args)
    assert.equal(out.status,0,out.stderr)
    return JSON.parse(out.stdout)
  }
  assert.match(show(['session','show',id]).reason,/配置无效/)
  assert.equal(show(['sessions'])[0].canSend,false)
  assert.equal(show(['approval','show',requestId]).valid,false)
  assert.equal(run(['approval','allow',requestId]).status,1)
  assert.equal(run(['session','send',id,'不用执行']).status,1)
  show(['session','interrupt',id])
  await until(()=>store.one('SELECT status FROM jobs ORDER BY id DESC LIMIT 1').status!=='running')
  assert.ok(!calls().some(f=>f.result?.decision==='accept'))
})

test('用户消息、问题和会话标题拒绝显式凭据，失败创建不落库',t=>{
  const {store,begin}=setup(t,'codex',{auto:false})
  for (const text of ['用户密码：HIDDEN_INPUT','API 密钥 = "HIDDEN_INPUT"','{"访问令牌":"HIDDEN_INPUT"}',
    'Authorization: Bearer HIDDEN_INPUT','api_key=HIDDEN_INPUT','https://demo:HIDDEN_INPUT@localhost']) {
    assert.throws(()=>begin(text),/凭据/)
    assert.throws(()=>newSession(store,{space:'api',title:text}),/凭据/)
    assert.throws(()=>questionDetail([{question:text}]),/无法安全/)
  }
  assert.throws(()=>begin('broken\ud800'),/请输入/)
  assert.equal(sessionList(store).length,0)
  assert.equal(store.one('SELECT count(*) n FROM session_messages').n,0)
})

test('本机后台在审批期间退出 · 原请求不可接管，核实停止后用原生历史继续',async t=>{
  const {store,root,space,env,start,begin,wait,calls,detail}=setup(t,'codex',{auto:false})
  const node=fixtureClient(root,['codex'])
  const id=begin('ask')
  const previous=spawn(node,[cli,'start','--headless'],{env,stdio:'ignore'})
  const exit=once(previous,'exit')
  try {
    const pending=await wait(id,'waiting_approval',10000)
    const child=Number(readFileSync(join(space.root,'test-child'),'utf8'))
    assert.ok(Number.isSafeInteger(child) && child>1)
    previous.kill('SIGKILL')
    await exit
    const next=start()
    assert.ok(next)
    const held=await wait(id,'disconnected')
    assert.equal(held.nativeId,pending.nativeId)
    assert.equal(held.canSend,false)
    assert.equal(store.job(pending.jobId).status,'unverified')
    assert.equal(blockingJob(store,space).id,pending.jobId)
    assert.equal(requestInfo(store,pending.requestId).status,'revoked')
    assert.throws(()=>answerRequest(store,{id:pending.requestId,decision:'allow'}))
    assert.throws(()=>changeSession(store,{id,action:'resume'}))
    await until(()=>{
      try { process.kill(child,0); return false } catch (error) { return error.code==='ESRCH' }
    },5000)
    verify(store,pending.jobId,{stopped:true,reason:'已核实测试进程退出'})
    assert.equal(detail(id).status,'failed')
    changeSession(store,{id,action:'resume'})
    sendMessage(store,{id,text:'继续检查原任务'})
    const finished=await wait(id,'idle')
    assert.equal(finished.nativeId,pending.nativeId)
    assert.equal(finished.turns[0].status,'interrupted')
    assert.equal(finished.turns[1].status,'succeeded')
    assert.equal(calls().filter(f=>f.method==='thread/resume').length,1)
    assert.equal(calls().filter(f=>f.method==='turn/start').length,2)
    assert.ok(!calls().some(f=>f.result?.decision))
  } finally {
    if (previous.exitCode===null && previous.signalCode===null) previous.kill('SIGKILL')
    await exit
  }
})

test('长会话 · 跨过大量取消项仍能核对活跃请求，跳出窗口后只刷新旧轮的终态',async t=>{
  const {store,begin,wait,detail}=setup(t)
  const id=begin('ask')
  const pending=await wait(id,'waiting_approval')
  for (let i=0;i<40;i++) {
    const {jobId}=sendMessage(store,{id,text:'取消 '+i,mode:'next'})
    perform(store,'cancel',{id:jobId})
  }
  const next=sendMessage(store,{id,text:'下一轮',mode:'next'})
  const page=detail(id)
  assert.equal(page.turns.length,13)
  assert.equal(page.turns[0].requests[0].id,pending.requestId)
  assert.ok(page.turns[0].requests[0].valid)
  assert.equal(page.turns.at(-1).jobId,next.jobId)
  assert.equal(page.beforePosition,31)
  assert.equal(page.hasEarlier,true)
  const middle=sessionDetail(store,{id,before:page.beforePosition,limit:29})
  assert.equal(middle.turns[0].position,2)
  assert.equal(middle.turns.at(-1).position,30)
  assert.ok(middle.turns.every(t=>t.status==='cancelled'))
  answerRequest(store,{id:pending.requestId,decision:'deny'})
  await wait(id,'idle')
  assert.equal(detail(id).turns[0].position,31)
  const last=sessionDetail(store,{id,watch:[1]})
  assert.equal(last.turns[0].status,'succeeded')
  assert.equal(last.turns[0].requests[0].valid,false)
  assert.equal(last.turns.at(-1).messages[0].body,'下一轮')
  assert.throws(()=>sessionDetail(store,{id,watch:[-1]}),/刷新/)
})
