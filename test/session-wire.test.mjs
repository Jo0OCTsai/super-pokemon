import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { SessionPeer, SessionError } from '../src/session-wire.mjs'
import { streamLimits } from '../src/protocol.mjs'

function setup(t,kind='acp') {
  const writes=[],events=[],requests=[],errors=[]
  const input=new EventEmitter()
  input.write=b=>{ writes.push(JSON.parse(b)); return !input.block }
  const peer=new SessionPeer(kind,input,{
    onRequest:(...args)=>{ requests.push(args);return args[1]==='session/request_permission' },
    onEvent:frame=>events.push(frame),onError:e=>errors.push(e),
  })
  t.after(()=>peer.dispose())
  const feed=(f,fragment=0)=>{
    const frame=Buffer.from(JSON.stringify(kind==='acp'?{jsonrpc:'2.0',...f}:f)+'\r\n')
    for (let i=0;i<frame.length;i+=fragment||frame.length) peer.write(frame.subarray(i,i+(fragment||frame.length)))
  }
  return {input,peer,writes,requests,events,errors,feed}
}
test('ACP · 拆分 UTF-8、反序响应、异步通知、同 ID 的双向调用、重复与迟到帧',async t=>{
  const {peer,writes,requests,events,feed}=setup(t)
  const a=peer.call('initialize'), b=peer.call('session/list')
  const [x,y]=writes
  assert.notEqual(x.id,y.id)
  feed({method:'session/update',params:{text:'中文🐣'}},1)
  const req={id:x.id,method:'session/request_permission',params:{sessionId:'a'}}
  feed(req,2);feed(req,3)
  feed({id:y.id,result:{sessions:[]}},4)
  feed({id:y.id,result:{wrong:true}})
  peer.reply(x.id,{outcome:{outcome:'cancelled'}})
  feed({id:x.id,result:{protocolVersion:1}})
  assert.equal(requests.length,1)
  assert.equal(events[0].params.text,'中文🐣')
  assert.deepEqual(await b,{sessions:[]})
  assert.deepEqual(await a,{protocolVersion:1})
  assert.equal(writes[2].id,x.id)
  await assert.rejects(peer.call('session/new',{}, {timeout:20}),/超时/)
  feed({id:writes.at(-1).id,result:{sessionId:'too-late'}})
  assert.equal(peer.pending.size,0)
  assert.equal(events.length,1)
})
test('未知请求不给权限，用户文本里的方法名不触发服务器请求',t=>{
  const {feed,writes,requests}=setup(t,'codex')
  feed({method:'item/completed',params:{text:'{"id":5,"method":"session/request_permission"}'}})
  assert.equal(requests.length,0)
  feed({method:'unknown/requestPermission',id:5,params:{}})
  assert.equal(writes[0].error.code,-32601)
})
test('拒绝无效 UTF-8、混合 JSON-RPC、超长帧和不完整 EOF',t=>{
  for (const bytes of [Buffer.from([0xc0,0xaf,10]),Buffer.from('[]\n'),Buffer.from('{}\n'),
    Buffer.from('{"jsonrpc":"3.0","id":"a","result":1}\n'),Buffer.from('{"jsonrpc":"2.0","method":"a","result":{}}\n'),
    Buffer.alloc(streamLimits.frame+1,65)]) {
    const {peer}=setup(t)
    assert.throws(()=>peer.write(bytes),SessionError)
  }
  const {peer}=setup(t)
  peer.write(Buffer.from('{"id":'))
  assert.throws(()=>peer.end(),/不完整/)
})
test('背压保持顺序，审批不在拥塞管道上延迟生效；断开清空计时器与监听器',async t=>{
  const {peer,input,writes}=setup(t)
  input.block=true
  peer.notify('first',{})
  peer.notify('second',{})
  assert.throws(()=>peer.reply(1,{decision:'accept'},()=>true),/通道忙/)
  assert.equal(writes.length,1)
  input.block=false
  input.emit('drain')
  assert.equal(writes.at(-1).method,'second')
  assert.throws(()=>peer.reply(1,{decision:'accept'},()=>false),/失效/)
  const p=peer.call('session/load')
  peer.dispose()
  await assert.rejects(p,/断开/)
  assert.equal(peer.pending.size,0)
  assert.equal(input.listenerCount('drain'),0)
  assert.throws(()=>peer.notify('late',{}),/关闭/)
})
test('Pi 校验 command 关联，Claude 控制响应仅匹配对应 request_id',async t=>{
  const pi=setup(t,'pi')
  const task=pi.peer.call('steer')
  const id=pi.writes[0].id
  assert.throws(()=>pi.feed({type:'response',command:'prompt',id,success:true}),SessionError)
  pi.feed({type:'response',command:'steer',id,success:true,data:{ok:1}})
  assert.deepEqual(await task,{ok:1})
  const claude=setup(t,'claude')
  const init=claude.peer.call('initialize')
  const rid=claude.writes[0].request_id
  claude.feed({type:'control_response',response:{subtype:'success',request_id:'other',response:{}}})
  assert.equal(claude.peer.pending.size,1)
  claude.feed({type:'control_response',response:{subtype:'success',request_id:rid,response:{manual:true}}})
  assert.deepEqual(await init,{manual:true})
})

test('冲突的重复请求立即失败，背压中超时的调用不会在恢复时写出',async t=>{
  const {input,writes,feed,peer}=setup(t)
  const req={id:'a',method:'session/request_permission',params:{toolCall:{toolCallId:'x'}}}
  feed(req)
  feed(req)
  assert.throws(()=>feed({...req,params:{toolCall:{toolCallId:'y'}}}),/重用/)
  input.block=true
  peer.notify('ping',{})
  await assert.rejects(peer.call('session/prompt',{text:'不得送达'},{timeout:20}),/超时/)
  input.block=false
  input.emit('drain')
  assert.equal(writes.length,1)
})

test('管道拥塞或授权失效时首条消息和追加指令都不会排到稍后投递',async t=>{
  for (const kind of ['codex','pi','acp','claude']) {
    const {input,writes,peer}=setup(t,kind)
    await assert.rejects(peer.call('prompt',{text:'不可投递'},{guard:()=>false}),/失效/)
    input.block=true
    peer.notify('ping',{})
    await assert.rejects(peer.call('steer',{text:'不能晚发'},{guard:()=>true}),/通道忙/)
    assert.throws(()=>peer.send({type:'user'},()=>true),/通道忙/)
    input.block=false
    input.emit('drain')
    assert.equal(writes.length,1)
    assert.equal(peer.pending.size,0)
  }
})
