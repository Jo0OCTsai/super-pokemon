import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { existsSync, readFileSync, mkdirSync, readdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { fixture, until } from './fixture.mjs'
import { Store } from '../src/store.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { Workers } from '../src/execution.mjs'
import { browserLoginUrl } from '../src/tool-codex.mjs'
import { toolsFor } from '../src/tools.mjs'
import { ensureIdle, changeInstall, installation, installIdentity, managedPath, profilePath, release } from '../src/tool-install.mjs'
import { toolInstance, managedId, externalId } from '../src/tool-registry.mjs'
import { newSession, sendMessage, changeSession } from '../src/sessions.mjs'

const content=readFileSync(new URL('./fixtures/tool.cjs',import.meta.url),'utf8')
const secret='sk-thisisatestsecretvalue'
const clean=value=>assert.doesNotMatch(String(value),/sk-thisisatestsecretvalue|private_oauth_value|private\.example/)
function setup(t,instance=externalId) {
  const {store,home,root,local}=fixture(t)
  const project=local('weather',{agent:'pi'})
  const prior=process.env.PATH
  process.env.PATH=root+':/usr/bin:/bin'
  t.after(()=>{process.env.PATH=prior})
  const managed=instance===managedId
  const build={version:'0.180.0',slot:randomUUID()}
  const bin=managed?managedPath(store,build):join(root,'codex')
  const dir=dirname(bin)
  const configure=options=>writeFileSync(join(dir,'fixture'),JSON.stringify({
    project:project.root,managed,profile:profilePath(store),...options}))
  if (managed) {
    mkdirSync(profilePath(store),{mode:0o700,recursive:true})
    mkdirSync(dir,{mode:0o700,recursive:true})
    mkdirSync(join(dir,'../codex-path'))
    for (const name of ['codex-code-mode-host','../codex-path/rg']) writeFileSync(join(dir,name),'test',{mode:0o700})
    writeFileSync(join(root,'codex'),'#!/bin/sh\ntouch "'+root+'/fallback"\n',{mode:0o700})
  }
  writeFileSync(bin,'#!'+process.execPath+'\n'+content,{mode:0o700})
  configure({})
  if (managed) {
    build.identity=installIdentity(store,build)
    store.set('tools.codex.installation',{current:build})
  }
  const manager=toolsFor(store)
  const start=(action,extra={},open)=>perform(store,'toolStart',{action,instance,stamp:manager.status().stamp,confirm:true,...extra},open)
  const run=async(...args)=>{
    start(...args)
    await manager.op.done
    return toolInstance(store,instance)
  }
  const calls=()=>existsSync(join(dir,'calls'))?readFileSync(join(dir,'calls'),'utf8').trim().split('\n'):[]
  const input={space:'weather',agent:'codex',instance,prompt:'检查天气'}
  const dispatch=()=>{
    const view=perform(store,'context',input)
    return perform(store,'dispatch',{...input,stamp:view.stamp})
  }
  const finish=async()=>{
    const workers=new Workers(store)
    workers.tick()
    await Promise.all([...workers.active.values()].map(w=>w.task))
    await workers.close()
  }
  return {store,home,root,manager,configure,calls,start,run,bin,input,dispatch,finish}
}

test('工具 · 检测不运行，版本、账号和真实调用分开，检查与刷新不能产生费用',async t=>{
  const {store,calls,configure,run,manager,start}=setup(t)
  const catalog=manager.status()
  assert.equal(catalog.tools.find(v=>v.instance===externalId).state,'detected')
  assert.deepEqual(calls(),[])
  assert.throws(()=>start('verify'),/登录/)
  configure({version:'0.175.0'})
  assert.equal((await run('check')).state,'incompatible')
  assert.deepEqual(calls(),['version'])
  configure({broken:true})
  assert.equal((await run('check')).state,'unknown')
  configure({})
  assert.equal((await run('check')).state,'signedOut')
  configure({actor:'tester'})
  const result=await run('check')
  assert.equal(result.state,'signedIn')
  assert.equal(result.execution,'unverified')
  assert.throws(()=>start('login',{},()=>{}),/覆盖/)
  assert.throws(()=>start('verify',{confirm:false}),/确认/)
  assert.throws(()=>start('verify',{stamp:catalog.stamp}),/已改变/)
  assert.equal(calls().includes('probe'),false)
  assert.equal((await run('verify')).state,'verified')
  assert.equal((await run('check')).state,'verified')
  assert.equal(calls().filter(v=>v==='probe').length,1)
  assert.ok(!calls().some(v=>v.startsWith('thread/')))
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
  clean(JSON.stringify(snapshot(store)))
})

test('工具 · 官方浏览器登录可取消，忽略其他登录回执，重试后需重新读取账号',async t=>{
  const {manager,store,configure,calls,start,run}=setup(t)
  await run('check')
  let opened=false
  const first=start('login',{},()=>{opened=true})
  await until(()=>opened)
  assert.equal(manager.status().operation.phase,'loggingIn')
  assert.throws(()=>start('check'),/当前操作/)
  assert.throws(()=>manager.cancel(randomUUID()),/已结束/)
  const done=manager.op.done
  manager.cancel(first.operation.id)
  await done
  assert.ok(calls().includes('account/login/cancel'))
  assert.equal(manager.status().result.state,'loginCancelled')
  await run('check')
  configure({login:true})
  assert.equal((await run('login',{},()=>{})).state,'signedIn')
  assert.equal(calls().includes('probe'),false)
  clean(JSON.stringify(manager.status()))
  clean(JSON.stringify(store.many('SELECT * FROM settings')))
})

test('工具 · 官方登录地址只允许 HTTPS、授权端点与本机回调',()=>{
  const url='https://auth.openai.com/oauth/authorize?response_type=code&state=a&client_id=c&code_challenge=x&code_challenge_method=S256&redirect_uri=http://localhost:1455/auth/callback'
  assert.equal(browserLoginUrl(url),url)
  for(const bad of [url.replace('localhost','example.org'),url.replace('https:','http:'),url.replace('openai.com','openai.com.test'),url.replace('oauth/','fake/'),url+'&state=another'])
    assert.throws(()=>browserLoginUrl(bad))
})

test('工具 · 托管与外部隔离，凭据和授权地址不进入 SQLite、诊断或任务，禁止重复配置',async t=>{
  const {manager,store,home,run,calls,start}=setup(t,managedId)
  const undo=process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY='external-fixture'
  t.after(()=>{if (undo==null) delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=undo})
  assert.equal(manager.status().tools.filter(v=>v.id==='codex' && v.detected).length,2)
  assert.equal((await run('check')).account,'signedOut')
  assert.equal((await run('key',{key:secret})).method,'apiKey')
  assert.throws(()=>start('key',{key:secret}),/覆盖/)
  assert.equal((await run('verify')).state,'verified')
  assert.throws(()=>start('logout',{confirm:false}),/确认/)
  assert.equal((await run('logout')).state,'signedOut')
  assert.equal((await run('key',{key:secret})).state,'signedIn')
  clean(JSON.stringify([manager.status(),snapshot(store),calls()]))
  for(const name of readdirSync(home).filter(file=>file.startsWith('state.sqlite'))) clean(readFileSync(join(home,name)))
})

test('工具 · 默认模型变更须重新确认，主动指定模型不改写工具配置',async t=>{
  const {store,configure,run,dispatch,finish,calls,start}=setup(t)
  configure({actor:'tester',model:'model-a'})
  assert.equal((await run('check')).model,'model-a')
  assert.throws(()=>start('logout'),/托管账号/)
  assert.throws(()=>start('check',{model:secret}),/凭据/)
  const job=dispatch()
  configure({actor:'tester',model:'model-b'})
  await finish()
  assert.equal(store.job(job.id).status,'proposed')
  assert.ok(!calls().includes('task'))
  assert.equal((await run('check',{model:'model-c'})).model,'model-c')
  assert.equal((await run('check')).model,'model-b')
})

test('工具 · 额度、限频、网络、权限、未知错误分类，不自动重试或回显原始错误',async t=>{
  const {configure,run,manager,calls}=setup(t)
  configure({actor:'tester'})
  await run('check')
  const cases=[['insufficient_quota','quota'],['429','unknown'],['ECONNREFUSED','network'],['forbidden','permission'],['401','authFailed'],['?','unknown']]
  for (const [failure,state] of cases) {
    configure({failure,actor:'tester'})
    const t=await run('verify')
    assert.equal(t.state,state)
    assert.equal(t.available,false)
    clean(JSON.stringify(manager.status()))
  }
  assert.equal(calls().filter(a=>a==='probe').length,cases.length)
  configure({actor:'tester'})
  assert.equal((await run('verify')).state,'verified')
})

test('工具 · 保留 M1 草稿，确认绑定真实实例，首项任务完成验证且不改写项目',async t=>{
  const {store,home,input,run,configure,calls,finish,root}=setup(t,managedId)
  const plain={space:input.space,prompt:input.prompt}
  const view=perform(store,'projectPreview',plain)
  const {id}=perform(store,'projectDraft',{...plain,stamp:view.stamp})
  configure({actor:'tester'})
  await run('check')
  assert.equal(store.job(id).agent,null)
  const data={...input,id}
  const checked=perform(store,'context',data)
  assert.equal(checked.agentInfo.source,'managed')
  assert.throws(()=>perform(store,'dispatch',{...data,instance:null,stamp:checked.stamp}),/变化/)
  perform(store,'dispatch',{...data,stamp:checked.stamp})
  assert.throws(()=>ensureIdle(store),/任务/)
  assert.equal(JSON.parse(store.job(id).plan).tool.instance,managedId)
  await finish()
  assert.equal(store.job(id).status,'succeeded',store.job(id).error)
  assert.equal(store.space('weather').agent,'pi')
  assert.equal(calls().filter(k=>k==='task').length,1)
  assert.equal(calls().includes('probe'),false)
  assert.ok(!existsSync(join(root,'fallback')))
  const other=new Store(home)
  try { assert.equal(toolInstance(other,managedId).lastCheck.source,'task') }
  finally { other.close() }
  ensureIdle(store)
})

test('工具 · 账号或程序变化后退回待确认，不发送正文、不改派',async t=>{
  const {store,configure,run,dispatch,finish,bin,calls,root}=setup(t,managedId)
  configure({actor:'a'})
  await run('check')
  const job=dispatch()
  configure({actor:'b'})
  await finish()
  assert.equal(store.job(job.id).status,'proposed')
  assert.equal(perform(store,'job',{id:job.id}).route.instance,managedId)
  assert.equal(calls().includes('task'),false)
  await run('check')
  const next=dispatch()
  writeFileSync(bin,'invalid')
  await finish()
  assert.equal(store.job(next.id).status,'proposed')
  assert.equal(toolInstance(store,managedId).state,'damaged')
  assert.ok(!existsSync(join(root,'fallback')))
})

test('工具 · 绑定托管会话沿用审批驱动，归档前阻止更新、回退和卸载',async t=>{
  const {store,configure,run,input,finish,calls}=setup(t,managedId)
  configure({actor:'a'})
  await run('check')
  const session=newSession(store,{...input,text:'第一轮'})
  await finish()
  assert.equal(perform(store,'session',{id:session.id}).turns[0].status,'succeeded')
  sendMessage(store,{id:session.id,text:'第二轮'})
  await finish()
  assert.ok(calls().includes('thread/resume'))
  for(const action of ['repair','uninstall']) await assert.rejects(changeInstall(store,action,'0.180.0',{}),/归档/)
  changeSession(store,{id:session.id,action:'archive'})
  ensureIdle(store)
})

test('工具 · 下载地址只来自固定目录，取消、篡改、断网和晚到回执不替换旧安装',async t=>{
  const {store,bin,manager,start,root}=setup(t,managedId)
  const old=installation(store)
  const content=readFileSync(bin)
  const pin=release('0.180.0')
  assert.throws(()=>release('latest'))
  const mock=t.mock.method(globalThis,'fetch',async(url,{signal,redirect})=>{
    assert.equal(url,pin.url)
    assert.equal(redirect,'error')
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error())))
  })
  const change=()=>changeInstall(store,'repair',pin.version,{signal:new AbortController().signal})
  const op={signal:new AbortController().signal}
  const controller=new AbortController()
  const attempt=changeInstall(store,'repair',pin.version,{signal:controller.signal})
  controller.abort()
  await assert.rejects(attempt)
  mock.mock.mockImplementation(async url=>({url,status:200,body:[Buffer.from('foreign file')]}))
  await assert.rejects(change(),/校验失败/)
  mock.mock.mockImplementation(async url=>({url:url+'.test',status:200}))
  await assert.rejects(change(),/来源/)
  mock.mock.mockImplementation(async()=>{throw new TypeError('offline')})
  await assert.rejects(change())
  assert.deepEqual(installation(store),old)
  assert.deepEqual(readFileSync(bin),content)
  assert.throws(()=>start('install',{instance:externalId,version:pin.version}),/托管/)
  await changeInstall(store,'uninstall',null,op)
  assert.ok(!existsSync(bin))
  assert.ok(existsSync(join(root,'codex')))
  assert.ok(existsSync(profilePath(store)))
  assert.equal(manager.status().installed,null)
})

test('工具 · 拒绝演示、执行进程、同名自定义覆盖和托管目录链接',async t=>{
  const {store,manager,start,root,home}=setup(t)
  store.demo=true
  assert.throws(()=>start('check'),/真实工具/)
  store.demo=false
  const prior=process.env.SUPER_POKEMON_WORKER
  process.env.SUPER_POKEMON_WORKER='1'
  try { assert.throws(()=>start('check'),/真实工具/) }
  finally {
    if (prior===undefined) delete process.env.SUPER_POKEMON_WORKER
    else process.env.SUPER_POKEMON_WORKER=prior
  }
  store.config.agents.codex={bin:join(root,'codex'),args:[]}
  assert.ok(!manager.status().tools.some(t=>t.connected))
  assert.throws(()=>start('check'),/接入/)
  delete store.config.agents.codex
  symlinkSync(root,join(home,'ai-tools'))
  await assert.rejects(changeInstall(store,'install','0.180.0',{}),/目录/)
})
