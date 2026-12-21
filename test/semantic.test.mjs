import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture } from './fixture.mjs'
import { configAt } from '../src/common.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { receive } from '../src/events.mjs'
import { command } from '../src/plugin.mjs'
import { claim, submit, approve, feedback, settle, cancel, retry } from '../src/jobs.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { setSemanticRouting, saveConfig } from '../src/settings.mjs'
import { ExecutionTimeout } from '../src/execution.mjs'
import { parseRoute, semanticRouter } from '../src/semantic.mjs'

const prompt='给第一次来的同事写个上手指南'
const why='新用户指引属于产品手册的维护范围'
const answer=(patch={})=>JSON.stringify({space:'guide',confidence:0.91,reason:why,...patch})
const enabled={enabled:true,agent:'codex',spaces:['api','guide']}
const request=(store,edits={})=>perform(store,'semanticSuggest',{prompt,...edits})
const detail=(store,id)=>perform(store,'job',{id})
const dispatch=(store,values)=>perform(store,'dispatch',{...values,stamp:perform(store,'context',values).stamp})
function scene(t) {
  const f=fixture(t)
  const api=f.local('api',{keywords:'分页 查询',summary:'移动端内容服务',personal:true},{'AGENTS.md':'项目私有规则'})
  saveSpace(f.store,{id:'guide',kind:'ssh',target:'private-server',root:'/private/handbook',
    agent:'claude',label:'山野',summary:'维护产品手册和发布记录',keywords:'文档 查询',refs:['private-ref.md']})
  f.local('hidden',{summary:'不应传给路由的敏感项目'})
  const router=semanticRouter(f.store)
  const calls=[]
  router.run=async(spec,options)=>{ calls.push({spec,options}); return answer() }
  return {...f,api,router,calls}
}

test('旧配置默认关闭，设置必须明确授权候选，不能使用自定义路由器',t=>{
  const {store,home}=scene(t)
  const file=join(home,'config.json')
  writeFileSync(file,JSON.stringify({parallel:3,otherSetting:42}))
  assert.deepEqual(configAt(home).semanticRouting,{enabled:false,agent:'codex',spaces:[]})
  for(const bad of [null,true,[],{...enabled,enabled:1},{...enabled,agent:'evil'},{...enabled,spaces:'api'},
    {...enabled,spaces:[]},{...enabled,spaces:['api','api']},{...enabled,spaces:['personal']},
    {...enabled,spaces:['sk-abcdefghijklm']},{...enabled,spaces:Array.from({length:13},(_,i)=>'api'+i)}]) {
    writeFileSync(file,JSON.stringify({semanticRouting:bad}))
    assert.throws(()=>configAt(home),/语义路由/)
  }
  writeFileSync(file,JSON.stringify({parallel:3,otherSetting:42}))
  assert.throws(()=>setSemanticRouting(store,{...enabled,spaces:['missing']}),/未登记/)
  saveConfig(store,{agents:{pi:{bin:'custom',args:[]}}})
  assert.throws(()=>perform(store,'semanticRouting',{...enabled,agent:'pi'}),/覆盖/)
  perform(store,'semanticRouting',{...enabled,extra:'ignored'})
  assert.deepEqual(configAt(home).semanticRouting,enabled)
  assert.deepEqual(snapshot(store).semanticRouting,enabled)
  assert.equal(configAt(home).parallel,3)
  assert.equal(configAt(home).otherSetting,42)
  assert.equal(JSON.parse(readFileSync(file,'utf8')).agents.pi.bin,'custom')
})

test('规则优先，关闭、空库、直接指定、强匹配、凭据和外部入口都不调用模型',async t=>{
  const {store,api,calls}=scene(t)
  assert.equal((await request(store)).route.code,'weak')
  setSemanticRouting(store,enabled)
  assert.equal(perform(store,'suggest',{prompt}).code,'weak')
  assert.equal((await request(store,{space:'api'})).route.kind,'direct')
  assert.equal((await request(store,{prompt:'更新分页'})).route.space,'api')
  assert.equal((await semanticRouter(store).suggest({prompt,cwd:api.root})).route.space,'api')
  for(const text of ['', 'my_token=secret_string','x'.repeat(6001)]) {
    await assert.rejects(request(store,{prompt:text}),/长度和敏感信息/)
  }
  const external=receive(store,'feishu',{key:'m',title:'测试',task:{prompt,routeToken:'fake',semantic:true,run:true}})
  const dsh=command(store,{rawInput:'send '+prompt})
  assert.equal(dsh.kind,'success')
  assert.equal(external.space,null)
  assert.equal(detail(store,external.id).route.recommendation.kind,'rules')
  assert.equal(perform(store,'propose',{prompt,route:{kind:'semantic',space:'api'}}).space,null)
  assert.equal(claim(store),undefined)
  const empty=fixture(t).store
  saveConfig(empty,{semanticRouting:enabled})
  semanticRouter(empty).run=async()=>{ calls.push('unreachable') }
  assert.equal((await request(empty)).route.code,'empty')
  assert.equal(calls.length,0)
})

test('授权变化不会切换到未预览的路由器，演示只在内存启用并模拟建议',async t=>{
  const {store,home,calls,local}=scene(t)
  setSemanticRouting(store,enabled)
  await assert.rejects(request(store,{expected:{...enabled,agent:'pi'}}),/失效/)
  await assert.rejects(request(store,{expected:{...enabled,spaces:['api']}}),/失效/)
  setSemanticRouting(store,{...enabled,enabled:false})
  store.demo=true
  local('notes',{summary:'产品手册'})
  perform(store,'semanticRouting',{...enabled,spaces:['notes']})
  const {route}=await request(store,{expected:store.config.semanticRouting})
  assert.equal(route.space,'notes')
  assert.equal(configAt(home).semanticRouting.enabled,false)
  assert.equal(calls.length,0)
})

test('草稿仅在本机预览实际候选，发送前核对任务、名片、规则和授权',async t=>{
  const {store,calls}=scene(t)
  const preview=(text=prompt)=>perform(store,'suggest',{prompt:text,withScope:true})
  assert.deepEqual(preview(),{route:perform(store,'suggest',{prompt})})
  setSemanticRouting(store,enabled)
  assert.equal(preview('优化分页').scope,undefined)
  const {scope}=preview()
  assert.equal(scope.agent,enabled.agent)
  assert.deepEqual(scope.cards.map(s=>s.id).sort(),enabled.spaces)
  assert.doesNotMatch(JSON.stringify(scope),/private|私有|hidden|敏感项目|claude|ssh/)
  const ask=()=>request(store,{scopeStamp:scope.stamp})
  await assert.rejects(request(store,{prompt:'改一改',scopeStamp:scope.stamp}),/失效/)
  saveSpace(store,{id:'guide',summary:'改过的工作区用途'},true)
  await assert.rejects(ask(),/失效/)
  const updated=preview()
  saveSpace(store,{id:'hidden',keywords:'同事'},true)
  await assert.rejects(request(store,{scopeStamp:updated.scope.stamp}),/失效/)
  const tie=preview('查询')
  assert.equal(tie.route.code,'tie')
  setSemanticRouting(store,{...enabled,spaces:['api','hidden']})
  await assert.rejects(request(store,{prompt:'查询',scopeStamp:tie.scope.stamp}),/失效/)
  assert.deepEqual(preview('查询').scope.cards.map(s=>s.id),['api'])
  setSemanticRouting(store,{...enabled,spaces:['hidden']})
  assert.deepEqual(preview('查询').scope.cards,[])
  assert.equal(calls.length,0)
  setSemanticRouting(store,enabled)
  const current=preview('查询')
  const result=await request(store,{prompt:'查询',scopeStamp:current.scope.stamp})
  assert.deepEqual(JSON.parse(calls[0].spec.input.split('\n').at(-1)).workspaces,current.scope.cards)
  assert.equal(result.route.space,'guide')
  assert.ok(!JSON.stringify(result.route).includes('cards'))
})

test('弱匹配只发送授权摘要，单次建议在预览、保存和手动改派后可追溯',async t=>{
  const {store,note,calls,root}=scene(t)
  note('personal','个人私密资料')
  note('api','工作区私密知识')
  setSemanticRouting(store,enabled)
  const {route,token}=await request(store,{agent:'pi',spaces:['hidden'],router:'malicious'})
  assert.equal(route.kind,'semantic')
  assert.equal(route.space,'guide')
  assert.equal(route.agent,'claude')
  assert.equal(route.agentSource,'workspace')
  assert.equal(route.router,'codex')
  assert.equal(route.confidence,0.91)
  assert.deepEqual(route.rules,{code:'weak',score:0,margin:0})
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
  const {spec,options}=calls[0]
  assert.equal(existsSync(spec.cwd),false)
  assert.equal(options.timeoutMs,30000)
  assert.equal(spec.env.SUPER_POKEMON_WORKER,'1')
  assert.ok(spec.args.includes('read-only') && spec.args.includes('--ephemeral'))
  assert.doesNotMatch(spec.input,/private|资料|私密|私有|hidden|敏感项目|claude|ssh|AGENTS\.md/)
  assert.ok(!spec.input.includes(root))
  const data=JSON.parse(spec.input.split('\n').at(-1))
  assert.equal(data.task,prompt)
  assert.deepEqual(data.workspaces.map(s=>s.id).sort(),enabled.spaces)
  for(const card of data.workspaces) assert.deepEqual(Object.keys(card).sort(),['id','keywords','label','summary'])
  const input={space:'guide',agent:'pi',prompt,routeToken:token,route:{kind:'semantic',reason:'伪造理由',confidence:1}}
  assert.deepEqual(perform(store,'context',input).route,route)
  const job=perform(store,'propose',input)
  assert.equal(job.status,'proposed')
  assert.equal(job.agent,'pi')
  assert.equal(claim(store),undefined)
  dispatch(store,{id:job.id,space:'api',agent:'codex',prompt})
  const trace=detail(store,job.id).route
  assert.deepEqual(trace.recommendation,route)
  assert.deepEqual(trace.initial,{space:'guide',agent:'pi'})
  assert.deepEqual(trace.selected,{space:'api',agent:'codex'})
  assert.doesNotMatch(JSON.stringify(trace),/伪造理由|上手指南|私密|private|workspaces|routeToken/)
  assert.match(store.job(job.id).reason,/手动更改/)
  cancel(store,job.id)
  assert.equal(detail(store,retry(store,job.id).id).route.recommendation.kind,'retry')
  assert.equal(calls.length,1)
})

test('六种内置路由器都在临时目录使用分析参数，均不决定执行器',async t=>{
  const {store,calls}=scene(t)
  for(const agent of store.agents) {
    setSemanticRouting(store,{...enabled,agent})
    const {route}=await request(store)
    assert.equal(route.router,agent)
    assert.equal(route.agent,'claude')
    const {spec}=calls.at(-1)
    assert.equal(spec.runtime,agent)
    assert.equal(existsSync(spec.cwd),false)
    const body=agent==='zcode'?spec.args.at(-1):spec.input
    assert.equal(JSON.parse(body.split('\n').at(-1)).task,prompt)
    assert.ok(!spec.args.some(arg=>['workspace-write','acceptEdits','accept_edits','guarded','Edit','Write'].includes(arg)))
    if(agent==='dsh') assert.equal(spec.env.DSH_PERMISSION_MODE,'read-only')
    if(agent==='pi') assert.ok(spec.args.includes('--no-tools') && spec.args.includes('--no-context-files'))
    if(agent==='claude' || agent==='qoder') assert.equal(spec.args[spec.args.indexOf('--tools')+1],'')
  }
})

test('并列只比较获得授权的最高分，曾被认可的执行器由本地选出',async t=>{
  const {store,calls}=scene(t)
  for(const space of enabled.spaces) {
    const job=submit(store,{space,agent:'pi',prompt:'查询账单 历史隐私内容'})
    approve(store,job.id)
    claim(store)
    settle(store,job.id,'succeeded','历史结果不能转发')
    feedback(store,job.id,'useful')
  }
  const query={prompt:'查询账单'}
  setSemanticRouting(store,{...enabled,spaces:[...enabled.spaces,'hidden']})
  const {route,token}=await request(store,query)
  assert.equal(route.space,'guide')
  assert.equal(route.agent,'pi')
  assert.equal(route.agentSource,'history')
  assert.deepEqual(route.rules,{code:'tie',score:17,margin:0})
  assert.doesNotMatch(calls[0].spec.input,/历史隐私内容|历史结果|hidden|敏感项目|"pi"/)
  const choice={...query,space:'guide',routeToken:token}
  assert.equal(perform(store,'context',choice).agent,'pi')
  assert.equal(dispatch(store,choice).agent,'pi')
  setSemanticRouting(store,{...enabled,spaces:['api']})
  assert.equal((await request(store,query)).route.code,'invalid')
  assert.doesNotMatch(calls[1].spec.input,/guide/)
  setSemanticRouting(store,{...enabled,spaces:['hidden']})
  const none=await request(store,query)
  assert.equal(none.route.code,'scope')
  assert.equal(none.route.space,null)
  assert.equal(calls.length,2)
})

test('只接收单一授权目标、合法置信度和短理由，额外指令和错误输出不进入记录',async t=>{
  const {store,router}=scene(t)
  const cards=[{id:'guide'}]
  const fenced=String.fromCharCode(96).repeat(3)
  assert.equal(parseRoute(fenced+'json\n'+answer()+'\n'+fenced,cards).reason,why)
  const quoted='说明 "a:b" 的用法，属于手册维护'
  assert.equal(parseRoute(answer({reason:quoted}),cards).reason,quoted)
  for(const bad of [null,undefined,'x','null','[]',answer()+answer(),'prefix '+answer(),fenced+answer(),
    '{"space":null,'+answer().slice(1), '{"confid\\u0065nce":0,'+answer().slice(1),
    'x'.repeat(2049), ...[{space:'hidden'},{space:1},{space:['guide']},{agent:'codex'},{approved:true},
      {confidence:1.1},{confidence:'0.96'},{confidence:-1},{confidence:null},{reason:''},{reason:15},
      {reason:'x'.repeat(161)},{reason:'token=example'},{reason:'分两\n行'},{reason:'方向\u202e控制'},
      {reason:'分两\u2028行'}].map(answer)]) {
    assert.throws(()=>parseRoute(bad,cards))
  }
  setSemanticRouting(store,enabled)
  for (const [result,code] of [[answer({confidence:0.749}),'uncertain'],[answer({space:null}),'uncertain'],
    [answer({space:'hidden'}),'invalid'],[answer({approve:true}),'invalid'],['API_KEY=example','invalid'],
    [new ExecutionTimeout('私密超时细节'),'timeout'],[new Error('私密调试记录'),'unavailable']]) {
    router.run=async()=>{ if (result instanceof Error) throw result; return result }
    const {route,token}=await request(store)
    assert.equal(route.code,code)
    assert.equal(route.space,null)
    assert.equal(route.agent,null)
    assert.match(route.reason,/手动选择/)
    assert.doesNotMatch(JSON.stringify(route),/私密|example|hidden|approve|维护范围/)
    const job=perform(store,'propose',{prompt,routeToken:token})
    assert.equal(job.status,'proposed')
    assert.equal(job.space,null)
    assert.throws(()=>approve(store,job.id),/工作区/)
    assert.deepEqual(detail(store,job.id).route.recommendation,route)
    approve(store,job.id,{space:'api'})
    assert.equal(store.job(job.id).space,'api')
    cancel(store,job.id)
  }
  router.run=async()=>answer({confidence:0.75})
  assert.equal((await request(store)).route.space,'guide')
  saveConfig(store,{agents:{codex:{bin:'custom',args:[]}}})
  assert.equal((await request(store)).route.code,'unavailable')
})

test('一次语义建议可多次预览，提交成功后不能重复创建任务，回滚仍可重试',async t=>{
  const {store,calls}=scene(t)
  setSemanticRouting(store,enabled)
  const {token}=await request(store)
  const draft={prompt,space:'guide',agent:'pi',routeToken:token}
  const preview=()=>perform(store,'context',draft)
  const {stamp}=preview()
  assert.equal(preview().stamp,stamp)
  assert.throws(()=>perform(store,'dispatch',{...draft,stamp:'stale'}),/预览/)
  const send=()=>perform(store,'dispatch',{...draft,stamp})
  assert.equal(send().status,'queued')
  assert.throws(send,/失效/)
  assert.throws(()=>perform(store,'propose',draft),/失效/)
  const next=await request(store)
  const save=()=>perform(store,'propose',{...draft,routeToken:next.token})
  assert.equal(save().status,'proposed')
  assert.throws(save,/失效/)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,2)
  assert.equal(calls.length,2)
})

test('草稿和预览副本不能篡改后台判断，关闭草稿只撤销对应的建议',async t=>{
  const {store}=scene(t)
  setSemanticRouting(store,enabled)
  const previous=await request(store)
  const {token,route}=await request(store)
  const draft={prompt,space:'guide',routeToken:token}
  const preview=()=>perform(store,'context',draft).route
  route.space='api'
  route.rules.score=99
  perform(store,'cancelSemantic',{routeToken:previous.token})
  assert.equal(preview().space,'guide')
  preview().rules.score=42
  assert.equal(preview().rules.score,0)
  perform(store,'cancelSemantic',{routeToken:token})
  assert.throws(preview,/失效/)
  assert.throws(()=>perform(store,'propose',draft),/失效/)
})

test('语义建议与正文、授权、规则、名片和预览绑定，不接收伪造或过期建议',async t=>{
  const {store,calls,router}=scene(t)
  setSemanticRouting(store,enabled)
  const input={space:'guide',prompt,agent:'claude'}
  const {token}=await request(store)
  const values={...input,routeToken:token}
  const {stamp}=perform(store,'context',values)
  for (const patch of [{routeToken:'fake'},{prompt:'换新任务'},{direct:true}]) {
    assert.throws(()=>perform(store,'propose',{...values,...patch}),/语义|失效/)
    assert.throws(()=>perform(store,'dispatch',{...values,...patch,stamp}),/语义|失效/)
  }
  assert.throws(()=>perform(store,'dispatch',{...input,stamp}),/预览/)
  saveSpace(store,{id:'api',summary:'完全不同的职责'},true)
  assert.throws(()=>perform(store,'dispatch',{...values,stamp}),/失效/)
  const fresh=await request(store)
  saveSpace(store,{id:'hidden',keywords:'同事'},true)
  assert.throws(()=>perform(store,'propose',{...values,routeToken:fresh.token}),/失效/)
  saveSpace(store,{id:'hidden',keywords:''},true)
  const after=await request(store)
  setSemanticRouting(store,{...enabled,enabled:false})
  assert.throws(()=>perform(store,'propose',{...values,routeToken:after.token}),/失效/)
  setSemanticRouting(store,enabled)
  const old=await request(store)
  router.last.until=0
  assert.throws(()=>perform(store,'context',{...values,routeToken:old.token}),/失效/)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
  const latest=await request(store)
  const job=dispatch(store,{...values,routeToken:latest.token,space:'api',agent:'pi'})
  const trace=detail(store,job.id).route
  assert.equal(trace.recommendation.space,'guide')
  assert.deepEqual(trace.initial,{space:'api',agent:'pi'})
  assert.equal(job.status,'queued')
  assert.equal(calls.length,5)
})

test('已提交的未匹配任务可在确认时询问，外部推荐记录保留，建议不能跨任务复用',async t=>{
  const {store}=scene(t)
  setSemanticRouting(store,enabled)
  const job=receive(store,'feishu',{key:'first',title:'消息',task:{prompt,agent:'pi'}})
  const other=submit(store,{prompt})
  const original=detail(store,job.id).route
  const {route,token}=await request(store,{id:job.id})
  assert.deepEqual(detail(store,job.id).route,original)
  const input={prompt,agent:'pi',space:'guide',routeToken:token}
  assert.throws(()=>dispatch(store,{id:other.id,...input}),/失效/)
  assert.throws(()=>perform(store,'propose',input),/失效/)
  dispatch(store,{id:job.id,...input})
  const trace=detail(store,job.id).route
  assert.deepEqual(trace.recommendation,original.recommendation)
  assert.deepEqual(trace.initial,{space:null,agent:'pi'})
  assert.deepEqual(trace.followup,route)
  assert.deepEqual(trace.selected,{space:'guide',agent:'pi'})
  assert.equal(store.job(job.id).agent,'pi')
  await assert.rejects(request(store,{id:job.id}),/待确认/)
  const assigned=submit(store,{prompt,space:'guide'})
  await assert.rejects(request(store,{id:assigned.id}),/待确认/)
})

test('取消、关闭和异步返回时的配置复核都不会创建任务或遗留临时目录',async t=>{
  const {store,router}=scene(t)
  setSemanticRouting(store,enabled)
  let path
  router.run=async(spec,{signal})=>{
    path=spec.cwd
    return delay(3000,answer(),{signal})
  }
  const pending=request(store,{request:'1'})
  assert.equal(store.db.isTransaction,false)
  assert.ok(existsSync(path))
  await assert.rejects(request(store,{request:'2'}),/正在运行/)
  perform(store,'cancelSemantic',{request:'2'})
  assert.ok(router.active && !router.active.controller.signal.aborted)
  perform(store,'cancelSemantic',{request:'1'})
  const cancelled=await pending
  assert.equal(cancelled.route.code,'cancelled')
  assert.equal(cancelled.token,undefined)
  assert.equal(existsSync(path),false)
  const closing=request(store)
  await router.close()
  assert.equal((await closing).route.code,'cancelled')
  assert.equal(existsSync(path),false)
  router.run=async()=>{ setSemanticRouting(store,{...enabled,spaces:['api']}); return answer() }
  await assert.rejects(request(store),/失效/)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
  assert.equal(router.active,null)
})
