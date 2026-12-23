import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { root } from '../src/common.mjs'
import { buildNative } from './build-native.mjs'
import { Store } from '../src/store.mjs'
import { approve, claim, reviewTarget } from '../src/jobs.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { demoRunner, seedDemo } from '../src/demo.mjs'
import { bubbleGenerator, previewBubbles } from '../src/bubbles.mjs'
import { saveConfig } from '../src/settings.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { installHarness, logAt } from '../test/session-harness.mjs'
import { RunnerError } from '../src/runner-contract.mjs'
import { setupNode, installBridge, startListener } from '../test/runner-fixture.mjs'

const testDir = process.env.SPM_UI_SCREEN_DIR || join(root, '.build','screens')
const binary = buildNative()
mkdirSync(testDir, { recursive: true })
const sessionNodeOnly=process.argv.includes('--session-node')
if(!process.argv.includes('--runner') && !sessionNodeOnly) {
  const store=new Store(mkdtempSync(join(tmpdir(),'super-pokemon-session-ui-')))
  try {
    seedDemo(store)
    store.set('nickname','会话测试')
    const app=startDaemon(store,{binary,show:true,testDir,pollMs:120})
    assert.equal(await app.done,0,'交互会话和审批中心')
    assert.equal(store.one("SELECT count(*) n FROM session_requests WHERE decision='allow'").n,1)
    assert.equal(store.one("SELECT count(*) n FROM session_requests WHERE decision='deny'").n,2)
    assert.equal(store.one("SELECT count(*) n FROM session_requests WHERE decision='answer'").n,1)
    const pet=JSON.parse(readFileSync(join(testDir,'pet-approval.json'),'utf8'))
    assert.equal(pet.text,'会话等待审批')
    assert.equal(pet.pose,'waiting')
    console.log('✓ 工作台会话切换、追加、排队、断线、审批两端同步、提问、恢复、归档和桌宠隐私')
  } finally {
    store.close()
    rmSync(store.home,{recursive:true,force:true})
  }
}
// Exercise the real scheduler, private Unix socket, listener and supervisor.
// Only the Agent and the SSH transport are fixtures. Lose the link before the
// first permission is visible, then lose the acknowledgment of the decision.
if (!process.argv.includes('--runner')) {
  const f=setupNode({structured:true})
  const store=new Store(join(f.base,'controller'))
  let listener,offline=false,lostAck=false,starts=0
  const path=process.env.PATH
  try {
    installBridge(f)
    installHarness(f.base)
    process.env.PATH=f.env.PATH
    f.space.mode=f.rule.mode='work'
    f.rule.sessions=true
    f.write()
    listener=await startListener(f)
    store.set('nickname','节点会话测试')
    saveSpace(store,{...f.space,label:'远端示例'})
    const runnerRpc=async (place,message,opts)=>{
      if (message.op==='start') starts++
      if (message.op==='query' && starts===1 && !offline && message.since?.revision>0) {
        offline=true
        writeFileSync(join(f.space.root,'request'),'')
        throw new RunnerError('connection')
      }
      const result=await f.rpc(place,message,opts)
      if (message.op==='control' && !lostAck && result.frame.status==='received') {
        // The first command is a steer, the second is a decision.
        if (store.one("SELECT 1 FROM session_commands WHERE kind='decision' AND id=?",message.commandId)) {
          lostAck=true
          throw new RunnerError('connection')
        }
      }
      return result
    }
    const app=startDaemon(store,{binary,show:true,testDir,pollMs:120,runnerRpc})
    assert.equal(await app.done,0,'节点会话重连与审批回执')
    assert.ok(offline && lostAck)
    const calls=logAt(f.space.root)
    assert.equal(calls.filter(c=>c.result?.decision==='accept').length,1)
    assert.equal(calls.filter(c=>c.method==='turn/steer').length,1)
    assert.equal(calls.filter(c=>c.method==='thread/resume').length,1)
    assert.equal(starts,2)
    console.log('✓ 工作台节点会话、离线审批、原轮追加、回执丢失、续聊和本地清理')
  } finally {
    process.env.PATH=path
    await listener?.close()
    store.close()
    f.close()
  }
  if(process.argv.includes('--sessions') || sessionNodeOnly) process.exit(0)
}
// Keep both the SSH bridge and the actual Agent private. Drop only the
// registration reply, then accept the user's queued cancellation by ticket.
const node=setupNode({structured:true,script:`
  console.log(JSON.stringify({type:'thread.started',thread_id:'private-session'}))
  console.log(JSON.stringify({type:'turn.started'}))
  await new Promise(resolve=>setTimeout(resolve,12000))
`})
const controller=new Store(join(node.base,'controller'))
const priorPath=process.env.PATH
let listener
try {
  installBridge(node)
  process.env.PATH=node.env.PATH
  listener=await startListener(node)
  saveSpace(controller,{...node.space,label:'远端验证',resource:'runner-repo'})
  const runnerRpc=async (place,message,opts)=>{
    if (message.op==='query' && !controller.job(1).stop) throw new RunnerError('connection')
    const result=await node.rpc(place,message,opts)
    if (message.op==='start') throw new RunnerError('connection')
    return result
  }
  const test=startDaemon(controller,{binary,show:true,testDir,pollMs:200,runnerRpc})
  assert.equal(await test.done,0,'Runner 连接配置、核对、失联、取消和停止证据')
  assert.equal(node.launched().length,1)
  assert.equal(controller.job(1).status,'cancelled')
  console.log('✓ Runner 登记、主动检查、预览、待核实、重连取消和进程组证据')
} finally {
  process.env.PATH=priorPath
  await listener?.close()
  controller.close()
  node.close()
}
if (process.argv.includes('--runner')) process.exit(0)
// Exercise the non-demo bridge with a private PATH consisting only of these
// fixture executables. No provider, user configuration or actual CLI is used.
const live=new Store(mkdtempSync(join(tmpdir(),'super-pokemon-bubbles-ui-')))
const original={PATH:process.env.PATH,HOME:process.env.HOME}
try {
  live.set('onboarding','skipped')
  process.env.PATH=process.env.HOME=live.home
  // Allow for process startup during a concurrent test run. The timeout
  // fixture still sleeps well beyond this limit and the UI's 6s wait.
  saveConfig(live,{timeoutSeconds:3})
  const lines=Object.fromEntries(previewBubbles({tone:'warm'}).map(({key,text})=>[key,text.split('\n')[1]]))
  lines.idle='今天一起慢慢向前走吧！'
  const fixture={
    codex:"echo '"+JSON.stringify(lines)+"'",
    claude:"echo 'invalid-private-output'",
    pi:"echo 'error: private-diagnostic' >&2; exit 1",
    dsh:'exec /bin/sleep 10',
  }
  for(const [agent,reply] of Object.entries(fixture)) {
    writeFileSync(join(live.home,agent),'#!/bin/sh\n[ "$SUPER_POKEMON_WORKER" = 1 ] || exit 2\n/usr/bin/grep -q 气泡 || exit 3\n'+reply+'\n',{mode:0o700})
  }
  const calls=[]
  const generator=bubbleGenerator(live)
  const run=generator.run
  generator.run=(spec,options)=>{
    calls.push(options.agent)
    assert.equal(spec.bin,join(live.home,options.agent))
    return run(spec,options)
  }
  const test=startDaemon(live,{binary,show:true,testDir,pollMs:250})
  assert.equal(await test.done,0,'正式模式气泡生成进程与异常回退，已调用 '+calls.join('、'))
  assert.deepEqual(calls,['codex','dsh','claude','pi','dsh'])
  assert.deepEqual(live.get('smartBubbles').packs.warm.lines,lines)
  assert.equal(live.one('SELECT count(*) n FROM jobs').n,0)
  assert.equal(live.one('SELECT count(*) n FROM events').n,0)
  const sample=JSON.parse(readFileSync(join(testDir,'pet-smart-long.json'),'utf8'))
  assert.equal(sample.text,'我在呢\n'+lines.idle)
  assert.equal(sample.clipped,false)
  assert.ok(sample.rect.top>=0 && sample.rect.left>=0 && sample.rect.right<=166)
  console.log('✓ 临时程序生成、最小窗口提示、最长气泡、取消、超时和无效回复')
} finally {
  Object.assign(process.env,original)
  live.close()
  rmSync(live.home,{recursive:true,force:true})
}
const fresh = new Store(mkdtempSync(join(tmpdir(),'super-pokemon-empty-')))
try {
  fresh.demo=true
  const dir=join(fresh.home,'sample','first')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'AGENTS.md'),'按模块拆分验证，保留失败用例。')
  writeFileSync(join(dir,'README.md'),'# 溪流移动端\n\n移动端离线搜索和多端同步。')
  fresh.set('directoryHint',{path:dir,label:'first',until:Date.now()+600000})
  const initial=startDaemon(fresh,{binary,show:true,testDir,pollMs:250})
  assert.equal(await initial.done,0,'空白库首次启动测试')
} finally {
  fresh.close()
  rmSync(fresh.home,{recursive:true,force:true})
}
const monitor=new Store(mkdtempSync(join(tmpdir(),'super-pokemon-ui-monitor-')))
try {
  seedDemo(monitor)
  // Exercise a historical result with no retained events and a separate
  // reapproval of the same task after an input-free target check.
  monitor.run('DELETE FROM execution_runs WHERE job=1')
  approve(monitor,4)
  reviewTarget(monitor,claim(monitor))
  monitor.set('paused',true)
  // Keep the two test workers alive for inspection until the UI cancels them.
  const runner=async(spec,options)=>{
    const {signal,onEvent}=options
    const tool=(id,action,path,status='running')=>onEvent({
      type:status==='running'?'tool_started':'tool_completed',toolCallId:'t'+id,metadata:{action,path},status,durationMs:140+id,
    })
    if(spec.input.includes('复查离线数据源')) {
      tool(1,'read','data/index.json')
      tool(1,'read','data/index.json','failed')
      throw Object.assign(new Error('数据源未连接，请检查工作区配置。'),{evidence:'target_exit'})
    }
    if(spec.input.includes('为溪流检查搜索接口') || spec.input.includes('排查移动端搜索结果重复')) {
      onEvent({type:'session_started'})
      onEvent({type:'turn_started'})
      if(options.agent==='pi') {
        // A synthetic, paged history with two parallel calls and live tail.
        for(let id=1;id<=84;id++) {
          const file='src/search/page-'+id+'.ts'
          tool(id,'read',file)
          tool(id,'read',file,id===32?'failed':'completed')
        }
        for(let id=85;id<=87;id++) tool(id,'search',null,'completed')
        tool(88,'read','src/search/query.ts')
        tool(89,'search','src/search')
        for(let i=0;i<42;i++) {
          await delay(850,undefined,{signal})
          tool(90+i,'read','tests/search/page-'+(i+1)+'.ts','completed')
        }
      } else {
        tool(1,'read','src/api/pagination.ts')
        await delay(35000,undefined,{signal})
      }
      throw new Error('没有收到测试取消请求')
    }
    const result=await demoRunner(spec,options)
    return result.replace('演示任务','<img src=x onerror="window.badMarkup=true">演示任务')
  }
  const daemon=startDaemon(monitor,{binary,show:true,testDir,pollMs:250,runner})
  assert.equal(await daemon.done,0,'监控、改派、取消与重试测试')
  console.log('✓ 执行监控、活动增量与滚动、语义路由、改派追踪、等待原因、取消与重试')
} finally {
  monitor.close()
  rmSync(monitor.home,{recursive:true,force:true})
}
const home=mkdtempSync(join(tmpdir(),'super-pokemon-ui-test-'))
const store=new Store(home)
try {
  seedDemo(store)
  const daemon=startDaemon(store,{binary,show:true,testDir,pollMs:250})
  process.exitCode=await daemon.done
  if (!process.exitCode) {
    const trace = name => JSON.parse(readFileSync(join(testDir,'pet-'+name+'.json'),'utf8'))
    assert.equal(trace('wait').bubble,'on')
    assert.equal(trace('wait').opacity,'1')
    assert.ok(trace('wait').rect.top >= 0)
    assert.equal(trace('busy').pose,'busy')
    assert.equal(trace('rest').pose,'sleep')
    for(const name of ['smart','smart-small']) {
      assert.equal(trace(name).bubble,'on')
      assert.equal(trace(name).text,'分工已就绪\n从哪一步开始呢？')
      assert.ok(trace(name).rect.top>=0)
      assert.equal(trace(name).pose,'waiting')
    }
    assert.equal(trace('smart-quiet').bubble,'')
    assert.equal(trace('smart-quiet').pose,'sleep')
    assert.equal(trace('smart-restored').bubble,'')
    assert.match(trace('smart-touch').text,/个任务待确认\n准备好再出发！/)
    assert.equal(trace('smart-touch').pose,'waiting')
    assert.equal(trace('smart-running').text,'1 项工作进行中\n我在这儿守着呢')
    assert.equal(trace('smart-running').pose,'busy')
    console.log('✓ 智能气泡预览、取消、保存、桌宠提醒、免打扰和恢复内置文案')
    console.log('✓ 已通过 AppKit 与 WKWebView 交互测试。快照目录 '+testDir)
  }
} finally {
  store.close()
  rmSync(home,{recursive:true,force:true})
}
