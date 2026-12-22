import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'
import { project } from './environment-fixture.mjs'
import { asV6, until } from './fixture.mjs'
import { installHarness,logAt } from './session-harness.mjs'
import { perform,snapshot } from '../src/app.mjs'
import { Store } from '../src/store.mjs'
import { saveConfig } from '../src/settings.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { approve,submit,claim,beginDispatch,settle,recover,verify } from '../src/jobs.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { newSession,sendMessage,answerRequest,sessionDetail,changeSession } from '../src/sessions.mjs'

function setup(t,options) {
  const f=project(t,options)
  const {store}=f
  const api=(action,data={})=>perform(store,action,data)
  const preview=(opts={})=>api('environmentPreview',{space:'api',agent:'codex',mode:'worktree',...opts})
  async function create(opts={}) {
    const {stamp}=await preview(opts)
    return api('environmentCreate',{space:'api',agent:'codex',mode:'worktree',stamp,...opts})
  }
  const job=(id,prompt='test')=>{
    const data={space:'api',agent:'codex',environment:id,prompt}
    return api('dispatch',{...data,stamp:api('context',data).stamp})
  }
  const details=id=>api('environmentDetail',{id})
  return {...f,api,job,preview,create,details}
}
test('v6 升级保留直接队列，独立环境显式预览校验，重复创建不重放',async t=>{
  const {api,store,home,preview,write,run}=setup(t)
  const j=approve(store,submit(store,{space:'api',prompt:'check'}).id)
  asV6(store)
  const peer=new Store(home)
  try {
    assert.equal(peer.one('PRAGMA user_version').user_version,7)
    assert.equal(peer.job(j.id).status,'queued')
    assert.equal(peer.job(j.id).environment,null)
    assert.deepEqual(snapshot(peer).environments,[])
  } finally {peer.close()}
  const key=randomUUID()
  const {stamp}=await preview()
  write('login.js','new')
  run('commit','-qam','changed')
  const data={space:'api',agent:'codex',mode:'worktree',stamp,key}
  await assert.rejects(api('environmentCreate',data),/预览/)
  data.stamp=(await preview()).stamp
  const a=await api('environmentCreate',data)
  assert.equal((await api('environmentCreate',data)).id,a.id)
  assert.equal(api('environments').length,1)
  assert.equal(run('worktree','list').split('\n').length,2)
  assert.equal(a.phase,'ready')
  assert.equal(claim(store).id,j.id)
})
test('同仓并行、同副本与原始目录互斥，运行中或待核实不能清理，无关任务继续',async t=>{
  const {store,create,job,api,local}=setup(t)
  const [a,b]=await Promise.all([create(),create()])
  const ja=job(a.id),jb=job(b.id),jc=job(a.id),direct=job(null)
  local('other')
  const other=approve(store,submit(store,{space:'other',prompt:'separate'}).id)
  const running=claim(store)
  assert.equal(running.id,ja.id)
  beginDispatch(store,running,[])
  assert.equal(claim(store).id,jb.id)
  const monitor=api('monitor')
  for (const id of [jc.id,direct.id])
    assert.ok(monitor.queued.find(q=>q.id===id).reasons.some(r=>r.job===ja.id))
  await assert.rejects(api('environmentCleanup',{id:a.id,dryRun:true,discard:true}),/排队|待核实/)
  recover(store)
  assert.equal(store.job(ja.id).status,'unverified')
  assert.equal(environmentRow(store,a.id).phase,'unknown')
  assert.equal(claim(store).id,other.id)
  assert.equal(claim(store),undefined)
  verify(store,ja.id,{stopped:true})
  assert.equal(environmentRow(store,a.id).phase,'collecting')
  assert.ok(!api('monitor').queued.find(q=>q.id===jc.id).reasons.some(r=>r.job===ja.id))
})
test('任务 → 真实独立进程写入 → 收集 → 校验导出 → 重新收集 → 验收和分步回收',async t=>{
  const {store,source,api,job,create,write,details}=setup(t)
  write('README.md','LOCAL PRIVATE DRAFT')
  write('mine.txt','mine')
  const code="let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{"+
    "if(s.includes('LOCAL PRIVATE DRAFT')||require('fs').existsSync('mine.txt'))process.exit(2);"+
    "require('fs').writeFileSync('login.js','enabled');require('fs').writeFileSync('test.txt','2 passed');console.log('done')})"
  saveConfig(store,{agents:{codex:{bin:process.execPath,args:['-e',code]}}})
  const a=await create({reports:['test.txt']})
  const j=job(a.id)
  const daemon=startDaemon(store,{headless:true,pollMs:40})
  try {
    const row=await until(()=>api('artifacts')[0],8000)
    assert.equal(store.job(j.id).status,'succeeded')
    assert.equal(row.job,j.id)
    assert.equal(row.environment,a.id)
    assert.equal(row.baseline,a.plan.source.revision)
    assert.match((await api('artifactDiff',{id:row.id})).text,/\+enabled/)
    assert.equal((await api('artifactDiff',{id:row.id,report:0})).text,'2 passed')
    assert.equal(readFileSync(join(source,'README.md'),'utf8'),'LOCAL PRIVATE DRAFT')
    assert.equal(readFileSync(join(source,'login.js'),'utf8'),'export const enabled = false\n')
    const cleanup=data=>api('environmentCleanup',{id:a.id,...data})
    await assert.rejects(cleanup({dryRun:true}),/待验收/)
    const out=await api('artifactExport',{id:row.id})
    assert.ok(existsSync(out.path))
    await api('artifactAccept',{id:row.id})
    assert.ok(existsSync(a.resources.work))
    await api('environmentRetain',{id:a.id})
    await assert.rejects(cleanup({dryRun:true}),/保留/)
    await api('environmentRetain',{id:a.id,retain:false})
    const initial=await cleanup({dryRun:true})
    writeFileSync(join(a.resources.work,'new.txt'),'after acceptance')
    await assert.rejects(cleanup({confirm:initial.stamp}),/未归档/)
    const next=await api('environmentCollect',{id:a.id})
    assert.equal(next.summary.views.turn.files,1)
    await api('artifactAccept',{id:next.id})
    const preview=await cleanup({dryRun:true})
    await assert.rejects(cleanup({confirm:initial.stamp}),/指纹/)
    await cleanup({confirm:preview.stamp})
    assert.ok((await cleanup({confirm:preview.stamp})).duplicate)
    assert.equal((await details(a.id)).phase,'cleaned')
    assert.ok(!existsSync(a.resources.work))
    assert.ok(existsSync(out.path))
    assert.match((await api('artifactDiff',{id:row.id})).text,/\+enabled/)
  } finally {await daemon.close()}
})
test('交互审批保护实际目录，两轮复用原生 ID、路径、基线，归档不删除成果',async t=>{
  const {store,root,create,api}=setup(t)
  const old={...process.env}
  const a=await create()
  installHarness(root,'codex')
  process.env.PATH=root+':'+old.PATH
  process.env.HOME=root
  const daemon=startDaemon(store,{headless:true,pollMs:40})
  try {
    const {id}=newSession(store,{space:'api',environment:a.id,text:'ask'})
    const detail=()=>sessionDetail(store,{id})
    const first=await until(()=>detail().status==='waiting_approval' && detail(),8000)
    const req=api('approval',{id:first.requestId})
    assert.equal(req.target.root,a.resources.work)
    assert.equal(req.environment,a.id)
    await assert.rejects(api('environmentCleanup',{id:a.id,dryRun:true}),/执行|排队|待核实/)
    sendMessage(store,{id,text:'next',mode:'next'})
    answerRequest(store,{id:req.id,decision:'allow'})
    await until(()=>api('artifacts').length===2,12000)
    const last=detail()
    assert.equal(last.nativeId,first.nativeId)
    assert.equal(last.status,'idle')
    assert.equal(last.target.root,a.resources.work)
    assert.ok(logAt(a.resources.work).some(item=>item.method==='thread/resume'))
    const [b,c]=api('artifacts')
    assert.equal(b.baseline,c.baseline)
    assert.equal(b.session,id)
    assert.equal(b.turn,last.turns[1].id)
    assert.equal(b.summary.previous,c.id)
    assert.ok(b.summary.views.turn)
    await assert.rejects(api('environmentCleanup',{id:a.id,dryRun:true,discard:true}),/归档/)
    changeSession(store,{id,action:'archive'})
    assert.ok(existsSync(a.resources.work))
    changeSession(store,{id,action:'resume'})
    renameSync(a.resources.work,a.resources.work+'-gone')
    mkdirSync(a.resources.work)
    assert.throws(()=>sendMessage(store,{id,text:'never'}),/替换|丢失/)
    assert.equal(logAt(a.resources.work+'-gone').filter(c=>c.method==='thread/start').length,1)
  } finally {
    await daemon.close()
    process.env.HOME=old.HOME
    process.env.PATH=old.PATH
  }
})

test('两个实际 Node 子进程并行写同名文件，原项目保留草稿，每个成果仅包含自己的变更',async t=>{
  const {store,source,api,create,write}=setup(t)
  write('login.js','untouched local draft\n')
  write('untracked.js','private\n')
  const spec=label=>({bin:process.execPath,args:['-e',`
    const fs=require('node:fs')
    process.stdin.resume()
    process.stdin.on('end',()=>{
      if (fs.existsSync('untracked.js') || fs.readFileSync('login.js','utf8').includes('draft')) process.exit(3)
      fs.writeFileSync('login.js',process.argv[1]+'\\n')
      const start=Date.now()
      const id=setInterval(()=>{
        if (Date.now()-start>9000) process.exit(4)
        if (!fs.existsSync('release')) return
        fs.unlinkSync('release')
        clearInterval(id)
        console.log('finished')
      },30)
    })
  `,label]})
  saveConfig(store,{agents:{alpha:spec('alpha'),beta:spec('beta')},parallel:2})
  const copies=await Promise.all(['alpha','beta'].map(agent=>create({agent})))
  const jobs=copies.map(c=>{
    const d={space:'api',agent:c.agent,environment:c.id,prompt:'write'}
    return api('dispatch',{...d,stamp:api('context',d).stamp})
  })
  const daemon=startDaemon(store,{headless:true,pollMs:45})
  try {
    await until(()=>copies.every(c=>readFileSync(join(c.resources.work,'login.js'),'utf8').trim()===c.agent),8500)
    assert.ok(jobs.every(j=>store.job(j.id).status==='running'))
    for (const c of copies) writeFileSync(join(c.resources.work,'release'),'ok')
    await until(()=>api('artifacts').length===2,12000)
    for (const c of copies) {
      const [row]=api('artifacts',{environment:c.id})
      const diff=await api('artifactDiff',{id:row.id})
      assert.equal(row.summary.views.cumulative.files,1)
      assert.equal(row.agent,c.agent)
      assert.ok(diff.text.includes('+'+c.agent))
      assert.ok(!diff.text.includes(c.agent==='alpha'?'beta':'alpha'))
      assert.equal(environmentRow(store,c.id).phase,'awaiting_review')
    }
    assert.equal(readFileSync(join(source,'login.js'),'utf8'),'untouched local draft\n')
    assert.equal(readFileSync(join(source,'untracked.js'),'utf8'),'private\n')
  } finally {await daemon.close()}
})
test('声明的共享资源仍约束同仓不同副本，直接执行与副本不能互相绕过',async t=>{
  const {store,api,job,create}=setup(t,{resource:'shared-test-db'})
  const a=await create(),b=await create({mode:'copy'})
  const j=job(a.id),second=job(b.id)
  assert.equal(claim(store).id,j.id)
  assert.equal(claim(store),undefined)
  const blocked=api('monitor').queued.find(x=>x.id===second.id)
  assert.ok(blocked.reasons.some(r=>r.job===j.id && r.text.includes('shared-test-db')))
})


test('受管根目录不得覆盖外置笔记、既有副本或其他工作区，拒绝同路径替换',async t=>{
  const {store,source,root,create,preview}=setup(t)
  const {switchVault}=await import('../src/settings.mjs')
  saveConfig(store,{vault:source})
  await assert.rejects(preview(),/笔记库/)
  const notes=join(root,'Notes')
  mkdirSync(notes)
  saveConfig(store,{vault:notes,workingCopyRoot:join(notes,'SuperPokemon')})
  await assert.rejects(preview(),/笔记库/)
  const storage=join(root,'work')
  saveConfig(store,{workingCopyRoot:storage})
  const a=await create()
  assert.throws(()=>switchVault(store,a.resources.work),/笔记库/)
  assert.ok(!existsSync(join(a.resources.work,'SuperPokemon')))
  saveConfig(store,{workingCopyRoot:join(a.resources.work,'nested')})
  await assert.rejects(preview(),/重叠/)
  saveConfig(store,{workingCopyRoot:storage})
  renameSync(storage,storage+'-original')
  mkdirSync(storage,{mode:0o700})
  await assert.rejects(preview(),/替换/)
  assert.ok(existsSync(join(storage+'-original',a.id,'owner.json')))
})

test('无活动任务的中断环境仍保护来源与共享资源，无关项目继续调度',async t=>{
  const {store,local,api,create,job}=setup(t,{resource:'common'})
  const {updateEnvironment}=await import('../src/environment-ledger.mjs')
  const a=await create()
  const b=await create()
  local('other')
  local('shared',{resource:'common'})
  updateEnvironment(store,a.id,{phase:'unknown'})
  const direct=job(null)
  const blocked=job(b.id)
  const another=approve(store,submit(store,{space:'shared',prompt:'no'}).id)
  const other=approve(store,submit(store,{space:'other',prompt:'ok'}).id)
  assert.equal(claim(store).id,other.id)
  assert.equal(claim(store),undefined)
  const {queued}=api('monitor')
  for (const j of [direct,blocked,another])
    assert.ok(queued.find(q=>q.id===j.id).reasons.some(r=>r.environment===a.id))
  await api('environmentRecover',{id:a.id})
  assert.equal(claim(store).id,direct.id)
  await assert.rejects(create(),/原目录|共享资源/)
  await assert.rejects(api('environmentCleanup',{id:a.id,dryRun:true}),/原目录|共享资源/)
  assert.equal(api('environments').length,2)
})

test('自定义 Agent 启动配置与副本授权绑定，参数和变量范围变化阻止旧确认，旧成果仍能取回',async t=>{
  const {api,store,preview,create,job,details}=setup(t)
  const configure=(code,passEnv=[])=>saveConfig(store,{agents:{codex:{bin:process.execPath,args:['-e',code],passEnv}}})
  const script="console.log('fixed runner configuration')"
  configure(script)
  const old=await preview()
  configure("console.log('different runner')")
  await assert.rejects(api('environmentCreate',{space:'api',agent:'codex',mode:'worktree',stamp:old.stamp}),/预览/)
  assert.deepEqual(api('environments'),[])
  configure(script,['SPM_TEST_OPTION'])
  const e=await create()
  assert.deepEqual(e.plan.adapter.passEnv,['SPM_TEST_OPTION'])
  assert.ok(!JSON.stringify(e.plan).includes(script))
  writeFileSync(join(e.resources.work,'file.txt'),'saved content')
  const a=await api('environmentCollect',{id:e.id})
  const j=job(e.id)
  assert.ok(!store.job(j.id).plan.includes(script))
  configure(script,['SPM_TEST_OPTION','SPM_NEW_OPTION'])
  assert.ok(!details(e.id).available)
  assert.ok(!claim(store))
  assert.equal(store.job(j.id).status,'proposed')
  assert.throws(()=>job(e.id),/自定义 Agent/)
  assert.match((await api('artifactDiff',{id:a.id})).text,/saved content/)
  await api('artifactAccept',{id:a.id})
  const consent=await api('environmentCleanup',{id:e.id,dryRun:true})
  await api('environmentCleanup',{id:e.id,confirm:consent.stamp})
  configure('--api-key=placeholder-credential')
  await assert.rejects(preview(),/凭据/)
})
