import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, until } from './fixture.mjs'
import { Store } from '../src/store.mjs'
import { seedDemo } from '../src/demo.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { perform, snapshot } from '../src/app.mjs'

test('演示隔离，多轮、追加、模拟掉线、一次审批与恢复，归档不删普通任务',async t=>{
  let daemon
  t.after(()=>daemon?.close())
  const {store}=fixture(t)
  seedDemo(store)
  const rpc=(action,data)=>perform(store,action,data)
  const {id}=rpc('newSession',{space:'stream',text:'演示测试登录'})
  const detail=()=>rpc('session',{id})
  daemon=startDaemon(store,{headless:true,pollMs:60})
  await until(()=>detail().canSteer)
  const first=detail().nativeId
  rpc('sendMessage',{id,text:'GitHub OAuth'})
  rpc('changeSession',{id,action:'disconnect'})
  assert.equal(detail().status,'disconnected')
  const a=await until(()=>rpc('approvals')[0],8000)
  assert.equal(a.valid,false)
  assert.throws(()=>rpc('respond',{id:a.id,decision:'allow'}),/离线/)
  rpc('changeSession',{id,action:'reconnect'})
  assert.equal(snapshot(store).counts.requests,1)
  const second=new Store(store.home)
  try {
    assert.equal(second.demo,true)
    assert.equal(perform(second,'approval',{id:a.id}).simulated,true)
    perform(second,'respond',{id:a.id,decision:'allow'})
  } finally { second.close() }
  assert.throws(()=>rpc('respond',{id:a.id,decision:'deny'}))
  await until(()=>detail().status==='idle',6000)
  const firstTurn=detail().turns[0]
  assert.match(firstTurn.messages.at(-1).body,/OAuth/)
  assert.ok(firstTurn.events.some(e=>e.type==='file_changed'))
  rpc('sendMessage',{id,text:'再测试一次'})
  await until(()=>detail().status==='idle',7000)
  assert.equal(detail().turns.length,2)
  assert.equal(detail().nativeId,first)
  assert.match(detail().turns.at(-1).messages.at(-1).body,/演示测试登录/)
  rpc('changeSession',{id,action:'archive'})
  rpc('changeSession',{id,action:'clear'})
  assert.throws(detail)
  assert.equal(store.job(1).status,'succeeded')
})
