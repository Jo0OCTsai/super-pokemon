import test from 'node:test'
import assert from 'node:assert/strict'
import { until } from './fixture.mjs'
import { readdirSync,readFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RunnerError } from '../src/runner-contract.mjs'
import { upgradeRunner } from '../src/runner-store.mjs'
import { git } from './environment-fixture.mjs'
import { setupRunnerEnvironment } from './runner-environment-fixture.mjs'
import { configure, controller, spec, step, patch } from './mission-fixture.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { createMission,saveWorkflow } from '../src/missions.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { resourceLock, sha } from '../src/environment-fs.mjs'
import { handoffAction, incoming } from '../src/handoffs.mjs'
import { progressReader } from '../src/progress-reader.mjs'
import { progressQuery } from '../src/progress.mjs'

const username=process.env.SPM_TEST_PRIVATE_SSH==='1'
const dev="require('fs').writeFileSync('file.txt','verified\\n');require('fs').writeFileSync('data.bin',require('crypto').randomBytes(280000));console.log('done')"
const review="if(require('fs').readFileSync('file.txt','utf8')!=='verified\\n')process.exit(1);console.log(JSON.stringify({verdict:'pass',summary:'checked files',findings:[],unresolvedQuestions:[]}))"
async function across(t,{reverse=false,allowed=true,exit=0,seconds=0,mode='plan'}={}) {
  const f=await setupRunnerEnvironment(t,{ssh:username,configure:f=>{
    Object.assign(f.rule,{receive:allowed,verify:!reverse})
  },script:reverse?"appendFileSync('file.txt','verified\\n');console.log('done')":
    "if (readFileSync('file.txt','utf8')!=='verified\\n' || readFileSync('data.bin').length!==280000) process.exit(8);"+
    "console.log('confirmed '+readFileSync('data.bin').length);process.exit("+exit+")"})
  const db=f.store, repo=join(f.base,'local')
  git(f.base,'clone','--no-hardlinks',f.root,repo)
  writeFileSync(join(repo,'file.txt'),'local dirty')
  configure(db,{...f.agents,codex:{bin:process.execPath,args:['-e',dev]},
    claude:{bin:process.execPath,args:['-e',reverse?review.replace('verified','committed\\nverified'):review],workflowReadOnly:true}},
    {timeoutSeconds:seconds || 30,verifications:reverse?[]:[{agent:'mock',workspace:'remote',node:'lab',copy:'worktree'}]})
  saveSpace(db,{id:'api',root:repo,mode:'work',agent:'codex'})
  const m=createMission(db,{...spec,mode,limits:seconds?{seconds}:{},scope:{spaces:['api','remote'],nodes:['local','lab'],agents:['mock','codex','claude']}})
  const c=controller(db,m.id)
  const steps=reverse?[{...step('dev','implementation','mock'),workspace:'remote'},step('review','review','claude',['dev'],[patch])]:
    [step('dev','implementation','codex'),{...step('test','test','mock',['dev'],[patch]),workspace:'remote'},
      step('review','review','claude',['dev','test'],[patch])]
  const save=()=>saveWorkflow(db,m.id,{generation:0,workflow:{title:'跨节点',summary:'接收并核对',steps}})
  return {...c,...f,id:m.id,repo,save}
}
test('v4 本机 → Runner，多块数据中断和发布回执丢失，核对后只执行一次，再交本机审查',async t=>{
  const f=await across(t,{seconds:120})
  await f.save()
  const {db,node}=f
  const lost=new Set(),trace=[]
  db.environmentRpc=async(...args)=>{
    const {op,method}=args[1]
    const start=Date.now()
    let result
    try { result=await f.rpc(...args) }
    catch (error) {
      trace.push([op,method,Date.now()-start,error.code])
      throw error
    }
    if (op==='handoff') trace.push([method,Date.now()-start,args[1].params.block?.offset])
    if (op==='handoff' && ['block','publish'].includes(method) && !lost.has(method)) {
      lost.add(method)
      if (method==='block') { await f.shutdown('SIGKILL'); await f.listen() }
      throw new RunnerError('connection')
    }
    return result
  }
  f.approve()
  f.act('start')
  f.start()
  await f.acceptArtifact('dev')
  await f.allow('test')
  try {
    await f.waitFor('test','succeeded',45000)
    await f.allow('review')
    await f.waitFor('review','succeeded',45000)
    await f.waitFor(null,'awaiting_acceptance')
  } catch (error) {
    // Keep timings and operation states without dumping any frame contents.
    t.diagnostic(JSON.stringify({trace,lost:[...lost],queue:db.many('SELECT kind,status,retries,reason FROM effect_queue'),
      receipts:node.all("SELECT kind,status FROM environment_operations WHERE kind='receive'")}))
    throw error
  }
  assert.equal(lost.size,2)
  const {report}=missionReport(db,f.id)
  const [a,b]=report.attempts
  assert.equal(b.evidence.tree,a.code.tree)
  assert.equal(b.evidence.basis,'runner_exit')
  assert.equal(b.evidence.output,'confirmed 280000')
  const req=JSON.parse(node.one('SELECT request FROM runs WHERE id=?',b.run_id).request)
  assert.equal(req.timeoutSeconds,Math.floor((f.mission().deadline-b.started)/1000))
  assert.ok(req.timeoutSeconds>0 && req.timeoutSeconds<120)
  const h=incoming(db,b.id)[0]
  assert.equal(h.receipt.tree,a.code.tree)
  const e=environmentRow(node,b.environment)
  const r=environmentRow(db,a.environment)
  assert.equal(e.resources.receipt.batch,h.receipt.batch)
  assert.equal(e.resources.receipt.physical,e.physical)
  const original=readFileSync(join(r.resources.work,'data.bin'))
  assert.equal(sha(readFileSync(join(e.resources.work,'data.bin'))),sha(original))
  const frames=f.messages.filter(m=>m.op==='handoff' && m.method==='block')
  assert.ok(frames.length>1)
  assert.equal(new Set(frames.map(m=>m.params.block.offset)).size,frames.length)
  assert.equal(f.messages.filter(m=>m.op==='handoff' && m.method==='publish').length,1)
  assert.equal(node.one('SELECT count(*) n FROM runs').n,1)
  assert.equal(f.launched().length,1)
  assert.equal(readFileSync(join(f.root,'file.txt'),'utf8'),'uncommitted')
  assert.equal(readFileSync(join(f.repo,'file.txt'),'utf8'),'local dirty')
  // The desktop's isolated reader can verify the Runner receipt without
  // contacting the node or fetching any remote attachments.
  const messages=f.messages.length
  const reader=progressReader(db)
  try {
    const view=await reader.read('progressQuery',{view:'current'})
    const item=view.items.find(i=>i.id===f.id)
    assert.equal(item.state,'confirm')
    assert.equal(item.needsVerify,false)
    assert.equal(item.needsReview,false)
    assert.equal(item.facts.find(r=>r.kind==='testPass').job,b.job)
    assert.equal(item.facts.find(r=>r.kind==='reviewPass').inputs[0],a.artifact)
    const text=await reader.read('progressReport',{share:true})
    assert.match(text.markdown,/受控测试通过/)
    assert.doesNotMatch(JSON.stringify(text),/confirmed 280000|data\.bin|file\.txt|remote|runner_exit/)
    assert.equal(f.messages.length,messages)
  } finally { await reader.close() }
})
test('v4 交接锁占用时等待原副本，发布答复指向其他请求时只允许核实同一次交付',async t=>{
  const f=await across(t)
  await f.save()
  const {db,node}=f
  db.environmentRpc=async(...args)=>{
    const reply=await f.rpc(...args)
    if (args[1].op==='handoff' && args[1].method==='publish') reply.frame.request='0'.repeat(64)
    return reply
  }
  f.approve()
  f.act('start')
  f.start()
  await f.acceptArtifact('dev')
  await f.waitFor('test','waiting_handoff')
  const a=f.attempt('test')
  const effect=()=>db.one("SELECT status,retries,reason FROM effect_queue WHERE attempt=? AND kind='deliver'",a.id)
  const release=resourceLock(f.home,'operation:'+a.environment)
  try {
    await f.allow('test')
    await until(()=>['failed','unknown','waiting'].includes(effect()?.status),12000)
    assert.equal(effect().status,'waiting',effect().reason)
    assert.equal(effect().retries,0)
    assert.equal(f.messages.filter(x=>x.method==='block').length,0)
    assert.equal(f.cursor('test').status,'delivering')
  } finally { release() }
  let c
  try { c=await f.waitFor('test','unverified',30000) }
  catch (error) {
    t.diagnostic(JSON.stringify({now:Date.now(),effect:db.one("SELECT due,claimed,status,retries FROM effect_queue WHERE attempt=? AND kind='deliver'",a.id),
      methods:f.messages.filter(m=>m.op==='handoff').map(m=>m.method).slice(-15)}))
    throw error
  }
  assert.equal(effect().status,'unknown')
  assert.equal(incoming(db,a.id)[0].status,'unverified')
  assert.equal(f.attempt('test').job,null)
  assert.equal(node.one('SELECT count(*) n FROM runs').n,0)
  assert.ok(environmentRow(node,a.environment).resources.receipt)
  const messages=f.messages.length
  const attention=progressQuery(db,{view:'current',filter:'unverified'})
  assert.equal(attention.items[0]?.id,f.id)
  assert.equal(attention.items[0].step,'test')
  assert.equal(attention.counts.completed,0)
  assert.equal(f.messages.length,messages)
  const action={step:'test',stepGeneration:c.generation,seal:f.version().seal}
  assert.throws(()=>f.act('retry',action),/失败或阻塞/)
  f.act('reconcile',action)
  await f.waitFor('test','succeeded',30000)
  assert.equal(f.attempt('test').id,a.id)
  assert.equal(f.messages.filter(x=>x.method==='publish').length,1)
  assert.equal(f.launched().length,1)
  await f.waitFor('review','waiting_handoff')
  assert.equal(f.attempt('review').job,null)
  f.act('cancel')
  await f.waitFor(null,'cancelled')
})
test('v4 Runner → 本机，只从已验收的指定累计视图读取，工作区保持原样',async t=>{
  const f=await across(t,{reverse:true})
  await f.save()
  f.approve()
  f.act('start')
  f.start()
  await f.acceptArtifact('dev')
  await f.waitFor('review','waiting_handoff')
  assert.ok(!f.messages.some(m=>m.method==='transfer'))
  await f.allow('review')
  await f.waitFor(null,'awaiting_acceptance')
  const frames=f.messages.filter(m=>m.method==='transfer')
  assert.ok(frames.length && frames.every(m=>m.params.part==='chunk' && m.params.view==='cumulative'))
  assert.equal(f.launched().length,1)
})
test('v4 没有接收许可或旧版协议不会回退到源目录',async t=>{
  const f=await across(t,{allowed:false})
  await assert.rejects(f.save(),/未授权 transfer/)
  f.store.environmentRpc=async (...args)=>{
    if (args[1].op==='handoff') throw new RunnerError('protocol')
    return f.rpc(...args)
  }
  await assert.rejects(f.save(),/v4/)
  assert.equal(f.node.one('SELECT count(*) n FROM environments').n,0)
})
test('v4 受控验证保留非零退出证明和有界实际输出',async t=>{
  const f=await across(t,{exit:1})
  await f.save()
  f.approve()
  f.act('start')
  f.start()
  await f.acceptArtifact('dev')
  await f.allow('test')
  await f.waitFor('test','failed',40000)
  const b=missionReport(f.db,f.id).report.attempts[1]
  assert.equal(b.evidence.exitCode,1)
  assert.equal(b.evidence.passed,false)
  assert.equal(b.evidence.output,'confirmed 280000')
  assert.equal(f.cursor('review').attempt,null)
})
test('Runner v3 双库离线升级保持旧任务与原环境，混合备份不能通过',async t=>{
  const f=await setupRunnerEnvironment(t)
  const e=await f.create()
  f.task(e.id)
  f.start()
  const a=await f.wait(1)
  await f.pause()
  await f.shutdown()
  const old=f.node
  old.db.exec('DROP INDEX single_receipt;ALTER TABLE runs DROP COLUMN test_output;PRAGMA user_version=3;PRAGMA registry.user_version=3;')
  const saved=old.one('SELECT seal FROM registry.environments WHERE id=?',e.id)
  old.run('UPDATE registry.environments SET seal=? WHERE id=?','corrupt',e.id)
  assert.throws(()=>upgradeRunner(f.home),/双库/)
  assert.equal(old.one('PRAGMA user_version').user_version,3)
  old.run('UPDATE registry.environments SET seal=? WHERE id=?',saved.seal,e.id)
  assert.equal(upgradeRunner(f.home).version,4)
  assert.equal(environmentRow(old,e.id).id,e.id)
  assert.equal(old.one('SELECT id FROM artifacts').id,a.id)
})

test('v4 首块到达后撤销，清除实际暂存分块且不派发，显式重试需要全新范围',async t=>{
  const f=await across(t)
  await f.save()
  const {db,node}=f
  let revoked
  db.environmentRpc=async(...args)=>{
    const result=await f.rpc(...args)
    if (args[1].op==='handoff' && args[1].method==='block' && !revoked) {
      const [h]=incoming(db,f.attempt('test').id)
      revoked=handoffAction(db,h.id,'revoke',h)
    }
    return result
  }
  f.approve()
  f.act('start')
  f.start()
  await f.acceptArtifact('dev')
  await f.allow('test')
  await f.waitFor('test','blocked')
  await until(()=>db.one("SELECT 1 FROM effect_queue WHERE kind='discard' AND status='done'"),12000)
  const prev=f.attempt('test')
  assert.equal(revoked.status,'revoked')
  assert.equal(revoked.grants.length,0)
  assert.equal(f.messages.filter(m=>m.op==='handoff' && m.method==='block').length,1)
  assert.equal(node.one('SELECT count(*) n FROM runs').n,0)
  assert.equal(prev.job,null)
  const e=environmentRow(node,prev.environment)
  assert.deepEqual(readdirSync(join(f.home,'artifacts',e.id,'receive-'+prev.id)),[])
  f.act('retry',{step:'test',seal:f.version().seal,stepGeneration:f.cursor('test').generation})
  await f.waitFor('test','waiting_handoff')
  const next=f.attempt('test')
  assert.notEqual(next.environment,prev.environment)
  assert.equal(incoming(db,next.id)[0].grants.length,0)
  assert.throws(()=>handoffAction(db,revoked.id,'approve',{...revoked,grants:['input']}),/过期/)
  f.act('cancel')
  await f.waitFor(null,'cancelled')
})
test('v4 创建回执丢失后核实同一副本，接收结果未知须用户重新查询原登记',async t=>{
  const f=await across(t)
  const {db,node}=f
  await f.save()
  let created=false,delivered=false
  db.environmentRpc=async(...args)=>{
    const result=await f.rpc(...args)
    const {op,method}=args[1]
    if (op==='environment' && method==='create' && !created) {
      created=true
      throw new RunnerError('connection')
    }
    if (op==='handoff' && method==='publish' && !delivered) {
      delivered=true
      throw new RunnerError('unknown')
    }
    return result
  }
  f.approve()
  f.act('start')
  f.start()
  await f.acceptArtifact('dev')
  await f.allow('test')
  const cursor=await f.waitFor('test','unverified')
  const first=f.attempt('test')
  assert.equal(node.one('SELECT count(*) n FROM runs').n,0)
  assert.equal(first.job,null)
  const [handoff]=incoming(db,first.id)
  assert.equal(handoff.status,'unverified')
  assert.match(handoff.reason,/核实|未知/)
  const action={step:'test',stepGeneration:cursor.generation,seal:f.version().seal}
  assert.throws(()=>f.act('retry',action),/失败或阻塞/)
  f.act('reconcile',action)
  await f.waitFor('test','succeeded',30000)
  assert.equal(f.attempt('test').id,first.id)
  assert.equal(node.one('SELECT count(*) n FROM runs').n,1)
  assert.equal(f.messages.filter(m=>m.op==='environment' && m.method==='create').length,1)
  assert.equal(f.messages.filter(m=>m.op==='handoff' && m.method==='publish').length,1)
  assert.equal(f.launched().length,1)
})

test('v4 两个独立 Runner 只经控制端中转已批准的字节，目标验证结果与来源逐字节一致',async t=>{
  const src=await setupRunnerEnvironment(t,{name:'build',ssh:username,
    script:"appendFileSync('change.bin',Buffer.concat([Buffer.from([0]),(await import('node:crypto')).randomBytes(310000)]));console.log('ok')"})
  const dst=await setupRunnerEnvironment(t,{name:'quality',ssh:username,baseline:src.root,configure:f=>{
    Object.assign(f.space,{id:'verify',agent:'checks'})
    f.agents.checks=f.agents.mock
    delete f.agents.mock
    Object.assign(f.rule,{agent:'checks',receive:true,verify:true})
  },script:"const body=readFileSync('change.bin'); if(body[0]!==0 || body.length!==310001)process.exit(4);"+
    "console.log('sha256 '+(await import('node:crypto')).createHash('sha256').update(body).digest('hex'))"})
  const db=src.store
  configure(db,{...src.agents,...dst.agents},{verifications:[{agent:'checks',workspace:'verify',node:'quality',copy:'worktree'}]})
  saveSpace(db,dst.space)
  const rpc=(place,...rest)=>{
    const target=[src,dst].find(f=>f.space.runnerId===place.runnerId)
    assert.ok(target,'只能访问两个临时实例')
    return target.rpc(place,...rest)
  }
  db.environmentRpc=rpc
  const m=createMission(db,{...spec,scope:{spaces:['remote','verify'],nodes:['build','quality'],agents:['mock','checks']}})
  const c=controller(db,m.id)
  const steps=[{...step('dev','implementation','mock'),workspace:'remote'},
    {...step('test','test','checks',['dev'],[patch]),workspace:'verify'}]
  await saveWorkflow(db,m.id,{generation:0,workflow:{title:'双节点',summary:'控制机只中转成果',steps}})
  c.approve()
  c.act('start')
  const daemon=src.start({runnerRpc:rpc})
  try {
    await c.acceptArtifact('dev')
    await c.waitFor('test','waiting_handoff',30000)
    assert.ok(!src.messages.some(m=>m.method==='transfer'))
    assert.ok(!dst.messages.some(m=>m.method==='block'))
    assert.equal(dst.launched().length,0)
    await c.allow('test')
    await c.waitFor(null,'awaiting_acceptance',50000)
    const r=missionReport(db,m.id)
    const [a,b]=r.report.attempts
    const [h]=incoming(db,b.id)
    const body=(f,e)=>readFileSync(join(environmentRow(f.node,e).resources.work,'change.bin'))
    assert.equal(h.scope.source.instance,src.space.runnerId)
    assert.equal(h.scope.target.instance,dst.space.runnerId)
    assert.equal(h.receipt.tree,a.code.tree)
    assert.equal(b.evidence.tree,a.code.tree)
    assert.equal(b.evidence.output,'sha256 '+sha(body(src,a.environment)))
    assert.equal(b.evidence.basis,'runner_exit')
    assert.deepEqual(body(src,a.environment),body(dst,b.environment))
    assert.ok(src.messages.filter(m=>m.method==='transfer').length>1)
    assert.ok(dst.messages.filter(m=>m.method==='block').length>1)
    for (const f of [src,dst]) {
      assert.equal(f.launched().length,1)
      assert.equal(readFileSync(join(f.root,'file.txt'),'utf8'),'uncommitted')
      assert.equal(git(f.root,'status','--porcelain'),' M file.txt\n?? private.txt')
    }
    c.act('accept',{report:r.digest})
  } finally {await daemon.close()}
})


test('v4 授权文本先分块送验，回执绑定实际摘要，反向仅允许选段，不把文字写进项目',async t=>{
  const f=await setupRunnerEnvironment(t,{ssh:username,configure:f=>{
    f.rule.mode=f.space.mode='plan'
    f.rule.receive=true
  },script:"if(!prompt.includes('只交付这个选择') || prompt.includes('禁止外传')) process.exit(8);console.log('远端答复，禁止外传的其他内容')"})
  const db=f.store
  const repo=join(f.base,'local')
  git(f.base,'clone','--no-hardlinks',f.root,repo)
  saveSpace(db,{id:'api',root:repo,mode:'plan',agent:'claude'})
  configure(db,{mock:{...f.agents.mock,workflowReadOnly:true},
    claude:{bin:process.execPath,args:['-e',"const t=require('fs').readFileSync(0,'utf8');"+
      "if(!t.includes('选段通过')||t.includes('禁止外传'))process.exit(8);console.log('已核实')"],workflowReadOnly:true}},
    {verifications:[]})
  const m=createMission(db,{...spec,scope:{spaces:['api','remote'],nodes:['local','lab'],agents:['mock','claude']}})
  const c=controller(db,m.id)
  const steps=[{id:'ask',kind:'approval',title:'确认交接',prompt:'人工选择',dependsOn:[],acceptance:['确认'],choices:['只交付这个选择']},
    {...step('remote','summary','mock',['ask'],[{from:'ask',type:'summary'}]),workspace:'remote'},
    step('local','summary','claude',['remote'],[{from:'remote',type:'summary'}])]
  await saveWorkflow(db,c.id,{generation:0,workflow:{title:'文本交接',summary:'经用户批准的结论',steps}})
  c.approve()
  c.act('start')
  f.start()
  await c.waitFor('ask','awaiting_decision')
  c.act('decide',{step:'ask',stepGeneration:c.cursor('ask').generation,choice:'只交付这个选择',seal:c.version().seal})
  await c.waitFor('remote','waiting_handoff')
  assert.ok(!f.messages.some(m=>m.method==='block'))
  await c.allow('remote')
  await c.waitFor('local','waiting_handoff',30000)
  const [h]=incoming(db,c.attempt('remote').id)
  const sent=f.messages.find(m=>m.method==='block').params
  assert.equal(sent.batch.items[0].kind,'summary')
  assert.equal(sha(Buffer.from(sent.block.data,'base64')),h.receipt.sha256)
  assert.equal(Buffer.from(sent.block.data,'base64').toString(),'只交付这个选择')
  const env=environmentRow(f.node,c.attempt('remote').environment)
  assert.equal(env.resources.receipt.batch,h.receipt.batch)
  assert.equal(git(env.resources.work,'status','--porcelain'),'')
  const [reply]=incoming(db,c.attempt('local').id)
  assert.match(reply.content,/禁止外传/)
  handoffAction(db,reply.id,'select',{...reply,content:'选段通过'})
  await c.allow('local')
  await c.waitFor(null,'awaiting_acceptance')
  assert.ok(f.messages.some(m=>m.method==='authorize'))
  assert.equal(db.job(c.attempt('local').job).result,'已核实')
})


test('v4 报告附件须先单独读取，授权只绑定具体版本，事先不会从 Runner 取正文',async t=>{
  const f=await setupRunnerEnvironment(t,{ssh:username,configure:f=>{f.rule.verify=true},
    script:"appendFileSync('report.txt','selected-verification-42\\n');console.log('captured')"})
  const db=f.store,repo=join(f.base,'local')
  git(f.base,'clone','--no-hardlinks',f.root,repo)
  saveSpace(db,{id:'api',root:repo,agent:'claude',mode:'plan'})
  configure(db,{...f.agents,claude:{bin:process.execPath,args:['-e',
    "const p=require('fs').readFileSync(0,'utf8'); if(!p.includes('selected-verification-42'))process.exit(11);console.log('ok')"],
    workflowReadOnly:true}},{verifications:[{agent:'mock',workspace:'remote',node:'lab',copy:'worktree'}]})
  const m=createMission(db,{...spec,scope:{spaces:['api','remote'],nodes:['local','lab'],agents:['mock','claude']}})
  const c=controller(db,m.id)
  const steps=[{...step('verify','test','mock'),workspace:'remote',reports:['report.txt']},
    step('local','summary','claude',['verify'],[{from:'verify',type:'report',report:'report.txt'}])]
  await saveWorkflow(db,m.id,{generation:0,workflow:{title:'报告交接',summary:'指定测试报告',steps}})
  c.approve()
  c.act('start')
  f.start()
  await c.waitFor('local','waiting_handoff',30000)
  const [h]=incoming(db,c.attempt('local').id)
  const approve=h=>handoffAction(db,h.id,'approve',{...h,grants:['transfer','input']})
  assert.equal(h.content,null)
  assert.equal(h.scope.report,'report.txt')
  assert.throws(()=>approve(h),/先单独授权读取/)
  assert.equal(f.messages.filter(m=>m.method==='transfer').length,0)
  const preview=await handoffAction(db,h.id,'read',h)
  assert.ok(f.messages.some(m=>m.method==='transfer' && m.params.report===0))
  assert.deepEqual(preview.grants,['read'])
  assert.equal(preview.content,'selected-verification-42\n')
  assert.equal(preview.scope.sha256,sha(preview.content))
  assert.throws(()=>approve(h),/过期/)
  assert.equal(c.attempt('local').job,null)
  approve(preview)
  await c.waitFor(null,'awaiting_acceptance')
  const r=missionReport(db,c.id)
  assert.equal(r.report.attempts[0].evidence.exitCode,0)
  assert.equal(r.report.attempts[1].inputs[0].sha256,h.scope.sha256)
  assert.ok(!r.markdown.includes('selected-verification-42'))
})


test('v4 取消后清理暂存断线可单独重试，保留应用结果且不再次发布或执行',async t=>{
  const {missionDetail}=await import('../src/mission-view.mjs')
  const f=await across(t)
  const {db,node}=f
  await f.save()
  let publications=0,offline=true
  db.environmentRpc=async(...args)=>{
    const {op,method}=args[1]
    if (op==='handoff' && method==='discard' && offline) throw new RunnerError('connection')
    const result=await f.rpc(...args)
    if (op==='handoff' && method==='publish') {
      publications++
      throw new RunnerError('unknown')
    }
    return result
  }
  f.approve()
  f.act('start')
  f.start()
  await f.acceptArtifact('dev')
  await f.allow('test')
  await f.waitFor('test','unverified')
  const a=f.attempt('test')
  const key=a.id+':discard'
  // Exhaust automatic backoff without making the suite wait through outages.
  db.tx(()=>{
    f.act('cancel')
    db.run('UPDATE effect_queue SET retries=4 WHERE id=?',key)
  })
  await until(()=>db.one("SELECT 1 FROM effect_queue WHERE id=? AND status='failed'",key))
  const op=missionDetail(db,f.id).discards[0]
  assert.equal(op.id,key)
  assert.equal(f.mission().status,'cancelling')
  assert.throws(()=>f.act('discard',{effect:key,finished:op.finished-1}),/已变化/)
  offline=false
  f.act('discard',{effect:key,finished:op.finished})
  assert.throws(()=>f.act('discard',{effect:key,finished:op.finished}),/没有可重试/)
  await f.waitFor(null,'cancelled')
  assert.equal(missionDetail(db,f.id).discards.length,0)
  assert.equal(node.one('SELECT count(*) n FROM runs').n,0)
  assert.equal(publications,1)
  assert.equal(environmentRow(node,a.environment).resources.receipt.environment,a.environment)
})


for (const preflight of [true,false]) test(preflight?
  'v4 已授权的安全重试，仅凭未派发证据在退避后新建一次尝试':
  'v4 已开启安全重试但原派发回执丢失，只跟随同一次 Runner 执行',async t=>{
  const f=await across(t,{reverse:true,mode:'auto',seconds:120})
  const {db,node}=f
  await f.save()
  f.approve({autoRetry:true})
  f.act('start')
  const starts=[]
  f.start({runnerRpc:async(space,message,options)=>{
    if (message.op!=='start') return f.rpc(space,message,options)
    starts.push(message.runId)
    if (starts.length===1 && preflight) throw new RunnerError('connection')
    const result=await f.rpc(space,message,options)
    if (starts.length===1) {
      assert.equal(result.frame.type,'registered')
      assert.equal(node.one('SELECT count(*) n FROM runs').n,1)
      throw new RunnerError('connection')
    }
    return result
  }})
  await until(()=>['failed','blocked','awaiting_artifact'].includes(f.cursor('dev').status),35000)
  assert.equal(f.cursor('dev').status,'awaiting_artifact',f.cursor('dev').reason)
  const attempts=db.many("SELECT * FROM step_attempts WHERE mission=? AND step='dev' ORDER BY ordinal",f.id)
  assert.equal(attempts.length,preflight?2:1)
  assert.deepEqual(starts,attempts.map(a=>a.run_id))
  assert.equal(f.launched().length,1)
  assert.equal(node.one('SELECT count(*) n FROM runs').n,1)
  assert.equal(node.one('SELECT id FROM runs').id,attempts.at(-1).run_id)
  const dispatch=a=>db.one('SELECT * FROM job_dispatch WHERE job=?',a.job)
  const actual=dispatch(attempts.at(-1))
  assert.equal(actual.basis,'runner_exit')
  assert.ok(actual.dispatched && actual.released)
  if (preflight) {
    const first=dispatch(attempts[0])
    assert.equal(first.basis,'not_sent')
    assert.equal(first.dispatched,null)
    assert.ok(attempts[0].stale && attempts[0].status==='failed')
    assert.notEqual(attempts[0].environment,attempts[1].environment)
    assert.ok(attempts[1].created>=first.released+1000)
  }
  assert.equal(db.one("SELECT count(*) n FROM mission_events WHERE mission=? AND kind='retry'",f.id).n,Number(preflight))
  assert.equal(readFileSync(join(f.root,'file.txt'),'utf8'),'uncommitted')
  f.act('cancel')
  await f.waitFor(null,'cancelled')
})
