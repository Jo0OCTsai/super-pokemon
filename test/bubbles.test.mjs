import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { fixture } from './fixture.mjs'
import { root } from '../src/common.mjs'
import { Store } from '../src/store.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { receive, sessionEvent } from '../src/events.mjs'
import { submit, approve, claim, settle } from '../src/jobs.mjs'
import { ExecutionTimeout } from '../src/execution.mjs'
import { bubbleGenerator, BubbleGenerator, bubblePrompt, bubbleTones, parseBubbleLines, petBubbles, previewBubbles } from '../src/bubbles.mjs'

const enabled = { enabled:true, tone:'warm', agent:'codex', packs:{} }
const withLines = lines => ({...enabled, packs:{warm:{ agent:'codex', lines }}})
const lines = Object.fromEntries(previewBubbles({tone:'brief'}).map(({key,text})=>[key,text.split('\n')[1]]))
const reply = JSON.stringify(lines)

test('智能气泡默认关闭，旧库不写入默认值，保存后重启生效，损坏的偏好不影响工作台',t=>{
  const {store,home}=fixture(t)
  const initial=snapshot(store)
  assert.deepEqual(initial.smartBubbles,{...enabled,enabled:false})
  assert.equal(initial.bubble,null)
  assert.equal(store.get('smartBubbles'),null)
  for (const bad of [{enabled:1},{tone:'constructor'},{tone:'我的任务'},{agent:'fake'},{packs:null},withLines({...lines,extra:'未知字段'})]) {
    assert.throws(()=>perform(store,'smartBubbles',{...enabled,...bad}),/气泡|语气/)
  }
  const options=withLines(lines)
  perform(store,'smartBubbles',{...options,body:'不应写入偏好'})
  const next=new Store(home)
  try {
    const {smartBubbles,bubble}=snapshot(next)
    assert.deepEqual(smartBubbles,options)
    assert.equal(bubble.touch,'我在呢\n'+lines.idle)
    assert.equal('text' in bubble,false)
    assert.deepEqual(next.many('SELECT key FROM settings').map(r=>r.key),['smartBubbles'])
    assert.deepEqual(JSON.parse(readFileSync(join(home,'config.json'))),store.config)
  } finally { next.close() }
  store.set('smartBubbles',withLines({...lines,idle:'地址 /tmp/test'}))
  assert.deepEqual(snapshot(store).smartBubbles,initial.smartBubbles)
  assert.equal(snapshot(store).bubble,null)
})

test('内置语气覆盖完整场景，预览、显示和二次保存执行同一套文案约束',t=>{
  const {store}=fixture(t)
  for (const tone of Object.keys(bubbleTones)) {
    const examples=perform(store,'previewBubbles',{tone})
    assert.equal(examples.length,10)
    for (const {text} of examples) {
      assert.equal(text.split('\n').length,2)
      assert.ok(text.split('\n').every(line=>Array.from(line).length<=11))
    }
    const model=Object.fromEntries(examples.map(({key,text})=>[key,text.split('\n')[1]]))
    assert.deepEqual(parseBubbleLines(JSON.stringify(model)),model)
  }
  assert.deepEqual(parseBubbleLines(' ```json\n'+reply+'\n``` '),lines)
  assert.deepEqual(perform(store,'previewBubbles',{...enabled,lines}),previewBubbles({tone:'brief'}))
  for(const bad of [null,[],{},'更多说明'+reply,reply+' 结束',' '.repeat(2049)+reply,reply.slice(0,-1),
    reply.replace('{','{"idle":"错误","extra":null,'), reply.replace('{','{"idle":"多余字段",'),
    reply.replace('idle','invalid'),JSON.stringify({...lines,extra:'越界'})]) {
    assert.throws(()=>parseBubbleLines(bad),/气泡文案/)
  }
  for (const bad of [null,1,[],{},'', '好', '！！', '哎呀\n继续','请\u202e查看','\u0000文字','<b>文本</b>','打开 https://test',
    '输入验证码','已完成','已批准任务','token=keep-private','字'.repeat(12)]) {
    const modified={...lines,error:bad}
    assert.throws(()=>parseBubbleLines(JSON.stringify(modified)),/气泡文案/)
    assert.throws(()=>perform(store,'smartBubbles',withLines(modified)),/气泡文案/)
  }
  assert.equal(store.get('smartBubbles'),null)
})

test('会话、消息与任务只影响状态文案，不传标题、正文、路径、来源、执行结果或笔记',t=>{
  const {store,local}=fixture(t)
  const api=local('privateproject',{label:'不公开的服务'})
  const strategy=store.get('harness.project.privateproject')
  perform(store,'smartBubbles',withLines(lines))
  const bubble=()=>{
    const value=snapshot(store).bubble
    assert.doesNotMatch(JSON.stringify(value),/private|secret|不公开|项目资料|路径|执行内容|session-|标题|用户正文|外部服务/i)
    return value
  }
  const session={id:'session-private',header:{cwd:api.root}}
  const send=(seq,type,data)=>sessionEvent(store,session,{seq,type,data})
  send(1,'turn/start')
  assert.equal(bubble().hover,'会话进行中\n'+lines.busy)
  send(2,'approval/asked',{text:'不公开'})
  assert.equal(bubble().text,'会话等你回应\n'+lines.attention)
  send(3,'approval/decided')
  assert.equal(bubble().text,undefined)
  send(4,'turn/end',{reason:{kind:'completed'}})
  assert.equal(bubble().text,'会话已完成\n'+lines.success)
  const event=receive(store,'privatesource',{key:'private',title:'标题',body:'用户正文'})
  assert.equal(bubble().id,event.event)
  assert.equal(bubble().text,'收到新消息\n'+lines.message)
  const job=receive(store,'feishu',{key:'private',title:'项目资料',task:{space:api.id,prompt:'执行内容'}})
  assert.equal(bubble().text,'1 个任务待确认\n'+lines.proposal)
  assert.equal(bubble().hover,bubble().text)
  assert.equal(bubble().target,'proposed')
  assert.equal(store.job(job.id).status,'proposed')
  approve(store,job.id)
  assert.equal(bubble().hover,'1 项工作排队中\n'+lines.queued)
  assert.equal(bubble().target,'monitor')
  perform(store,'paused',{on:true})
  assert.equal(bubble().touch,'分发已暂停\n'+lines.queued)
  perform(store,'paused',{on:false})
  claim(store)
  assert.equal(bubble().touch,'1 项工作进行中\n'+lines.busy)
  settle(store,job.id,'succeeded','执行内容，不公开')
  assert.equal(bubble().target,'latest')
  assert.equal(bubble().text,'结果已返回\n'+lines.success)
  assert.equal(snapshot(store).jobs.length,1)
  for(const action of ['quiet','hidden']) {
    perform(store,action,{on:true})
    assert.equal(snapshot(store).bubble,null)
    assert.ok(snapshot(store).unread)
    perform(store,action,{on:false})
    assert.ok(bubble().text)
  }
  perform(store,'seen',{id:'all'})
  assert.equal(bubble().text,undefined)
  assert.deepEqual(store.get('harness.project.privateproject'),strategy)
  assert.deepEqual(store.many('SELECT key FROM settings').map(r=>r.key).sort(),
    ['harness.project.privateproject','hidden','paused','quiet','smartBubbles'])
})

test('模型仅获取固定场景和语气，内置分析进程限时运行并清理临时目录，不自动保存',async t=>{
  const {store,local,home}=fixture(t)
  local('private-api',{label:'私有服务',summary:'私有介绍'})
  submit(store,{space:'private-api',prompt:'不发送的正文'})
  perform(store,'nickname',{name:'私人昵称'})
  const start=store.version()
  const calls=[]
  const generator=new BubbleGenerator(store,async (spec,options)=>{
    calls.push({spec,options,exists:existsSync(spec.cwd),transaction:store.db.isTransaction})
    return reply
  })
  const data={...enabled,request:'demo',prompt:'不发送的正文',event:{body:'用户正文'},name:'私人昵称'}
  const result=await generator.generate(data)
  assert.deepEqual(result,lines)
  assert.equal(calls.length,1)
  const {spec,options,exists,transaction}=calls[0]
  assert.equal(transaction,false)
  assert.ok(exists && !existsSync(spec.cwd))
  assert.equal(spec.input,bubblePrompt(enabled.tone))
  assert.doesNotMatch(spec.input,/private|私有|私人|用户正文|不发送的正文|\//)
  assert.deepEqual(Object.keys(JSON.parse(spec.input.split('\n').at(-1))),Object.keys(lines))
  assert.ok(spec.args.includes('read-only'))
  assert.equal(spec.env.SUPER_POKEMON_WORKER,'1')
  assert.equal(options.timeoutMs,30000)
  assert.equal(store.version(),start)
  assert.equal(store.get('smartBubbles'),null)
  writeFileSync(join(home,'config.json'),JSON.stringify({timeoutSeconds:2}))
  await generator.generate(data)
  assert.equal(calls[1].options.timeoutMs,2000)
  writeFileSync(join(home,'config.json'),JSON.stringify({agents:{codex:{bin:'fake',args:[]}}}))
  await assert.rejects(generator.generate(data),/无法生成/)
  await assert.rejects(generator.generate({...data,agent:'custom'}),/内置 Agent/)
  await assert.rejects(generator.generate({...data,tone:'恶意内容'}),/语气/)
  assert.equal(calls.length,2)
})

test('重复请求、迟到结果、关闭、超时或无效输出均不覆盖之前的气泡或写入事件',async t=>{
  const {store}=fixture(t)
  perform(store,'smartBubbles',withLines(lines))
  let release,signal,dir
  const generator=new BubbleGenerator(store,(spec,options)=>new Promise(resolve=>{
    signal=options.signal
    dir=spec.cwd
    release=()=>resolve(reply)
  }))
  const current={...enabled,request:'a'}
  const first=generator.generate(current)
  await assert.rejects(generator.generate({...current,request:'b'}),/正在生成/)
  generator.cancel('b')
  assert.equal(signal.aborted,false)
  generator.cancel('a')
  assert.equal(signal.aborted,true)
  release()
  await assert.rejects(first,/取消/)
  assert.equal(existsSync(dir),false)
  const second=generator.generate(current)
  const close=generator.close()
  assert.equal(signal.aborted,true)
  release()
  await Promise.all([assert.rejects(second,/取消/),close])
  assert.equal(existsSync(dir),false)
  for(const [response,reason] of [[new ExecutionTimeout('private path'),/超时/],[new Error('secret text'),/无法生成/],['raw output',/气泡文案/]]) {
    const failed=new BubbleGenerator(store,async spec=>{
      dir=spec.cwd
      if (response instanceof Error) throw response
      return response
    })
    await assert.rejects(failed.generate(current),error=>{
      assert.doesNotMatch(error.message,/private|secret|raw output/)
      return reason.test(error.message)
    })
    assert.equal(existsSync(dir),false)
  }
  assert.deepEqual(store.get('smartBubbles'),withLines(lines))
  for (const name of ['jobs','notes','events','plans','execution_records'])
    assert.equal(store.one('SELECT count(*) n FROM '+name).n,0)
})

test('演示使用离线文案，点击、预览、保存、事件及重复快照均不启动程序',async t=>{
  const {store}=fixture(t)
  store.demo=true
  let calls=0
  bubbleGenerator(store).run=async()=>{ calls++; return reply }
  const data={...enabled,request:'demo'}
  const task=perform(store,'generateBubbles',data)
  perform(store,'cancelBubbles',{request:'demo'})
  await assert.rejects(task,/取消/)
  const result=await perform(store,'generateBubbles',data)
  assert.equal(snapshot(store).smartBubbles.enabled,false)
  perform(store,'previewBubbles',{...data,lines:result})
  perform(store,'smartBubbles',withLines(result))
  perform(store,'touch')
  receive(store,'feishu',{key:'test',title:'消息正文'})
  assert.equal(snapshot(store).bubble.text,'收到新消息\n'+result.message)
  assert.equal(snapshot(store).jobs.length,0)
  assert.equal(calls,0)
})

test('气泡区分异常来源、合并任务数量，未知事件或旧记录使用通用提示',()=>{
  const display=(kind,source)=>petBubbles(enabled,{
    events:[{id:8,kind,source,seen:0,body:'不应显示',title:'不应显示'}],
    counts:{proposed:1500},sessions:[],monitor:{running:[],queued:[]},
  })
  assert.match(display('error','planner').text,/分工未完成/)
  assert.match(display('error','dsh').text,/会话未完成/)
  assert.match(display('error','system').text,/值守遇到问题/)
  assert.match(display('error','agent').text,/任务未完成/)
  assert.match(display('note','dsh').text,/笔记待审核/)
  assert.match(display('proposal','feishu').text,/99\+ 个任务待确认/)
  assert.equal(display('info','agent').text,'任务已取消')
  assert.equal(display('info','dsh').text,'会话已停止')
  assert.equal(display('constructor','unknown').text,'工作台有新动态')
})

test('桌宠沿用通知时限，更新语气不重播，已读、静音和隐藏清除气泡，互动不发起 RPC',()=>{
  let visible=false, timer
  const sprite={dataset:{}}, badge={}, messages=[]
  const speech={firstChild:{},classList:{toggle:(_,on)=>{visible=on},contains:()=>visible}}
  const window={webkit:{messageHandlers:{superPokemon:{postMessage:msg=>messages.push(msg)}}}}
  runInNewContext(readFileSync(join(root,'web/pet.js'),'utf8'),{
    window, document:{querySelector:()=>sprite,getElementById:id=>id==='badge'?badge:speech},
    SuperPokemonArt:{avatar:(host,skin,mood)=>{host.dataset.mood=mood}},
    setTimeout:(fn,ms)=>timer={fn,ms},clearTimeout:()=>{timer=null},
  })
  const state={now:Date.now(),unread:1,mood:'idle',hoverText:'有任务排队中',touchText:'我在呢'}
  const event={id:2,created:Date.now(),kind:'message',text:'收到新消息\n请查收'}
  const send=(latest,edit={})=>window.receive({type:'state',state:{...state,latest,...edit}})
  send(event)
  assert.equal(speech.firstChild.textContent,event.text)
  assert.equal(visible,true)
  assert.equal(sprite.dataset.mood,'waiting')
  assert.equal(messages.at(-1).data.tip,false)
  assert.equal(timer.ms,8500)
  const first=timer
  window.receive({type:'hover',on:true})
  assert.equal(speech.firstChild.textContent,event.text)
  send({...event,text:'收到新消息\n点开看看'})
  assert.equal(speech.firstChild.textContent,'收到新消息\n点开看看')
  assert.equal(timer,first)
  send({...event,text:undefined})
  assert.equal(speech.firstChild.textContent,'收到新消息')
  assert.equal(timer,first)
  send({...event,id:1})
  assert.equal(visible,false)
  send(event)
  assert.equal(visible,false)
  for(const edit of [{quiet:Date.now()+60000},{hidden:true}]) {
    event.id++
    send(event,edit)
    window.receive({type:'hover',on:true})
    window.receive({type:'touch'})
    assert.equal(visible,false)
    assert.equal(badge.textContent,'')
    send(event)
    assert.equal(visible,false)
  }
  window.receive({type:'hover',on:true})
  assert.equal(speech.firstChild.textContent,state.hoverText)
  assert.equal(messages.at(-1).data.tip,true)
  window.receive({type:'touch'})
  assert.equal(speech.firstChild.textContent,state.touchText)
  timer.fn()
  assert.equal(visible,false)
  send({...event,id:12,created:Date.now()-31000})
  assert.equal(visible,false)
  send({...event,id:13})
  assert.equal(visible,true)
  send(undefined,{unread:0})
  assert.equal(visible,false)
  assert.ok(messages.every(m=>m.action==='bubble' && typeof m.data.on==='boolean' && typeof m.data.tip==='boolean' && Object.keys(m.data).length===2))
  const task={taskTips:true,hasProject:true,counts:{running:0,proposed:0}}
  send(undefined,task)
  assert.equal(speech.firstChild.textContent,'首个项目已准备好')
  send(undefined,{...task,counts:{proposed:1}})
  assert.equal(speech.firstChild.textContent,'任务等待确认')
  send(undefined,{...task,counts:{running:1}})
  assert.equal(speech.firstChild.textContent,'任务正在处理')
  send(undefined,{...task,taskTips:false})
  assert.equal(visible,false)
  send({...event,id:14,kind:'success',hasCandidate:true},task)
  assert.equal(speech.firstChild.textContent,'结果就绪，有知识待审核')
  assert.ok(messages.every(m=>m.action==='bubble'))
  send(undefined,{toolTips:true})
  window.receive({type:'toolTip',phase:'waiting',account:'sensitive',url:'private'})
  assert.equal(speech.firstChild.textContent,'请在浏览器登录')
  assert.deepEqual({...messages.at(-1).data},{on:true,tip:true,tool:true})
  send(undefined,{toolTips:false})
  assert.equal(visible,false)
  for (const edit of [{toolTips:false},{toolTips:true,quiet:Date.now()+60000},{toolTips:true,hidden:true}]) {
    send(undefined,edit)
    window.receive({type:'toolTip',phase:'verified'})
    assert.equal(visible,false)
  }
})

test('M3 桌宠 · 关闭任务提醒后，智能气泡和手动悬停都不泄露任务，正式审批仍保持独立',()=>{
  const args={taskTips:false,events:[{job:7,id:9,kind:'success',body:'敏感正文',title:'账号和路径'}],
    counts:{running:1,proposed:1,pending:1,tools:1,issues:1},sessions:[],monitor:{running:[{}],queued:[{}]}}
  const options={enabled:true,tone:'warm',packs:{}}
  const pet=petBubbles(options,args)
  assert.equal(pet.target,'home')
  assert.equal(pet.id,undefined)
  assert.doesNotMatch(JSON.stringify(pet),/任务|账号|敏感|路径|知识|工具/)
  args.counts.requests=1
  assert.equal(petBubbles(options,args).target,'approvals')
})
