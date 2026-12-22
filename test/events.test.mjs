import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { fixture, until } from './fixture.mjs'
import { receive, feishuMessage, listenFeishu, parseDispatch, sessionEvent } from '../src/events.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { command } from '../src/plugin.mjs'
import { setFeishu } from '../src/settings.mjs'
import { configAt } from '../src/common.mjs'

const robot={enabled:true,users:['ou_42'],chats:[]}
const msg={type:'im.message.receive_v1',sender_id:'ou_42',sender_type:'user',chat_id:'oc_1',chat_type:'p2p',
  message_id:'om_01',message_type:'text',content:'/spm #api @pi 复查缓存\n测试大写 X'}
test('飞书直连 CLI 和 SDK 信封解析一致，名单、来源和会话类型默认收紧',()=>{
  const event=feishuMessage(msg,robot)
  assert.deepEqual(event.task,{space:'api',agent:'pi',prompt:'复查缓存\n测试大写 X'})
  const raw={header:{event_type:msg.type},event:{
    sender:{sender_type:'user',sender_id:{open_id:'ou_42'}},message:{...msg,content:JSON.stringify({text:msg.content})}}}
  assert.deepEqual(feishuMessage(raw,robot),event)
  assert.equal(feishuMessage(msg,{...robot,enabled:false}),undefined)
  for(const edit of [{sender_id:'ou_bad'},{sender_type:'bot'},{chat_type:'group'},{type:'other'},{message_id:null},{content:''},{chat_type:'app'}])
    assert.equal(feishuMessage({...msg,...edit},robot),undefined)
  assert.equal(feishuMessage(msg,{...robot,chats:['oc_different']}),undefined)
  assert.equal(feishuMessage({...msg,chat_type:'group'},{...robot,chats:['oc_1']}).task.space,'api')
  for(const prefix of ['@_user_1','@SuperPokemon']) {
    const event=feishuMessage({...msg,chat_type:'group',content:prefix+' '+msg.content,
      mentions:[{key:'@_user_1',name:'SuperPokemon'}]},{...robot,chats:['oc_1']})
    assert.equal(event.task.agent,'pi')
  }
  assert.equal(feishuMessage({...msg,message_type:'file'},robot).task,undefined)
  assert.equal(feishuMessage({...msg,content:'转发 /spm 不应执行'},robot).task,undefined)
  assert.equal(parseDispatch('@claude hello').agent,'claude')
  assert.throws(()=>parseDispatch('  '),/内容/)
})
test('消息去重、转任务幂等，未注册目标和凭据不会排队或落明文',t=>{
  const {store,local}=fixture(t)
  local()
  const event=feishuMessage(msg,robot)
  const job=receive(store,'feishu',event)
  assert.equal(job.status,'proposed')
  assert.equal(receive(store,'feishu',event),null)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
  const {event:id}=receive(store,'ci',{key:event.key,title:'测试未通过',body:'复查缓存'})
  assert.equal(perform(store,'convert',{id}).id,perform(store,'convert',{id}).id)
  receive(store,'feishu',feishuMessage({...msg,message_id:'2', content:'/spm #missing 复核'},robot))
  receive(store,'feishu',feishuMessage({...msg,message_id:'3', content:'/spm #api APP_SECRET=veryprivatetext'},robot))
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,2)
  assert.equal(store.one("SELECT count(*) n FROM jobs WHERE status!='proposed'").n,0)
  assert.equal(store.one("SELECT kind FROM events WHERE key='2'").kind,'message')
  assert.doesNotMatch(JSON.stringify(snapshot(store)),/veryprivatetext/)
  assert.throws(()=>receive(store,'../path',event),/来源/)
})
test('飞书长连接保持 stdin，处理分块、重连、乱行和重放，关停后忽略迟到帧',async t=>{
  const {store,local,home}=fixture(t)
  local()
  assert.throws(()=>setFeishu(store,{enabled:true,users:''}),/白名单/)
  assert.throws(()=>setFeishu(store,{enabled:true,users:'oc_wrong'}),/ou_/)
  setFeishu(store,{enabled:true,users:'ou_42，ou_42'})
  assert.deepEqual(configAt(home).feishu,robot)
  let total=0, current
  const stop=listenFeishu(store,{baseDelay:5,spawnChild(bin,args,options){
    assert.match(bin,/lark-cli$/)
    assert.deepEqual(args,['event','consume','im.message.receive_v1','--as','bot'])
    assert.equal(options.shell,false)
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(){this.emit('close')}})
    current=child
    total++
    setImmediate(()=>{
      const json=JSON.stringify(msg)
      child.stdout.write('bad JSON\n'+json.slice(0,18))
      child.stdout.write(json.slice(18)+'\n')
      child.stderr.write('[event] ready event_key=im.message.receive_v1 as=bot\n')
      if(total===1) child.emit('close',1)
      else child.stdout.write(JSON.stringify({...msg,message_id:'om_02',content:'你好'})+'\n')
    })
    return child
  }})
  try {
    await until(()=>store.one('SELECT count(*) n FROM events').n===2)
    assert.equal(total,2)
    assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
    assert.equal(current.stdin.writableEnded,false)
  } finally { stop() }
  assert.equal(current.stdin.writableEnded,true)
  current.stdout.write(JSON.stringify({...msg,message_id:'om_late'})+'\n')
  assert.equal(store.one('SELECT count(*) n FROM events').n,2)
})
test('dsh 只记会话状态，忽略子会话和过期序号，批准后清除旧提醒',t=>{
  const {store,local}=fixture(t)
  const s=local()
  const session={id:'session-one',header:{cwd:s.root}}
  const send=(seq,type,data)=>sessionEvent(store,session,{seq,type,data})
  sessionEvent(store,{id:'child',header:{origin:'subagent'}},{seq:1,type:'turn/start'})
  assert.equal(snapshot(store).sessions.length,0)
  send(1,'turn/start')
  assert.equal(snapshot(store).mood,'busy')
  send(2,'approval/asked',{text:'this must stay private'})
  send(2,'approval/asked')
  assert.equal(snapshot(store).mood,'waiting')
  assert.equal(snapshot(store).unread,1)
  send(3,'approval/decided')
  assert.equal(snapshot(store).unread,0)
  send(4,'tool/call',{name:'ask_user_question'})
  assert.equal(snapshot(store).sessions[0].phase,'question')
  send(5,'tool/result')
  assert.equal(snapshot(store).sessions[0].phase,'busy')
  send(6,'turn/end',{reason:{kind:'completed'}})
  send(1,'turn/start')
  assert.equal(snapshot(store).sessions.length,0)
  assert.equal(snapshot(store).events[0].space,'api')
  assert.equal(snapshot(store).events[0].kind,'success')
  assert.doesNotMatch(JSON.stringify(snapshot(store)),/this must stay private/)
})
test('dsh 工作区命令优先最内层目录，无法取其他工作区结果或个人笔记',t=>{
  const {store,local,note}=fixture(t)
  const outer=local('outer')
  const inner=local('inner',{root:join(outer.root,'sub'),personal:true})
  note('personal','仅限个人的搜索偏好')
  note('inner','站内搜索须统一规范')
  note('outer','另一个搜索系统')
  const use=(cwd,rawInput)=>command(store,{agent:{session:{header:{cwd}}},rawInput})
  const found=use(inner.root,'recall 搜索')
  assert.match(found.text,/站内搜索须统一规范/)
  assert.doesNotMatch(found.text,/仅限个人|另一个搜索/)
  assert.equal(use(inner.root,'send 帮助检查').kind,'success')
  assert.equal(store.job(1).space,'inner')
  assert.equal(use(outer.root,'result 1').kind,'error')
  assert.equal(use(inner.root,'result 1').kind,'success')
  assert.equal(use(inner.root,'remember 缓存层的说明').kind,'success')
  assert.equal(snapshot(store).counts.pending,1)
})

test('/spm open 提供当前目录作为短期建议，常规会话事件不会扫描或登记目录',t=>{
  const {store,root:base}=fixture(t)
  const root=join(base,'cwd')
  mkdirSync(root)
  store.service('daemon','值守中','stub')
  const session={id:'here',header:{cwd:root}}
  sessionEvent(store,session,{seq:1,type:'turn/start'})
  assert.equal(snapshot(store).directoryHint,null)
  const result=command(store,{agent:{session},rawInput:'open'})
  assert.equal(result.kind,'success')
  assert.equal(snapshot(store).directoryHint.path,root)
  assert.equal(store.spaces().length,0)
  assert.throws(()=>perform(store,'space',{space:{id:'unsafe',root:base}}),/数据目录/)
  perform(store,'space',{space:{id:'here',root}})
  assert.equal(snapshot(store).directoryHint,null)
  store.set('directoryHint',{path:'/tmp/unrelated',until:Date.now()-1})
  assert.equal(snapshot(store).directoryHint,null)
})

test('飞书只解析 /spm 任务命令',()=>{
  assert.equal(feishuMessage({...msg,content:msg.content.replace('/spm','/other')},robot).task,undefined)
})
test('会话通知不派发任务，旧版桌宠点击不保存历史',t=>{
  const {store,local}=fixture(t)
  const session={id:'state-only',header:{cwd:local().root}}
  sessionEvent(store,session,{seq:1,type:'turn/start'})
  sessionEvent(store,session,{seq:2,type:'turn/end',data:{reason:{kind:'completed'}}})
  perform(store,'touch',{})
  assert.equal(store.get('touches',null),null)
  assert.equal('touches' in snapshot(store),false)
  assert.equal(snapshot(store).jobs.length,0)
})
