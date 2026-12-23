import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync,readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { setupNode,binary } from './runner-fixture.mjs'
import { logAt } from './session-harness.mjs'
import { git } from './environment-fixture.mjs'
import { until } from './fixture.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { RunnerStore,readPolicy,upgradeRunner } from '../src/runner-store.mjs'
import { environmentVersion,RunnerError } from '../src/runner-contract.mjs'
import { newSession,sendMessage,sessionDetail,answerRequest,changeSession } from '../src/sessions.mjs'
import { setupRunnerEnvironment as setup } from './runner-environment-fixture.mjs'

test('Runner v3 · 独立工作树，任务、原地归档、用户授权取回与逐项验收',async t=>{
  const {api,root,node,start,create,task,wait,store,messages,cleanup}=await setup(t,{ssh:process.env.SPM_TEST_PRIVATE_SSH==='1'})
  const caps=await api('environmentCapabilities',{space:'remote'})
  assert.deepEqual(caps.modes,['worktree','copy'])
  const e=await create()
  assert.equal(e.phase,'ready')
  assert.equal(e.remote,true)
  assert.ok((await api('environmentInspect',{id:e.id})).usage.archive.allocated>0)
  assert.equal(readFileSync(join(e.resources.work,'file.txt'),'utf8'),'committed\n')
  assert.ok(!existsSync(join(e.resources.work,'private.txt')))
  const j=task(e.id)
  start()
  const a=await wait(1)
  assert.equal(store.job(j.id).status,'succeeded')
  assert.equal(a.job,j.id)
  assert.equal(node.one('SELECT job FROM artifacts WHERE id=?',a.id).job,j.id)
  assert.ok(a.remote)
  assert.ok(existsSync(join(node.home,'artifacts',e.id,a.id)))
  assert.ok(!existsSync(join(store.home,'artifacts',e.id)))
  assert.equal(readFileSync(join(root,'file.txt'),'utf8'),'uncommitted')
  assert.ok(!existsSync(join(root,'result.py')))
  await assert.rejects(api('artifactShow',{id:a.id}),/授权/)
  assert.ok(!messages.some(m=>m.method==='transfer'))
  const data={id:a.id,transfer:true}
  const files=await api('artifactShow',data)
  assert.ok(files.files.some(f=>f.name==='result.py'))
  assert.match((await api('artifactDiff',data)).text,/\+hello/)
  assert.match((await api('artifactDiff',{...data,report:0})).text,/4 passed/)
  await assert.rejects(cleanup(e.id),/待验收/)
  const result=await api('artifactExport',data)
  assert.equal(result.sha256,a.summary.views.cumulative.sha256)
  await api('artifactAccept',data)
  await cleanup(e.id)
  assert.ok(!existsSync(e.resources.work))
  assert.match((await api('artifactDiff',data)).text,/\+hello/)
  assert.equal(node.one('SELECT count(*) n FROM registry.environments').n,1)
})
test('Runner v3 · 创建成功回执丢失、双方重连与登记重放不创建第二份，校验双库',async t=>{
  const {api,store,preview,node,rpc,messages,shutdown,listen,space,root}=await setup(t)
  const opts={space:'remote',mode:'worktree',agent:'mock',key:randomUUID()}
  const {stamp}=await preview({reports:[]})
  store.environmentRpc=async(...args)=>{
    const result=await rpc(...args)
    if (args[1].method==='create') throw new RunnerError('connection')
    return result
  }
  await assert.rejects(api('environmentCreate',{...opts,stamp}),/连接中断/)
  const row=api('environments')[0]
  assert.equal(row.phase,'unknown')
  await shutdown('SIGKILL')
  await listen()
  store.environmentRpc=rpc
  const restored=await api('environmentRecover',{id:row.id})
  assert.equal(restored.phase,'ready')
  assert.equal(restored.id,row.id)
  assert.ok((await api('environmentCreate',{...opts,stamp})).duplicate)
  const create=messages.find(m=>m.method==='create')
  const ack=await rpc(space,create)
  assert.equal(ack.frame.result.id,row.id)
  assert.equal(git(root,'worktree','list').split('\n').length,2)
  node.run("UPDATE registry.environments SET seal='stale' WHERE id=?",row.id)
  await assert.rejects(api('environmentInspect',{id:row.id}),/不一致/)
  await assert.rejects(rpc(space,create),/不一致/)
  assert.ok(existsSync(restored.resources.work))
})
test('Runner v3 · 多轮会话审批和节点独立收集，续聊绑定原生历史与原副本',async t=>{
  const f=await setup(t,{structured:true})
  const {api,store,node,create,start,wait,cleanup}=f
  const e=await create({mode:'copy',reports:[]})
  const {id}=newSession(store,{space:'remote',environment:e.id,text:'ask'})
  start()
  const detail=()=>sessionDetail(store,{id})
  await until(()=>detail().status==='waiting_approval',12000)
  const req=api('approval',{id:detail().requestId})
  assert.equal(req.environment,e.id)
  assert.equal(req.target.root,e.resources.work)
  await assert.rejects(cleanup(e.id),/执行|待核实/)
  answerRequest(store,{id:req.id,decision:'allow'})
  const a=await wait(1)
  assert.equal(a.session,id)
  const native=detail().nativeId
  assert.ok(native)
  sendMessage(store,{id,text:'next'})
  const b=await wait(2)
  assert.equal(b.summary.previous,a.id)
  assert.equal(detail().nativeId,native)
  assert.ok(logAt(e.resources.work).some(c=>c.method==='thread/resume'))
  assert.equal(node.one('SELECT count(*) n FROM runs WHERE session_id=?',id).n,2)
  await assert.rejects(cleanup(e.id),/归档/)
  changeSession(store,{id,action:'archive'})
  changeSession(store,{id,action:'clear'})
  const cleared=await api('environmentDetail',{id:e.id})
  assert.equal(cleared.sessionCleared,true)
  assert.equal(cleared.available,false)
  assert.throws(()=>newSession(store,{space:'remote',environment:e.id,text:'next'}),/清理/)
  for (const row of [a,b]) await api('artifactAccept',{id:row.id})
  await cleanup(e.id)
})
test('Runner v3 · 监听与控制端停止后监督进程仍收集，恢复只取一次，分块传输中断不落半份',async t=>{
  const f=await setup(t,{script:"await new Promise(r=>setTimeout(r,1800));appendFileSync('big.txt','fixture line\\n'.repeat(40000));console.log('offline')"})
  const {api,root,store,start,create,task,node,wait,rpc}=f
  const e=await create({mode:'copy',reports:[]})
  const j=task(e.id)
  start()
  await until(()=>f.launched().length===1,14000)
  await f.shutdown('SIGKILL')
  await f.pause()
  await until(()=>node.one('SELECT count(*) n FROM artifacts').n===1,10000)
  assert.equal(api('artifacts').length,0)
  assert.ok(!existsSync(join(root,'big.txt')))
  await f.listen()
  start()
  const a=await wait(1)
  assert.equal(f.launched().length,1)
  assert.equal(store.job(j.id).result,'offline')
  const data={id:a.id,transfer:true}
  const target=join(store.home,'exports',a.id+'-cumulative.patch')
  assert.ok((await api('artifactDiff',data)).truncated)
  for (const error of ['connection','corrupt']) {
    store.environmentRpc=async(...args)=>{
      const answer=await rpc(...args)
      if (args[1].method==='transfer' && args[1].params.offset>0) {
        if (error==='connection') throw new RunnerError('connection')
        answer.frame.result.bytes='AAAA'
      }
      return answer
    }
    await assert.rejects(api('artifactExport',data),/连接中断|成果不可用/)
    assert.ok(!existsSync(target))
    assert.ok(existsSync(join(e.resources.work,'big.txt')))
  }
  store.environmentRpc=rpc
  assert.equal((await api('artifactExport',data)).sha256,a.summary.views.cumulative.sha256)
  assert.ok(existsSync(target))
  assert.equal(api('artifacts')[0].accepted,null)
})
test('Runner v3 · 协议、来源、镜像、额外字段、传输和回收逐项拒绝，不回退到来源主机',async t=>{
  const {api,store,space,rpc,create,task,wait,start,preview,rule,root,node}=await setup(t,{configure:f=>{
    f.rule.copies=['copy'];f.rule.transfer=false;f.rule.cleanup=false
  }})
  const caller=async(method,params)=>rpc(space,{op:'environment',version:environmentVersion,method,params})
  const source={space:'remote',owner:store.environmentInstance,root,agent:rule.agent,
    mode:rule.mode,version:rule.version,output:rule.output}
  await assert.rejects(caller('capabilities',{...source,root:'/tmp'}),/未授权/)
  await assert.rejects(caller('capabilities',{...source,args:['sh']}),/未授权/)
  await assert.rejects(rpc(space,{op:'environment',version:4,method:'capabilities',params:source}),/升级/)
  await assert.rejects(preview(),/未开放/)
  await assert.rejects(preview({mode:'docker',template:'latest'}),/未开放/)
  await assert.rejects(preview({mode:'copy',reports:['secrets/private.txt']}))
  await assert.rejects(preview({mode:'copy',days:30}),/保留周期/)
  store.environmentRpc=async()=>{throw new RunnerError('protocol')}
  await assert.rejects(preview(),/升级 Runner/)
  store.environmentRpc=rpc
  assert.equal(node.one('SELECT count(*) n FROM environments').n,0)
  const e=await create({mode:'copy'})
  const params={id:e.id,owner:source.owner,intent:e.intent}
  await assert.rejects(caller('inspect',{...params,path:'/etc/hosts'}))
  await assert.rejects(caller('inspect',{...params,owner:randomUUID()}),/实例/)
  await assert.rejects(caller('cleanup',{...params,scope:'copy',confirm:null,dryRun:true,discard:true,archive:null}),/未授权/)
  task(e.id)
  start()
  const a=await wait(1)
  await assert.rejects(api('artifactDiff',{id:a.id,transfer:true}),/传输授权/)
  await assert.rejects(api('environmentCleanup',{id:e.id,dryRun:true}),/未授权/)
  assert.equal(node.one('SELECT count(*) n FROM runs').n,1)
  assert.ok(existsSync(e.resources.work))
})
test('Runner v3 · v2 双库升级保留登记，策略重叠和来源重复被拒绝',t=>{
  const f=setupNode()
  t.after(f.close)
  const db=new RunnerStore(f.home)
  db.db.exec('ALTER TABLE runs DROP COLUMN test_output; DROP TABLE artifacts; DROP TABLE environment_operations; DROP TABLE environments; DROP TABLE registry.environments;DROP TABLE environment_withdrawals;DROP TABLE registry.environment_withdrawals; PRAGMA user_version=2; PRAGMA registry.user_version=2;')
  db.close()
  assert.throws(()=>new RunnerStore(f.home),/upgrade/)
  assert.deepEqual(upgradeRunner(f.home),{node:f.space.runner,instance:f.space.runnerId,from:2,version:4})
  const changed=new RunnerStore(f.home)
  try { assert.equal(changed.one('PRAGMA registry.user_version').user_version,4) }
  finally {changed.close()}
  f.rule.copies=['worktree']
  f.write()
  assert.throws(()=>readPolicy(f.home),/未授权/)
  for (const root of [f.home,f.space.root,join(f.space.root,'nested'),'/']) {
    f.policy.environments={root,days:3,max:4}
    f.write()
    assert.throws(()=>readPolicy(f.home),/未授权/)
  }
  f.policy.environments={root:join(f.base,'work'),days:3,max:4}
  f.rule.copies=['docker']
  f.write()
  assert.throws(()=>readPolicy(f.home),/未授权/)
})

test('Runner 节点管理 CLI · 独立列举、核实、拒绝错误所有者，控制端同步回收结果',async t=>{
  const {env,api,create,node}=await setup(t)
  const admin=(args,code=0)=>{
    const result=spawnSync(process.execPath,[binary,...args],{env,encoding:'utf8',timeout:15000})
    assert.equal(result.status,code,result.stderr)
    return code===0?JSON.parse(result.stdout):result.stderr
  }
  const e=await create({mode:'copy',reports:[]})
  const {id}=e,owner=e.plan.owner
  assert.equal(admin(['environments']).environments[0].id,id)
  assert.equal(admin(['env','show',id]).owner,owner)
  assert.equal(admin(['env','inspect',id]).changed,false)
  assert.deepEqual(admin(['orphans']).issues,[])
  assert.equal(admin(['env','recover',id]).phase,'ready')
  const args=['env','cleanup',id,'copy','--controller-idle']
  assert.match(admin([...args,randomUUID(),'--dry-run'],1),/控制端/)
  const preview=admin([...args,owner,'--dry-run'])
  assert.equal(admin([...args,owner,'--confirm',preview.stamp]).cleanup,'cleaned')
  assert.equal(node.one('SELECT cleanup FROM environments WHERE id=?',id).cleanup,'cleaned')
  const result=await api('environmentRecover',{id})
  assert.equal(result.cleanup,'cleaned')
  assert.equal(api('environments')[0].available,false)
})


test('Runner v3 · 原授权与当前策略取交集，放开新环境不能给旧环境追加读写权限',async t=>{
  const f=await setup(t,{configure:({rule})=>Object.assign(rule,{transfer:false,cleanup:false})})
  const {api,rule,create,task,wait,start,listen,shutdown}=f
  const caps=()=>api('environmentCapabilities',{space:'remote'})
  assert.equal((await caps()).direct,false)
  const e=await create()
  task(e.id)
  start()
  const a=await wait(1)
  const change=async enabled=>{
    await shutdown()
    Object.assign(rule,{transfer:enabled,cleanup:enabled})
    f.write()
    await listen()
    assert.equal((await caps()).transfer,enabled)
  }
  await change(true)
  await assert.rejects(api('artifactShow',{id:a.id,transfer:true}),/传输授权/)
  await assert.rejects(api('environmentCleanup',{id:e.id,dryRun:true}),/未授权/)
  const allowed=await create()
  task(allowed.id)
  const b=await wait(2)
  assert.equal(b.environment,allowed.id)
  assert.ok((await api('artifactShow',{id:b.id,transfer:true})).total>0)
  await change(false)
  await assert.rejects(api('artifactShow',{id:b.id,transfer:true}),/传输授权/)
  await assert.rejects(api('environmentCleanup',{id:allowed.id,dryRun:true}),/未授权/)
  assert.ok(existsSync(e.resources.work) && existsSync(allowed.resources.work))
})

test('Runner v3 · 同一来源多 Agent，主任务与另一个精确版本的副本会话互不改派，撤销后仍可取回成果',async t=>{
  const f=await setup(t,{structured:true,configure:({rule,policy,space})=>{
    policy.targets.push({...rule,agent:'mock',version:process.versions.node,sessions:false})
    Object.assign(space,{agent:'mock',agentVersion:process.versions.node,environmentAgents:{codex:rule.version}})
  }})
  const {store,api,task,create,start,wait,root}=f
  const options=api('sessionOptions',{space:'remote'}).find(s=>s.agent==='codex')
  assert.ok(!options.available && options.copyAvailable)
  assert.throws(()=>newSession(store,{space:'remote',agent:'codex'}),/仅可使用/)
  assert.throws(()=>api('context',{space:'remote',agent:'codex',prompt:'no'}),/仅允许/)
  const primary=await create()
  const chat=await create({mode:'copy',agent:'codex',reports:[]})
  assert.notEqual(primary.physical,chat.physical)
  assert.equal(chat.plan.version,'0.179.0')
  assert.equal(store.requireSpace('remote').agent,'mock')
  const {id}=newSession(store,{space:'remote',agent:'codex',environment:chat.id,text:'ask'})
  start()
  const detail=()=>sessionDetail(store,{id})
  await until(()=>detail().status==='waiting_approval',12000)
  const primaryJob=task(primary.id)
  // No direct probe of the source has ever been authorized. The v3
  // admission itself has already proven two slots on this same instance.
  assert.equal((await wait(1)).job,primaryJob.id)
  assert.equal(detail().status,'waiting_approval')
  answerRequest(store,{id:detail().requestId,decision:'allow'})
  await wait(2)
  const results=api('artifacts')
  assert.equal(results.find(a=>a.job===primaryJob.id).agent,'mock')
  const a=results.find(a=>a.session===id)
  assert.equal(a.agent,'codex')
  assert.equal(a.environment,chat.id)
  assert.equal(sessionDetail(store,{id}).target.agentVersion,'0.179.0')
  assert.equal(readFileSync(join(root,'file.txt'),'utf8'),'uncommitted')
  saveSpace(store,{id:'remote',environmentAgents:[]},true)
  assert.throws(()=>sendMessage(store,{id,text:'again'}),/固定|授权|目标/)
  assert.equal((await api('artifactShow',{id:a.id,transfer:true})).environment,chat.id)
  assert.equal(api('artifacts').length,2)
})

test('Runner v3 · 只在收集阶段断线，后台仅查询原回执，实例变化需手动核实',async t=>{
  const {api,store,node,create,task,start,wait,rpc}=await setup(t)
  const a=await create(), b=await create({mode:'copy'})
  let offline=true,swap=true
  store.environmentRpc=async(space,msg,opts)=>{
    const query=msg.method==='sync'
    if (query && offline && msg.params.id===a.id) throw new RunnerError('connection')
    const response=await rpc(space,msg,opts)
    if (query && swap && msg.params.id===b.id) response.hello.instance=randomUUID()
    return response
  }
  const first=task(a.id), second=task(b.id)
  const view=e=>api('environments').find(v=>v.id===e.id)
  start()
  await until(()=>view(a).error && view(b).error,15000)
  assert.equal(view(a).phase,'collecting')
  assert.match(view(a).error,/重试查询/)
  assert.equal(view(b).phase,'unknown')
  assert.equal(view(b).available,false)
  assert.equal(view(b).candidate,false)
  assert.equal(api('artifacts').length,0)
  offline=false
  assert.equal((await wait(1)).job,first.id)
  assert.ok(!view(a).error)
  assert.equal(view(b).phase,'unknown')
  swap=false
  await api('environmentRecover',{id:b.id})
  assert.equal(api('artifacts',{environment:b.id})[0].job,second.id)
  assert.equal(node.one('SELECT count(*) n FROM runs').n,2)
  assert.equal(node.one('SELECT count(*) n FROM artifacts').n,2)
})

test('Runner v3 · 未送达的创建经双库撤销，回执再丢失及原请求迟到也不会创建或删除资源',async t=>{
  const f=await setup(t)
  const {api,store,node,space,root,rpc,preview,shutdown,listen}=f
  let delayed
  const opts={space:'remote',mode:'worktree',agent:'mock',key:randomUUID()}
  const {stamp,plan}=await preview({reports:[]})
  store.environmentRpc=async(s,m,options)=>{
    if (m.method==='create') {
      delayed=m
      throw new RunnerError('connection')
    }
    const result=await rpc(s,m,options)
    if (m.method==='reconcileCreate') throw new RunnerError('connection')
    return result
  }
  await assert.rejects(api('environmentCreate',{...opts,stamp}),/连接中断/)
  const {id}=api('environments')[0]
  assert.equal(id,delayed.params.id)
  // The original dirty state no longer matches a fresh creation preview.
  // Recovery only checks origin identity, the registry, and resource absence.
  const {writeFileSync,mkdirSync,renameSync}=await import('node:fs')
  writeFileSync(join(root,'file.txt'),'local edits since preview')
  const orphan=join(plan.storage.root,id)
  mkdirSync(orphan,{recursive:true,mode:0o700})
  writeFileSync(join(orphan,'user-data'),'keep')
  await assert.rejects(api('environmentRecover',{id}),/核验|未通过/)
  assert.equal(node.one('SELECT count(*) n FROM environment_withdrawals').n,0)
  assert.equal(readFileSync(join(orphan,'user-data'),'utf8'),'keep')
  renameSync(orphan,join(f.base,'quarantined'))
  await assert.rejects(api('environmentRecover',{id}),/连接中断/)
  assert.ok(node.one('SELECT 1 FROM environment_withdrawals WHERE id=?',id))
  await shutdown('SIGKILL')
  await listen()
  store.environmentRpc=rpc
  const row=await api('environmentRecover',{id})
  assert.equal(row.cleanup,'cleaned')
  assert.equal(row.resources.neverCreated,true)
  assert.equal((await api('environmentCreate',{...opts,stamp})).duplicate,true)
  await assert.rejects(rpc(space,delayed),/撤回/)
  assert.equal(existsSync(join(plan.storage.root,id)),false)
  assert.equal(node.one('SELECT count(*) n FROM environments').n,0)
  assert.equal(git(root,'worktree','list').split('\n').length,1)
  node.run("DELETE FROM registry.environment_withdrawals WHERE id=?",id)
  await assert.rejects(rpc(space,delayed),/不一致/)
  assert.equal(readFileSync(join(root,'file.txt'),'utf8'),'local edits since preview')
})

test('Runner v3 · 节点独立阻挡原目录与管理操作交叉，不依赖单一控制端的本地队列',async t=>{
  const {root,space,store,node,create,start,api}=await setup(t,{structured:true,configure:f=>{f.rule.direct=true}})
  const {updateEnvironment}=await import('../src/environment-ledger.mjs')
  const {cleanupEnvironment}=await import('../src/environment-provider.mjs')
  const e=await create({reports:[]})
  updateEnvironment(node,e.id,{phase:'unknown'})
  assert.throws(()=>node.tx(()=>node.available({root,containerId:''},'')),err=>err.code==='capacity')
  await api('environmentRecover',{id:e.id})
  assert.ok(node.tx(()=>node.available({root,containerId:''},'')))
  // A direct App Server owns the original. A different administrator
  // process has no controller queue, but the node still holds the path.
  const {id}=newSession(store,{space:space.id,agent:'codex',text:'ask'})
  start()
  const detail=()=>sessionDetail(store,{id})
  await until(()=>detail().status==='waiting_approval',12000)
  assert.throws(()=>node.tx(()=>node.requireFreeSource(e.plan)),err=>err.code==='capacity')
  await assert.rejects(cleanupEnvironment(node,e.id,{dryRun:true}),err=>err.code==='capacity')
  assert.ok(existsSync(e.resources.work))
  answerRequest(store,{id:detail().requestId,decision:'deny'})
  await until(()=>node.used()===0,9000)
  assert.equal((await cleanupEnvironment(node,e.id,{dryRun:true})).identity,e.physical)
})

test('Runner v3 · 节点更换自定义启动配置后旧环境不得运行，控制端和节点分别核对摘要',async t=>{
  const f=await setup(t)
  const {executionPolicy}=await import('../src/runner-environment-policy.mjs')
  const {contract}=await import('../src/runner-contract.mjs')
  const {executionSpace}=await import('../src/environment-ledger.mjs')
  const e=await f.create()
  const key=e.agent
  const target=contract(f.store.config,executionSpace(f.store,e.space,e.id,key),key)
  assert.equal(executionPolicy(f.node,target).permitEnvironment,e.id)
  const before=f.node.policy.agents[key]
  f.node.policy.agents[key]={...before,args:[...before.args,'changed']}
  assert.throws(()=>executionPolicy(f.node,target),/参数|能力/)
  await f.cleanup(e.id)
  const {saveConfig}=await import('../src/settings.mjs')
  saveConfig(f.store,{agents:{[key]:{...before,args:[...before.args,'other']}}})
  await assert.rejects(f.preview(),/参数|能力/)
})
