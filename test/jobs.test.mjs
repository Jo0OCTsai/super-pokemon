import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, until } from './fixture.mjs'
import { Store } from '../src/store.mjs'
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
