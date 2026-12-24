import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, existsSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { fixture, fixtureClient, until } from './fixture.mjs'
import { installTransport, containerId } from './transport-fixture.mjs'
import { cli } from '../src/common.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { saveConfig } from '../src/settings.mjs'
import { perform } from '../src/app.mjs'
import { approve, cancel, claim, submit, verify } from '../src/jobs.mjs'
import { launchSpec, runProcess, Workers } from '../src/execution.mjs'
import { unixEndpoint } from '../src/transport.mjs'

const host = 'fixture.invalid'
const prompt = '离线机密样本\n中文 "引号" 和 \' 单引号 $HOME $(touch leak) \n第三行'
const queue = (store, space = 'api') => approve(store,submit(store,{space,prompt}).id)
const detail = (store,id) => perform(store,'job',{ id })
const options = () => ({ signal:new AbortController().signal,timeoutMs:7000,agent:'probe' })

function transport(t) {
  const tree = fixture(t)
  const { root, store } = tree
  const fake = installTransport(root)
  const original = process.env
  const dir = join(root,"工程 空格' $(touch leak)")
  mkdirSync(dir)
  process.env = { HOME:root,PATH:root+':/usr/bin:/bin',EXTRA_PRIVATE:'local-only',OPENAI_API_KEY:'private-key' }
  t.after(()=>{ process.env=original })
  const probe = { bin:'/bin/sh',args:['-c','pwd; echo "$SUPER_POKEMON_WORKER-$EXTRA_PRIVATE"; cat'],passEnv:['EXTRA_PRIVATE'] }
  saveConfig(store,{ agents:{probe} })
  const target = { id:'api', ssh:host, container:'dev', root:dir, agent:'probe' }
  const spec = (changes={})=>launchSpec(store.config,{...target,...changes},'probe',prompt)
  const work = space => {
    const job=queue(store,space)
    const workers=new Workers(store)
    workers.tick()
    return { workers, id:job.id, task:workers.active.get(job.id).task }
  }
  return { ...tree,...fake,dir,probe,target,spec,work }
}

test('四种组合严格区分本机变量、节点和工作目录，检查命令不含正文', async t => {
  const { commands,root,dir,spec } = transport(t)
  for (const ssh of ['',host]) for (const container of ['','dev']) {
    const input = spec({ssh,container})
    assert.ok(!input.args.join(' ').includes('离线机密样本'))
    const result = await runProcess(input,options())
    assert.equal(result,dir+'\n1-'+(!ssh&&!container?'local-only':'')+'\n'+prompt)
  }
  const calls = commands()
  assert.equal(calls.filter(c=>c.bin==='docker' && c.args[0]==='exec').length,2)
  assert.ok(calls.filter(c=>c.bin==='docker' && c.args[0]==='exec').every(c=>c.args.includes(containerId)))
  assert.ok(!calls.some(c=>c.inputBytes))
  assert.doesNotMatch(JSON.stringify(calls),/离线机密样本|local-only|private-key/)
  assert.equal(existsSync(join(root,'leak')),false)
  assert.equal(existsSync(join(dir,'leak')),false)
})

test('ZCode 在目标端确认程序存在后才通过 stdin 接收任务并转换参数', async t => {
  const { target,store,root,commands }=transport(t)
  const spec=()=>launchSpec(store.config,target,'zcode',prompt)
  let sends=0
  const run=()=>runProcess(spec(),{...options(),agent:'zcode',beforeSend:()=>sends++})
  await assert.rejects(run(),/找不到 Agent/)
  assert.equal(sends,0)
  writeFileSync(join(root,'zcode'),'#!/bin/sh\nfor arg do last=$arg; done\nprintf "%s" "$last"\n',{mode:0o700})
  assert.equal(await run(),prompt)
  assert.equal(sends,1)
  assert.doesNotMatch(JSON.stringify(commands()),/离线机密样本/)
})

test('目标收到许可后正文中途断开，stdin 和参数模式都不应运行 Agent', t=>{
  const {store,target,root}=transport(t)
  writeFileSync(join(root,'zcode'),'#!/bin/sh\necho started\n',{mode:0o700})
  for(const agent of ['probe','zcode']) {
    const spec=launchSpec(store.config,target,agent,prompt)
    const [, ...args]=spec.docker.command
    const result=spawnSync('/bin/sh',args,{
      env:{PATH:process.env.PATH},encoding:'utf8',input:spec.gate+'\n'+prompt.slice(0,-6),
    })
    assert.equal(result.stdout,'')
    assert.equal(result.stderr,'\n'+spec.gate+':ready\n')
    assert.equal(result.status,123)
  }
})

test('目标包装命令完整传递跨越管道容量的正文和末尾空行，不将正文导出为环境变量',t=>{
  const {store,target}=transport(t)
  store.config.agents.probe.args=['-c','test -z "$spm_body" && cat']
  const body=(prompt+'🙂\n').repeat(1500)+'\n\n'
  assert.ok(Buffer.byteLength(body)>65536)
  const spec=launchSpec(store.config,target,'probe',body)
  const result=spawnSync('/bin/sh',spec.docker.command.slice(1),{
    env:{PATH:process.env.PATH,spm_body:'inherited'},encoding:'utf8',
    input:spec.gate+'\n'+body+spec.gate+':end',timeout:5000,
  })
  assert.equal(result.status,0)
  assert.equal(result.stderr,'\n'+spec.gate+':ready\n\n'+spec.gate+':exit:0\n')
  assert.equal(result.stdout,body)
})

test('SSH 到 Docker 只检查目标节点的 Unix 引擎，拒绝远程 context、歧义地址和异常容器', async t => {
  const { spec,configure,commands }=transport(t)
  const sent=[]
  const run=()=>runProcess(spec(),{...options(),beforeSend:id=>sent.push(id)})
  process.env.DOCKER_HOST='tcp://local.invalid:2375'
  assert.ok((await run()).includes(prompt))
  assert.deepEqual(sent,[containerId])
  for (const endpoint of ['tcp://a:123','ssh://dev','unix://server/path','unix:///tmp/../etc','unix:///a?b',
    'unix:///a\n/other','unix:////host/dir','unix:///tmp/a#b']) {
    assert.throws(()=>unixEndpoint(endpoint))
    configure({endpoint})
    await assert.rejects(run(),/只允许本地 Docker/)
  }
  configure({remoteHost:'tcp://other.invalid:2375'})
  await assert.rejects(run(),/只允许本地 Docker/)
  configure({running:false})
  await assert.rejects(run(),/运行状态/)
  configure({id:'not-an-id'})
  await assert.rejects(run(),/身份/)
  assert.deepEqual(sent,[containerId])
  assert.equal(commands().filter(c=>c.bin==='docker' && c.args[0]==='exec').length,1)
})

test('进程正常退出后、通道关闭前收到取消，仍采纳真实目标退出报告', async t => {
  const { spec } = transport(t)
  const controller = new AbortController()
  const output = await runProcess(spec({container:''}),{
    ...options(),signal:controller.signal,
    spawnChild(...args) {
      const child = spawn(...args)
      child.once('exit',()=>controller.abort(new Error('同时取消')))
      return child
    },
  })
  assert.equal(controller.signal.aborted,true)
  assert.ok(output.endsWith(prompt))
})

test('客户端返回零和看似成功的 stdout 不能替代目标退出回报', async t => {
  const {store,target,configure,work}=transport(t)
  saveSpace(store,target)
  configure({drop:true,fakeSuccess:true})
  const a=work()
  await a.task
  const job=detail(store,a.id)
  assert.equal(job.status,'unverified')
  assert.equal(job.dispatch.outcome,'unknown')
  assert.equal(job.dispatch.basis,null)
  assert.equal(job.result,'')
  assert.equal(job.destination.containerId,containerId)
})

const codexFrames = readFileSync(new URL('fixtures/codex.jsonl',import.meta.url),'utf8')
const timeline = (store,id)=>perform(store,'executionEvents',{id}).events

test('四种执行组合共用结构化适配器，传输仍需校验目标、放行和退出回报', async t=>{
  const {root,store,target,commands,work}=transport(t)
  writeFileSync(join(root,'codex'),'#!/bin/sh\n'+
    'test "$1" = exec && test "$2" = --json && grep -q 离线机密样本 || exit 32\n'+
    'cat <<\'EOF\'\n'+codexFrames+'EOF\n',{mode:0o700})
  for (const ssh of ['',host]) for (const container of ['','dev']) {
    const id='api'+(ssh?'-ssh':'')+(container?'-docker':'')
    saveSpace(store,{...target,id,ssh,container,agent:'codex'})
    const a=work(id)
    await a.task
    const job=detail(store,a.id)
    assert.equal(job.status,'succeeded',job.error)
    assert.equal(job.result,'已检查 🍃 中文 "引号" & <标记>\n第二行')
    assert.equal(job.dispatch.basis,ssh||container?'target_exit':'local_exit')
    assert.equal(job.dispatch.containerId,container?containerId:null)
    const rows=timeline(store,a.id)
    assert.deepEqual(rows.slice(0,3).map(e=>e.type),['run_started','input_permitted','session_started'])
    assert.deepEqual(rows.slice(-2).map(e=>e.type),['agent_completed','run_completed'])
    assert.equal(rows.filter(e=>e.type==='tool_completed').length,2)
    assert.equal(rows.at(-1).status,'succeeded')
    assert.doesNotMatch(JSON.stringify(rows),/private-|离线机密样本|第二行/)
  }
  assert.doesNotMatch(JSON.stringify(commands()),/离线机密样本/)
})

test('已收到完整回答及客户端退出零，缺失目标退出回报仍须保留共享资源，不采纳结果或记忆', async t=>{
  const {store,local,target,configure,commands,work}=transport(t)
  saveSpace(store,{...target,agent:'codex',resource:'shared'})
  local('mirror',{resource:'shared',agent:'probe'})
  local('other',{agent:'probe'})
  const end='{"type":"run_completed","status":"succeeded","evidence":"target_exit"}\n'
  const output=codexFrames.replace('第二行','第二行\\nSUPER_POKEMON_NOTE {\\"kind\\":\\"memory\\",\\"body\\":\\"不应采纳\\"}')
  configure({drop:true,fakeSuccess:true,stdout:output+end,linger:1200})
  const a=work()
  const b=queue(store,'mirror'), c=queue(store,'other')
  await until(()=>timeline(store,a.id).at(-1)?.type==='agent_completed',7000)
  assert.equal(store.job(a.id).status,'running')
  assert.equal(store.job(a.id).result,'')
  a.workers.tick()
  assert.equal(store.job(b.id).status,'queued')
  await a.workers.active.get(c.id).task
  assert.equal(store.job(c.id).status,'succeeded')
  await a.task
  const job=detail(store,a.id)
  assert.equal(job.status,'unverified')
  assert.equal(job.dispatch.released,null)
  assert.equal(job.dispatch.basis,null)
  assert.equal(job.result,'')
  assert.equal(store.one('SELECT count(*) AS n FROM notes WHERE job=?',a.id).n,0)
  assert.equal(timeline(store,a.id).at(-1).type,'run_unverified')
  assert.ok(!timeline(store,a.id).some(e=>e.type==='run_completed'))
  a.workers.tick()
  assert.equal(store.job(b.id).status,'queued')
  assert.equal(commands().filter(c=>c.received).length,1)
  verify(store,a.id,{stopped:true})
  assert.equal(timeline(store,a.id).at(-1).type,'run_verified')
  a.workers.tick()
  await a.workers.active.get(b.id).task
  assert.equal(store.job(b.id).status,'succeeded')
})

test('远端拒绝流式参数、输出损坏或非零退出均只发一次，凭退出回报结束占用', async t=>{
  const {root,store,target,commands,work}=transport(t)
  saveSpace(store,{...target,agent:'codex'})
  let invocations=0
  for(const [script,reason] of [
    ['echo "unexpected argument --json private-secret" >&2; exit 2',/文本模式/],
    ['printf "{bad: private-broken"',/完整/],
    ['cat <<\'EOF\'\n'+codexFrames+'EOF\nexit 3',/退出 3/],
  ]) {
    writeFileSync(join(root,'codex'),'#!/bin/sh\ncat >/dev/null\n'+script+'\n',{mode:0o700})
    const a=work()
    await a.task
    const job=detail(store,a.id)
    assert.equal(job.status,'failed')
    assert.equal(job.dispatch.basis,'target_exit')
    assert.ok(job.dispatch.released)
    assert.match(job.error,reason)
    assert.equal(job.result,'')
    assert.doesNotMatch(JSON.stringify(timeline(store,a.id))+job.error,/private-/)
    a.workers.tick()
    assert.equal(commands().filter(c=>c.bin==='docker' && c.args[0]==='exec').length,++invocations)
  }
})

test('目标路径是文件或软链接时不放行输入，不自动创建目录', async t=>{
  const {root,dir,spec}=transport(t)
  const file=join(root,'plain'), link=join(root,'link'), absent=join(root,'missing')
  writeFileSync(file,'plain')
  symlinkSync(dir,link,'dir')
  let sends=0
  const aliasesNewline=join(root,'tricky')
  mkdirSync(aliasesNewline+'\n')
  symlinkSync(aliasesNewline+'\n',aliasesNewline,'dir')
  for (const path of [file,link,absent,aliasesNewline]) {
    await assert.rejects(runProcess(spec({root:path}),{...options(),beforeSend:()=>sends++}),/目录/)
  }
  assert.equal(sends,0)
  assert.equal(existsSync(absent),false)
})

test('目标 PATH 中的空项、当前目录和相对目录不能把工作区程序当作 Agent', async t=>{
  const {dir,root,store,target,configure}=transport(t)
  configure({pathPrefix:'.::bin:'})
  const exe='fixture-agent'
  store.config.agents.probe={bin:exe,args:[]}
  mkdirSync(join(dir,'bin'))
  for (const folder of [dir,join(dir,'bin')]) {
    writeFileSync(join(folder,exe),'#!/bin/sh\necho workspace\n',{mode:0o700})
  }
  const run=()=>runProcess(launchSpec(store.config,target,'probe',prompt),options())
  await assert.rejects(run(),/找不到 Agent/)
  writeFileSync(join(root,exe),'#!/bin/sh\ncat\n',{mode:0o700})
  assert.equal(await run(),prompt)
})

test('按名首次交付绑定完整 ID，同名替换退回待确认，不向替代容器传资料', async t => {
  const { target,store,configure,commands,work } = transport(t)
  saveSpace(store,target)
  const a = work()
  await a.task
  assert.equal(store.job(a.id).status,'succeeded')
  assert.doesNotMatch(store.one("SELECT body FROM events WHERE source='agent' AND job=?",a.id).body,/离线机密样本/)
  assert.equal(store.space('api').containerId,containerId)
  assert.equal(detail(store,a.id).dispatch.containerId,containerId)
  configure({id:'b'.repeat(64)})
  const b = work()
  await b.task
  assert.equal(store.job(b.id).status,'proposed')
  assert.match(store.job(b.id).reason,/身份/)
  assert.equal(detail(store,b.id).route.reviews,1)
  assert.equal(store.job(b.id).inputs,'[]')
  assert.equal(commands().filter(c=>c.bin==='docker' && c.args[0]==='exec').length,1)
})

test('权限在容器检查期间变更，最终写入 stdin 前重新审核，不计引用命中', async t => {
  const { target,store,configure,commands,work,note,probe,home } = transport(t)
  saveSpace(store,target)
  const n=note('api','核对记忆')
  configure({delay:600})
  const a=work()
  await until(()=>commands().some(c=>c.bin==='docker' && c.args[0]==='exec'))
  const config=join(home,'config.json')
  writeFileSync(config,JSON.stringify({agents:{probe:{...probe,args:['-c','echo changed']}}}))
  await a.task
  assert.equal(store.job(a.id).status,'proposed')
  assert.equal(store.job(a.id).inputs,'[]')
  assert.equal(store.one('SELECT hits FROM notes WHERE id=?',n.id).hits,0)
  assert.equal(store.space('api').containerId,'')
})

test('检查期间配置变得不可读，任务退回确认，不把配置原文带入历史或通知', async t=>{
  const {target,store,configure,commands,work,home}=transport(t)
  saveSpace(store,target)
  configure({delay:500})
  const a=work()
  await until(()=>commands().some(c=>c.bin==='docker' && c.args[0]==='exec'))
  writeFileSync(join(home,'config.json'),'{ "密钥样本":')
  await a.task
  const job=detail(store,a.id)
  assert.equal(job.status,'proposed')
  assert.equal(job.dispatch,null)
  assert.match(job.reason,/配置/)
  assert.equal(job.inputs,'[]')
  assert.equal(store.space('api').containerId,'')
  assert.doesNotMatch(JSON.stringify(store.many('SELECT title,body FROM events')),/密钥样本/)
})

test('预检取消、目录不存在或 SSH 拒绝时没有未决锁，真实 Agent 非零退出也能区分', async t => {
  const { store,target,spec,commands,configure,work,dir }=transport(t)
  saveSpace(store,target)
  configure({delay:500})
  const a=work()
  await until(()=>commands().some(c=>c.bin==='docker' && c.args[0]==='exec'))
  cancel(store,a.id)
  a.workers.tick(true)
  await a.task
  assert.equal(detail(store,a.id).dispatch.basis,'not_sent')
  assert.equal(store.job(a.id).status,'cancelled')
  configure({reject:true})
  const b=work()
  await b.task
  assert.equal(detail(store,b.id).dispatch.basis,'not_sent')
  assert.equal(store.job(b.id).status,'failed')
  configure({})
  await assert.rejects(runProcess(spec({root:join(dir,'absent')}),options()),/目录/)
  saveConfig(store,{agents:{probe:{bin:'/bin/sh',args:['-c','cat >&2; echo "error: 敏感诊断" >&2; exit 4']}}})
  const c=work()
  await c.task
  const j=detail(store,c.id)
  assert.equal(j.status,'failed')
  assert.equal(j.dispatch.basis,'target_exit')
  assert.equal(j.dispatch.outcome,'failed')
  assert.match(j.error,/退出 4/)
  assert.doesNotMatch(j.error,/敏感诊断|离线机密样本/)
  assert.doesNotMatch(store.one("SELECT body FROM events WHERE source='agent' AND job=?",c.id).body,/敏感诊断|离线机密样本/)
})

function offlineChannel(beforeSend, replies, { controller = new AbortController(), readyExtra = '' } = {}) {
  const proc = Object.assign(new EventEmitter(), {
    stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
  })
  const gate='spm-offline'
  const task=runProcess({bin:'offline',args:[],runtime:'ssh',input:prompt,gate},{
    ...options(), signal:controller.signal, timeoutMs:1000, beforeSend,
    spawnChild() {
      queueMicrotask(()=>{
        proc.stderr.write('banner\nspm-off')
        proc.stderr.write('line:ready\n'+readyExtra)
        proc.stdout.write('内容')
        for (const text of replies) proc.stderr.write(text)
        proc.emit('close',0,null)
      })
      return proc
    },
  })
  return {proc,task}
}

test('放行前结构化 stdout 无权发送任务，可靠退出与取消竞争时仍接收管道尾部',async()=>{
  for (const early of [true,false]) {
    const ctrl=new AbortController()
    let sent=0
    const rows=[]
    const child=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    })
    const input={bin:'offline',args:[],runtime:'ssh',input:prompt,gate:'spm-test',protocol:'codex'}
    const task=runProcess(input,{...options(),agent:'codex',signal:ctrl.signal,
      beforeSend:()=>sent++,onEvent:e=>rows.push(e),spawnChild:()=>child})
    if(early) child.stdout.write(codexFrames)
    child.stderr.write('\nspm-test:ready\n')
    child.stdout.write(codexFrames.slice(0,-30))
    child.stderr.write('\nspm-test:exit:0\n')
    ctrl.abort(new Error('同时取消'))
    child.stdout.write(codexFrames.slice(-30))
    child.emit('close',0,null)
    if(early) {
      await assert.rejects(task,/放行前/)
      assert.equal(sent,0)
      assert.equal(rows.length,0)
      assert.equal(child.stdin.readableLength,0)
    } else {
      assert.equal(await task,'已检查 🍃 中文 "引号" & <标记>\n第二行')
      assert.equal(sent,1)
      assert.equal(rows.at(-1).type,'agent_completed')
    }
  }
})

test('容器进程就绪后等待身份复核，取消、重复就绪、提前输出或断开时不发放许可',async()=>{
  for (const reason of ['cancel','duplicate','output','close']) {
    const ctrl=new AbortController()
    const check=Promise.withResolvers()
    let sent=0, probes=0
    const supervision={checkContainer:()=>{probes++;return check.promise},stopContainer:async()=>{}}
    const child=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    })
    const spec={bin:'offline',args:[],runtime:'docker',input:prompt,gate:'group',protocol:'text',supervision}
    const task=runProcess(spec,{...options(),signal:ctrl.signal,beforeSend:()=>sent++,spawnChild:()=>child})
    const rejected=assert.rejects(task)
    child.stderr.write('\ngroup:ready:123:456\n')
    assert.equal(probes,1)
    if (reason==='cancel') ctrl.abort()
    if (reason==='duplicate') child.stderr.write('\ngroup:ready:321:654\n')
    if (reason==='output') child.stdout.write('early')
    if (reason==='close') child.emit('close',0,null)
    check.resolve()
    await new Promise(resolve=>setImmediate(resolve))
    if (reason!=='close') child.emit('close',0,null)
    await rejected
    assert.equal(supervision.pid,123)
    assert.equal(probes,1)
    assert.equal(sent,0)
    assert.equal(child.stdin.readableLength,0)
  }
})

test('仅按顺序收到一次完整就绪与合法退出码时才采信目标终态', async ()=>{
  const sent=[]
  const permit=()=>sent.push(true)
  const end='\nspm-offline:exit:0\n'
  const early=offlineChannel(permit,[],{readyExtra:end})
  await assert.rejects(early.task,/就绪|退出|协议/)
  assert.equal(early.proc.stdin.readableLength,0)
  assert.equal(sent.length,0)
  for (const replies of [
    [end,end], ['\nspm-offline:exit:256\n'], ['\nspm-offline:exit:000\n'],
    ['\nspm-offline:ready\n',end], [end,'x'.repeat(9000),end],
    ['\nspm-offline:exit:0'], [end,'其他输出\n'],
  ]) {
    const { task }=offlineChannel(permit,replies)
    await assert.rejects(task,e=>!e.evidence && /退出|协议/.test(e.message))
  }
  assert.equal(await offlineChannel(permit,['日志\nspm-of','fline:ex','it:0','\n']).task,'内容')
  await assert.rejects(offlineChannel(permit,['\nspm-offline:exit:255\n']).task,
    e=>e.evidence==='target_exit' && /退出 255/.test(e.message))
})

test('就绪后的同步授权复核耗尽时间或被取消时，仍不能向 stdin 写许可和正文', async t=>{
  let time=Date.now()
  t.mock.method(Date,'now',()=>time)
  for (const reason of ['超时','取消']) {
    const controller=new AbortController()
    const {task,proc}=offlineChannel(()=>{
      if (reason==='超时') time+=1001
      else controller.abort(new Error('取消'))
    },[],{controller})
    await assert.rejects(task,new RegExp(reason))
    assert.equal(proc.stdin.readableLength,0)
  }
})

test('派发事务内超时回滚容器绑定和引用计数，不留下已发送标记', async t=>{
  const {store,target,work,note,configure,commands}=transport(t)
  saveSpace(store,target)
  const n=note('api','部署前提')
  configure({drop:true})
  let time=Date.now()
  t.mock.method(Date,'now',()=>time)
  const run=store.run.bind(store)
  t.mock.method(store,'run',(sql,...params)=>{
    const result=run(sql,...params)
    if (sql.includes('SET hits=hits+1')) time+=store.config.timeoutSeconds*1000
    return result
  })
  const a=work()
  await a.task
  const job=detail(store,a.id)
  assert.equal(job.status,'failed')
  assert.equal(job.execution.issue,'timeout')
  assert.equal(job.dispatch.basis,'not_sent')
  assert.equal(job.dispatch.dispatched,null)
  assert.equal(store.space('api').containerId,'')
  assert.equal(store.one('SELECT hits FROM notes WHERE id=?',n.id).hits,0)
  assert.equal(job.inputs,'[]')
  assert.ok(!commands().some(c=>c.received))
})

test('超时后就绪消息先于定时器送达，也不能放行任务', async t=>{
  let clock=Date.now(), sent=0
  t.mock.method(Date,'now',()=>clock)
  const proc=Object.assign(new EventEmitter(),{
    stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
  })
  const gate='spm-offline'
  await assert.rejects(runProcess({bin:'offline',args:[],runtime:'ssh',input:prompt,gate},{
    ...options(), timeoutMs:1000, beforeSend:()=>sent++,
    spawnChild(){
      queueMicrotask(()=>{
        clock+=1001
        proc.stderr.write('\n'+gate+':ready\n')
        proc.emit('close',1,null)
      })
      return proc
    },
  }),/超时.*未发送/)
  assert.equal(sent,0)
  assert.equal(proc.stdin.readableLength,0)
})

test('真实超时在放行前注明未发送，放行后只结束连接并继续保护资源', {timeout:15000}, async t=>{
  const {store,target,work,configure,commands}=transport(t)
  saveSpace(store,target)
  saveConfig(store,{timeoutSeconds:1})
  configure({delay:8000})
  const before=work()
  await before.task
  const preflight=detail(store,before.id)
  assert.equal(preflight.status,'failed')
  assert.equal(preflight.execution.issue,'timeout')
  assert.equal(preflight.dispatch.dispatched,null)
  assert.equal(preflight.dispatch.basis,'not_sent')
  assert.match(preflight.error,/超时.*未发送/)
  assert.equal(store.space('api').containerId,'')

  saveConfig(store,{timeoutSeconds:4})
  configure({drop:true,linger:10000})
  const after=work()
  await after.task
  const held=detail(store,after.id)
  assert.equal(commands().filter(c=>c.received).length,1)
  assert.equal(held.status,'unverified')
  assert.equal(held.execution.issue,'timeout')
  assert.equal(held.dispatch.connection,'timeout')
  assert.equal(held.dispatch.containerId,containerId)
  assert.equal(held.dispatch.released,null)
  assert.match(held.error,/超时.*未收到目标退出状态/)
  const next=queue(store)
  assert.equal(claim(store),undefined)
  assert.ok(detail(store,next.id).execution.reasons.some(r=>r.code==='unverified' && r.job===after.id))
})

function isolatedCli(t, {root, home, store}) {
  const client=fixtureClient(root,['ssh','docker'])
  // Approval and both daemon generations must see the same fake passEnv
  // value. A changed provider configuration has its own negative test.
  const env = { HOME:root, SUPER_POKEMON_HOME:home, PATH:root+':/usr/bin:/bin', EXTRA_PRIVATE:process.env.EXTRA_PRIVATE }
  const run=(args,expected=0,extra={})=>{
    const result=spawnSync(client,[cli,...args],{ cwd:root,timeout:5000,env:{...env,...extra},encoding:'utf8' })
    assert.equal(result.status,expected,result.stderr)
    return expected ? result.stderr : result.stdout ? JSON.parse(result.stdout) : null
  }
  const processes = new Set()
  const start = async () => {
    const last = store.services().daemon?.owner
    const child = spawn(client,[cli,'start','--headless'],{ cwd:root,env,stdio:['ignore','ignore','pipe'] })
    processes.add(child)
    let logs=''
    child.stderr.on('data',data=>{logs+=data})
    const exited=once(child,'exit')
    await until(()=>store.services().daemon?.owner && store.services().daemon.owner!==last)
    return async (signal='SIGTERM') => {
      child.kill(signal)
      const [code, exitSignal]=await exited
      if (signal==='SIGTERM') assert.equal(code,0,logs)
      else assert.equal(exitSignal,signal)
      processes.delete(child)
      assert.doesNotMatch(logs,/离线机密样本|private-key|local-only/)
    }
  }
  t.after(()=>{ for(const child of processes) child.kill('SIGKILL') })
  return {run,start}
}

test('后台被强制终止时独立的本机执行进程仍能写入，重启不能据此释放目录', {timeout:20000}, async t=>{
  const tree=transport(t)
  const {store,local,probe}=tree
  const {start,run}=isolatedCli(t,tree)
  const child=`
    import { readFileSync, writeFileSync, existsSync } from 'node:fs'
    readFileSync(0)
    writeFileSync('started','')
    const end=Date.now()+12000
    while (!existsSync('finish') && Date.now()<end) {
      if (existsSync('ping')) writeFileSync('pong','')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25)
    }
    writeFileSync('stopped','')
  `
  saveConfig(store,{parallel:1,agents:{probe,slow:{bin:process.execPath,args:['--input-type=module','-e',child]}}})
  const s=local('api',{agent:'slow'})
  const file=name=>join(s.root,name)
  local('nested',{root:file('pkg'),agent:'probe'})
  local('other',{agent:'probe'})
  const a=queue(store), b=queue(store,'nested'), c=queue(store,'other')
  const crash=await start()
  let finish
  try {
    await until(()=>existsSync(file('started')))
    await crash('SIGKILL')
    writeFileSync(file('ping'),'')
    await until(()=>existsSync(file('pong')))
    finish=await start()
    await until(()=>store.job(c.id).status==='succeeded')
    assert.equal(store.job(a.id).status,'unverified')
    assert.equal(detail(store,a.id).dispatch.basis,null)
    assert.equal(store.job(b.id).status,'queued')
    assert.ok(detail(store,b.id).execution.reasons.some(r=>r.code==='unverified' && r.job===a.id))
    writeFileSync(file('finish'),'')
    await until(()=>existsSync(file('stopped')))
    run(['verify',String(a.id),'--stopped'])
    await until(()=>store.job(b.id).status==='succeeded')
  } finally {
    writeFileSync(file('finish'),'')
    if (finish) await finish()
  }
})

test('CLI 不静默忽略审批中的安全选项，执行进程无权直接入队，回执不包含静态参数', t=>{
  const tree=transport(t)
  const {store,target}=tree
  const {run}=isolatedCli(t,tree)
  saveSpace(store,{...target,mode:'work',personal:true})
  const action=['ask','检查','--space','api','--run']
  for (const flags of [['--mode','plan'],['--no-personal'],['--policy','vault'],['--ref','docs.md'],
    ['--vault','/other'],['--agent',''],['--space','api']]) {
    assert.match(run([...action,...flags],1),/只能|重复|不能为空/)
  }
  assert.match(run(action,1,{SUPER_POKEMON_WORKER:'1'}),/无权/)
  assert.equal(run(['jobs']).length,0)
  const job=run(['ask','检查','--space','api'])
  const confirm=['approve',String(job.id)]
  assert.match(run([...confirm,'--mode','plan'],1),/只能/)
  assert.match(run([...confirm,'2'],1),/编号/)
  assert.match(run(confirm,1,{SUPER_POKEMON_WORKER:'1'}),/无权/)
  assert.match(run(['space','add','wrong','/srv','app','--ssh','node'],1),/工作目录/)
  assert.match(run(['verify',String(job.id),'--stopped','--space','wrong'],1),/不支持/)
  assert.match(run(['cancel',String(job.id),'--agent','wrong'],1),/不支持/)
  const approved=run(confirm)
  assert.equal(approved.status,'queued')
  assert.equal(approved.plan,undefined)
  assert.match(run(['job',String(job.id)]).plan,/EXTRA_PRIVATE/)
  assert.equal(run(['cancel',String(job.id)]).plan,undefined)
})

test('派发后强制终止独立后台，恢复时保留原容器占用，独立任务可用唯一名额', { timeout:25000 }, async t=>{
  const tree=transport(t)
  const {store,target,configure,commands,local,home}=tree
  const {run,start}=isolatedCli(t,tree)
  saveConfig(store,{parallel:1})
  saveSpace(store,{...target,resource:'shared'})
  local('mirror',{agent:'probe',resource:'shared'})
  local('independent',{agent:'probe'})
  const a=queue(store)
  const b=queue(store,'mirror')
  const c=queue(store,'independent')
  configure({drop:true,linger:2000})
  const crash=await start()
  await until(()=>commands().some(c=>c.received),8000)
  await crash('SIGKILL')
  assert.equal(store.job(a.id).status,'running')
  const finish=await start()
  await until(()=>store.job(c.id).status==='succeeded')
  assert.equal(store.job(a.id).status,'unverified')
  assert.equal(store.job(b.id).status,'queued')
  await until(()=>commands().some(c=>c.stopped))
  assert.equal(run(['monitor']).unverified[0].destination.containerId,containerId)
  assert.equal(run(['job',String(a.id)]).dispatch.connection,'interrupted')
  assert.equal(commands().filter(c=>c.received).length,1)
  await finish()
  writeFileSync(join(home,'config.json'),'{')
  assert.equal(run(['monitor']).blocked,true)
  assert.equal(run(['job',String(a.id)]).destination.containerId,containerId)
  assert.equal(run(['verify',String(a.id),'--stopped']).dispatch.basis,'verified')
  assert.equal(store.job(b.id).status,'queued')
  assert.match(run(['approve',String(a.id)],1),/config.json/)
})

test('本机 CLI 与独立 daemon 分发到 SSH + 模拟 Docker，失联跨重启阻塞别名，显式核实后才恢复', { timeout:30000 }, async t=>{
  const tree=transport(t)
  const {root,store,dir,configure,commands}=tree
  const {run,start}=isolatedCli(t,tree)
  const s=run(['space','add','remote',dir,'--ssh',host,'--docker','dev','--container-id',containerId,'--resource','project','--agent','probe'])
  assert.equal(s.kind,'ssh-docker')
  assert.equal(s.ssh,host)
  assert.equal(s.container,'dev')
  assert.equal(s.resource,'project')
  run(['space','add','mirror',dir,'--agent','probe','--resource','project'])
  run(['space','add','reject',dir,'--ssh',''],1)
  assert.match(run(['ask','错误选项','--ssh',host],1),/登记/)
  assert.match(run(['ask','指纹无效','--stamp','wrong'],1),/指纹/)
  const plan=run(['preview','remote',prompt])
  assert.equal(plan.destination.containerId,containerId)
  assert.equal(plan.agent,'probe')
  assert.match(plan.warning,/核实/)
  assert.equal(commands().length,0)
  const job=run(['ask',prompt,'--space','remote'])
  run(['space','edit','remote','--mode','work'])
  assert.match(run(['approve',String(job.id),'--stamp',plan.stamp],1),/预览/)
  const fresh=run(['preview','remote',prompt])
  run(['approve',String(job.id),'--stamp',fresh.stamp])
  const b=run(['ask','核对本机镜像','--space','mirror','--run'])
  configure({drop:true})
  const stop=await start()
  await until(()=>store.job(job.id).status==='unverified',7500)
  await stop()
  const secondStop=await start()
  const {unverified,queued}=run(['monitor'])
  assert.equal(unverified[0].destination.container,'dev')
  assert.equal(unverified[0].destination.ssh,host)
  assert.equal(queued[0].id,b.id)
  assert.ok(queued[0].reasons.some(r=>r.job===job.id && r.code==='unverified'))
  assert.equal(run(['job','1']).dispatch.outcome,'unknown')
  assert.match(run(['verify','1'],1),/确认/)
  assert.match(run(['verify','1','--stopped'],1,{SUPER_POKEMON_WORKER:'1'}),/无权/)
  assert.match(run(['verify','1','--stopped','--reason','password=test'],1),/凭据/)
  assert.match(run(['retry','1'],1),/核实/)
  const released=run(['verify','1','--stopped','--reason','已检查容器和工作目录'])
  assert.equal(released.dispatch.basis,'verified')
  assert.equal(released.dispatch.reason,'已检查容器和工作目录')
  assert.match(released.message,/未回滚/)
  assert.match(run(['verify','1','--stopped'],1),/待核实/)
  await until(()=>store.job(b.id).status==='succeeded')
  await secondStop()
  assert.equal(run(['retry','1']).status,'proposed')
  assert.equal(commands().filter(c=>c.received).length,1)
  assert.doesNotMatch(readFileSync(join(root,'commands.jsonl'),'utf8'),/离线机密样本/)
  assert.equal(claim(store),undefined)
})

test('本机自定义程序的 passEnv 变化时退回核对，进程间保留相同配置才可执行',async t=>{
  const tree=transport(t)
  const {store,local}=tree
  const {start}=isolatedCli(t,tree)
  local('cli',{agent:'probe'})
  process.env.EXTRA_PRIVATE='different-sample'
  const stale=queue(store,'cli')
  assert.doesNotMatch(stale.plan,/different-sample/)
  const stop=await start()
  try {
    await until(()=>store.job(stale.id).status==='proposed')
    assert.ok(!detail(store,stale.id).dispatch?.dispatched)
    process.env.EXTRA_PRIVATE='local-only'
    const renewed=approve(store,stale.id)
    assert.doesNotMatch(renewed.plan,/local-only/)
    await until(()=>store.job(renewed.id).status==='succeeded')
  } finally { await stop() }
})
