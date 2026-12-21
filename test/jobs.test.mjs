import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, until } from './fixture.mjs'
import { Store } from '../src/store.mjs'
import { saveConfig } from '../src/settings.mjs'
import { defaults } from '../src/common.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { submit, approve, claim, retry, cancel, recover, settle } from '../src/jobs.mjs'
import { Workers, adapter, launchSpec, runProcess, quote, childEnvironment, ExecutionTimeout } from '../src/execution.mjs'
import { acquire } from '../src/daemon.mjs'
const add=(store,space='api',prompt='分析目录')=>approve(store,submit(store,{space,prompt}).id)
test('多客户端争用时只有一个值守者，父子目录互斥，另一个项目可并行',t=>{
  const {store,home,local}=fixture(t)
  const s=local()
  local('nested',{root:join(s.root,'tools')})
  local('other')
  const other=new Store(home)
  try {
    const release=acquire(store)
    assert.equal(acquire(other),null)
    release()
    const unlock=acquire(other)
    assert.equal(typeof unlock,'function')
    unlock()
    const a=add(store), b=add(store,'nested'), c=add(store,'api'), d=add(store,'other')
    assert.throws(()=>approve(other,a.id),/重复分发/)
    assert.throws(()=>saveSpace(other,{id:'api',mode:'work'},true),/排队/)
    store.set('paused',true)
    assert.equal(claim(other),undefined)
    store.set('paused',false)
    assert.equal(claim(other).id,a.id)
    assert.equal(claim(store).id,d.id)
    assert.equal(claim(other),undefined)
    settle(store,d.id,'succeeded','好')
    assert.equal(claim(other),undefined)
    settle(other,a.id,'succeeded','好')
    assert.equal(claim(store).id,b.id)
    assert.equal(claim(other),undefined)
    recover(store)
    assert.equal(other.job(b.id).status,'interrupted')
    assert.equal(claim(store).id,c.id)
    assert.equal(claim(store),undefined)
    const replacement=retry(store,b.id,'先核对现场')
    assert.equal(replacement.parent,b.id)
    assert.equal(replacement.status,'proposed')
    assert.match(replacement.prompt,/先核对现场/)
  } finally { other.close() }
})
test('已确认的程序被覆盖后重新提请确认，未确认与队列中的任务均可取消',t=>{
  const {store,local}=fixture(t)
  local()
  const a=add(store)
  store.config.agents.codex={bin:'testcli',args:[]}
  assert.equal(claim(store),undefined)
  assert.equal(store.job(a.id).status,'proposed')
  assert.match(store.job(a.id).reason,/配置/)
  assert.equal(cancel(store,a.id).status,'cancelled')
  const b=add(store)
  assert.equal(cancel(store,b.id).status,'cancelled')
  assert.equal(claim(store),undefined)
  assert.throws(()=>submit(store,{space:'api',prompt:'GH_TOKEN=sampletext'}),/凭据/)
  assert.throws(()=>submit(store,{space:'api',prompt:'a'.repeat(6001)}))
})
test('后台先写入引用索引再启动，暂停或配置异常时仍可以中止执行', async t=>{
  const {store,local,note}=fixture(t)
  local()
  note('api','接口测试规则')
  let invoked=0
  const workers=new Workers(store,async(spec,{signal})=>{
    invoked++
    assert.match(spec.input,/接口测试规则/)
    await delay(2000,undefined,{signal})
    return '不应看到'
  })
  const a=add(store)
  workers.tick(true)
  assert.equal(invoked,0)
  workers.tick()
  assert.equal(invoked,1)
  assert.equal(JSON.parse(store.job(a.id).inputs)[0].id,1)
  cancel(store,a.id)
  workers.tick(true)
  await until(()=>store.job(a.id).status==='cancelled')
  const b=add(store)
  workers.tick()
  await workers.close()
  assert.equal(store.job(b.id).status,'interrupted')
})
test('内置六种预设具有分析和工作模式，远程任务内容保持在 stdin',t=>{
  const {store,local}=fixture(t)
  const s=local()
  const prompt='有引号 " 单引号 \' $HOME $(pwd) \n ** 中文'
  for(const agent of store.agents) {
    const plan=adapter(store.config,agent,s)
    const work=adapter(store.config,agent,{...s,mode:'work'})
    assert.notDeepEqual(plan,work)
    const spec=launchSpec(store.config,s,agent,prompt)
    assert.equal(spec.cwd,s.root)
    assert.equal(spec.env.SUPER_POKEMON_WORKER,'1')
    assert.equal(plan.argv?spec.args.at(-1):spec.input,prompt)
    for(const kind of ['ssh','docker']) {
      const root="/work/a' b与中文", remote=launchSpec(store.config,{kind,root,target:'dev',mode:'plan'},agent,prompt)
      assert.equal(remote.input,prompt)
      assert.ok(!remote.args.some(a=>a.includes(prompt)))
      if (kind==='ssh') {
        assert.ok(remote.args.at(-1).includes(quote(root)))
        assert.ok(remote.args.includes('StrictHostKeyChecking=yes'))
        assert.ok(remote.args.includes('ForwardAgent=no'))
      } else assert.ok(remote.args.includes(root))
    }
  }
  assert.throws(()=>adapter(defaults(),'unregistered'))
  assert.throws(()=>launchSpec(defaults(),{kind:'ssh',target:'-bad',root:'/tmp'},'pi',prompt),/SSH/)
})
test('进程环境只按运行端转交所需变量，清理相对 PATH 和多余凭据',()=>{
  const from={OPENAI_API_KEY:'example',ANTHROPIC_API_KEY:'anthropic',AWS_SECRET_ACCESS_KEY:'private',
    HOME:'/home/me',SUPER_POKEMON_HOME:'/private',SSH_AUTH_SOCK:'/sock',PATH:'/bin:.:bin::/usr/bin',CUSTOM:'ok',
    NODE_OPTIONS:'do not inherit',LARK_APP_SECRET:'must not be forwarded'}
  assert.deepEqual(childEnvironment({runtime:'codex'},from),{
    OPENAI_API_KEY:'example',HOME:'/home/me',PATH:'/bin:/usr/bin',NO_COLOR:'1'})
  assert.deepEqual(childEnvironment({runtime:'custom',passEnv:['CUSTOM']},from),{
    CUSTOM:'ok',HOME:'/home/me',PATH:'/bin:/usr/bin',NO_COLOR:'1'})
  assert.deepEqual(childEnvironment({runtime:'ssh'},from),{
    SSH_AUTH_SOCK:'/sock',HOME:'/home/me',PATH:'/bin:/usr/bin',NO_COLOR:'1'})
})
test('本地真实进程 stdin、异常、取消、超时、输出上限',async t=>{
  const {root}=fixture(t)
  const run=(code,options={})=>runProcess({bin:process.execPath,args:['-e',code],cwd:root,input:'来自SuperPokemon\n$ENV *'},
    {agent:'probe',timeoutMs:3000,signal:new AbortController().signal,...options})
  assert.equal(await run('process.stdin.pipe(process.stdout)'),'来自SuperPokemon\n$ENV *')
  await assert.rejects(run('process.exit(0)'),/未返回内容/)
  await assert.rejects(run('process.stderr.write("401 unauthorized");process.exit(1)'),/登录/)
  await assert.rejects(run('process.stdout.write("a".repeat(2000005))'),/2 MB/)
  await assert.rejects(run('setInterval(()=>{},500)',{timeoutMs:55}),e=>e instanceof ExecutionTimeout && /超时/.test(e.message))
  const controller=new AbortController()
  const proc=run('setInterval(()=>{},500)',{signal:controller.signal})
  controller.abort(new Error('测试取消'))
  await assert.rejects(proc,/测试取消/)
  await assert.rejects(runProcess({bin:join(root,'不存在'),args:[],input:''},
    {agent:'test',signal:new AbortController().signal,timeoutMs:200}),/找不到/)
})

test('取消时本机父进程先退出且子进程关闭了管道，仍须终止同组的残留写入者', {skip:process.platform==='win32'}, async t=>{
  const {root}=fixture(t)
  const controller=new AbortController()
  const marker=join(root,'child.pid')
  const child=[
    'process.on("SIGTERM",()=>{})',
    'require("node:fs").writeFileSync("child.pid",String(process.pid))',
    'setTimeout(()=>process.exit(0),10000)',
  ].join('\n')
  const parent='require("node:child_process").spawn(process.execPath,["-e",'+JSON.stringify(child)+'],{stdio:"ignore"})'
  const task=runProcess({bin:process.execPath,args:['-e',parent],cwd:root,input:''},
    {agent:'probe',signal:controller.signal,timeoutMs:8000})
  await until(()=>existsSync(marker) && readFileSync(marker,'utf8'))
  const pid=Number(readFileSync(marker,'utf8'))
  const gone=()=>{
    try {process.kill(pid,0);return false}
    catch (e) {return e.code==='ESRCH'}
  }
  try {
    controller.abort(new Error('本机取消'))
    await assert.rejects(task,/本机取消/)
    await until(gone,1200)
  } finally {
    if(!gone()) process.kill(pid,'SIGKILL')
  }
})

test('本机已知正常退出，输出管道关闭前的取消不丢失结果',async t=>{
  const {root}=fixture(t)
  const controller=new AbortController()
  const result=await runProcess({bin:process.execPath,args:['-e','console.log("真实结果")'],cwd:root,input:''},{
    agent:'probe',signal:controller.signal,timeoutMs:5000,
    spawnChild(...args){
      const proc=spawn(...args)
      proc.once('exit',()=>controller.abort(new Error('迟到取消')))
      return proc
    },
  })
  assert.ok(controller.signal.aborted)
  assert.equal(result,'真实结果')
})

test('本机派发事务中目录被替换，回滚派发标记与引用，拒绝在新目录执行', {skip:process.platform==='win32'},async t=>{
  const {root,store,local,note}=fixture(t)
  saveConfig(store,{agents:{probe:{bin:process.execPath,args:['-e','require("fs").writeFileSync("started","1");console.log("ran")']}}})
  for (const kind of ['link','directory']) {
    const space=local(kind,{agent:'probe',policy:'vault'})
    const n=note(kind,'检查工作目录')
    const a=add(store,kind)
    const replacement=join(root,'other-'+kind)
    mkdirSync(replacement)
    const run=store.run
    let changed=false
    store.run=function(sql,...params) {
      const result=run.call(this,sql,...params)
      if (!changed && sql.startsWith('UPDATE job_dispatch SET dispatched=')) {
        changed=true
        renameSync(space.root,space.root+'-old')
        if (kind==='link') symlinkSync(replacement,space.root)
        else mkdirSync(space.root)
      }
      return result
    }
    try {
      const workers=new Workers(store)
      workers.tick()
      await workers.active.get(a.id).task
    } finally {store.run=run}
    assert.ok(changed)
    assert.ok(!existsSync(join(space.root,'started')))
    assert.equal(store.job(a.id).status,'proposed')
    assert.equal(store.job(a.id).inputs,'[]')
    assert.equal(store.one('SELECT hits FROM notes WHERE id=?',n.id).hits,0)
    assert.equal(store.one('SELECT * FROM job_dispatch WHERE job=?',a.id),undefined)
  }
})

test('本机父进程正常返回后仍有同组进程写入，保留目录且不擅自杀死该进程', {skip:process.platform==='win32'},async t=>{
  const {store,local}=fixture(t)
  const child=`const fs=require('node:fs')
    fs.writeFileSync('child.pid',String(process.pid))
    setInterval(()=>fs.appendFileSync('progress','.'),75)
    setTimeout(()=>process.exit(0),10000)`
  const parent=`require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(child)}],{stdio:'ignore'}).unref()
    console.log('父进程完成')`
  saveConfig(store,{agents:{probe:{bin:process.execPath,args:['-e',parent]}}})
  const {root}=local('api',{agent:'probe'})
  const a=add(store), b=add(store)
  const workers=new Workers(store)
  workers.tick()
  const task=workers.active.get(a.id).task
  const marker=join(root,'child.pid'), progress=join(root,'progress')
  const pid=Number(await until(()=>existsSync(marker) && readFileSync(marker,'utf8')))
  try {
    await task
    const length=existsSync(progress)?readFileSync(progress).length:0
    await until(()=>existsSync(progress) && readFileSync(progress).length>length)
    assert.equal(store.job(a.id).status,'unverified')
    assert.equal(claim(store),undefined)
    assert.equal(store.job(b.id).status,'queued')
  } finally {
    try {process.kill(pid,'SIGKILL')} catch(e){if(e.code!=='ESRCH') throw e}
    await workers.close()
  }
})

test('返回的候选笔记类型错误或清理控制符后出现凭据时，不影响可靠完成和资源释放', t=>{
  const {store,local}=fixture(t)
  local()
  for(const candidate of [{kind:['memory'],body:'不应收录'},{kind:'memory',body:'to\u0001ken=private'}]) {
    const a=add(store)
    claim(store)
    const result=settle(store,a.id,'succeeded','核对完成\nSUPER_POKEMON_NOTE '+JSON.stringify(candidate))
    assert.equal(result.status,'succeeded')
    assert.match(result.result,/核对完成/)
    assert.ok(store.one('SELECT released FROM job_dispatch WHERE job=?',a.id).released)
    assert.equal(store.one('SELECT count(*) n FROM notes').n,0)
  }
})
test('Docker 上下文指向远端时禁止送出任务内容',async t=>{
  const {root}=fixture(t)
  const spec=launchSpec(defaults(),{kind:'docker',target:'dev',root},'pi','私密任务正文')
  const old=process.env.DOCKER_HOST, context=process.env.DOCKER_CONTEXT
  try {
    delete process.env.DOCKER_CONTEXT
    process.env.DOCKER_HOST='tcp://localhost:12345'
    await assert.rejects(runProcess(spec,{agent:'pi',timeoutMs:500,signal:new AbortController().signal,spawnChild(){assert.fail()}}),/只允许本地 Docker/)
  } finally {
    if(old!==undefined) process.env.DOCKER_HOST=old
    else delete process.env.DOCKER_HOST
    if(context!==undefined) process.env.DOCKER_CONTEXT=context
  }
})

test('工作台批准前复核引用和个人权限，预览失效时不产生多余队列任务',async t=>{
  const {perform}=await import('../src/app.mjs')
  const {writeFileSync}=await import('node:fs')
  const {store,local}=fixture(t)
  const s=local('api',{}, {'AGENTS.md':'规范一'})
  const data={prompt:'梳理规范',space:'api',agent:'pi'}
  const old=perform(store,'context',data)
  writeFileSync(join(s.root,'AGENTS.md'),'规范二')
  assert.throws(()=>perform(store,'dispatch',{...data,stamp:old.stamp}),/核对/)
  const next=perform(store,'context',data)
  saveSpace(store,{id:'api',personal:true},true)
  assert.throws(()=>perform(store,'dispatch',{...data,stamp:next.stamp}),/核对/)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
  const final=perform(store,'context',data)
  assert.equal(final.space.personal,true)
  assert.equal(perform(store,'dispatch',{...data,stamp:final.stamp}).status,'queued')
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
})
