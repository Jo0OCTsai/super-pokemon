// Real macOS bridge + WKWebView. The third pass enables the existing daemon
// with deterministic Node adapters and real Git worktrees. No model service.
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { cpSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync, copyFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { buildNative } from './build-native.mjs'
import { root } from '../src/common.mjs'
import { fixture } from '../test/fixture.mjs'
import { git } from '../test/environment-fixture.mjs'
import { sample, conversation } from '../test/progress-fixture.mjs'
import { configure } from '../test/mission-fixture.mjs'

const bundle=process.argv[2] && !process.argv[2].startsWith('--') && resolve(process.argv[2])
const resources=bundle?join(bundle,'Contents/Resources'):root
const binary=bundle?join(bundle,'Contents/MacOS/SuperPokemon'):buildNative()
const screens=resolve(process.env.SPM_UI_SCREEN_DIR || join(root,'.build','m5','screens'))
const load=name=>import(pathToFileURL(join(resources,'src',name+'.mjs')))
const {attachDesktop}=await load('desktop')
const {startDaemon}=await load('daemon'),{missionReport}=await load('mission-report')
const {submit}=await load('jobs'),{timeRange}=await load('progress-time')
const {perform}=await load('app')
mkdirSync(screens,{recursive:true})

function adapters(db) {
  const rules=JSON.parse(readFileSync(join(root,'examples/m5-orders/verification.json'),'utf8'))
  const fixture=(code,workflowReadOnly=false)=>({bin:process.execPath,workflowReadOnly,args:['-e',[
    "const fs=require('node:fs'),input=fs.readFileSync(0,'utf8'),file='order.json',data=JSON.parse(fs.readFileSync(file))",
    code,
  ].join('\n')]})
  configure(db,{
    inspector:fixture(`if (input.includes('授权输入 ')) {
      if (!['接口 orderId','后台 id','移动端 id'].every(s=>input.includes(s)) || input.includes('内部备注')) throw Error('wrong excerpts')
      console.log('订单服务接受 orderId，运营后台与移动端仍传 id。建议分别修改两处调用参数。旧字段兼容期仍需确认。')
    } else console.log('order.json 第 1 行 · '+data.app+' 使用参数 '+data.field+'。内部备注仅供本地核对。')`,true),
    editor:fixture("fs.writeFileSync(file,JSON.stringify({...data,field:'orderId'})+'\\n');console.log('调整了调用参数。')"),
    reviewer:fixture(`if (data.field!=='orderId' || !input.includes('evidence')) throw Error('missing version')
      console.log(JSON.stringify({summary:'核对了参数与对应回归结果，线上兼容期仍需业务确认。',verdict:'pass',findings:[],unresolvedQuestions:[]}))`,true),
    verifyorders:{...rules.agents.verifyorders,bin:process.execPath},
  },{verifications:rules.verifications})
}
async function verify(cold,integrated=false,practice=false) {
  let cleanup,desk,timeout
  const f=fixture({after(fn){cleanup=fn}})
  const db=f.store
  try {
    const testDir=join(f.root,'captures'),host=join(f.root,'host')
    mkdirSync(testDir)
    mkdirSync(join(f.root,'scripts'))
    cpSync(join(resources,'web'),join(f.root,'web'),{recursive:true})
    writeFileSync(host,'#!/bin/sh\nexec "'+binary+'" --bridge "'+join(f.root,'web')+'" --show --test "'+testDir+'"\n',{mode:0o700})
    const driver=readFileSync(join(root,'scripts/ui-progress.js'),'utf8')
    const exercise=readFileSync(join(root,'scripts/ui-collaboration.js'),'utf8')
    writeFileSync(join(f.root,'scripts/ui-suite.js'),'const coldStart='+cold+',exerciseWorkflow='+integrated+';\n'+exercise+'\n'+driver)
    db.set('onboarding','completed')
    const list=[
      ['backend','订单服务','维护订单、退款和对账接口，提供订单状态查询。'],
      ['console','运营后台','为运营人员提供订单查询、审核和异常处理。'],
      ['mobile','移动端','买家客户端，包含订单记录和商品图片缓存。'],
    ]
    if (practice) (await load('demo')).seedDemo(db)
    else if (integrated) adapters(db)
    for (const [id,label,summary] of practice?[]:list) {
      if (integrated) {
        const space=f.local(id,{mode:'work',label,summary,agent:'inspector'})
        cpSync(join(root,'examples/m5-orders',id),space.root,{recursive:true})
        git(space.root,'init','-q','-b','main')
        git(space.root,'add','.')
        git(space.root,'commit','-qm','订单查询参数')
        continue
      }
      const space=f.local(id,{mode:'work',label,summary},{'README.md':'# '+label+'\n','order.json':'{"parameter":"id"}\n'})
      if (id!=='backend') continue
      git(space.root,'init','-q','-b','main')
      git(space.root,'add','.')
      git(space.root,'commit','-qm','增加订单状态查询说明')
      writeFileSync(join(space.root,'order.json'),'{"parameter":"orderId"}\n')
    }
    if (!cold && !integrated) {
      configure(db,{claude:{bin:process.execPath,args:['--version'],workflowReadOnly:true}},
        {verifications:list.map(([workspace])=>({agent:'verify',workspace,node:'local',copy:'worktree'}))})
      const now=Date.now(),at=Math.max(timeRange({period:'today'}).start,now-30000)
      for (let n=0;n<43;n++) f.local('sample'+n,{label:'测试项目 '+(n+1)+' · '+('很长的项目名称').repeat(6)})
      for (let n=0;n<44;n++) sample(db,'backend','succeeded',{legacy:true,at:at-3600000*(n+1),prompt:'历史查询 · 订单详情返回字段 '+(n+1)})
      const draft=submit(db,{space:'mobile',prompt:'核对离线订单列表的空状态和重试提示'})
      const yesterday=timeRange({period:'yesterday'}).start+36000000
      db.run('UPDATE jobs SET updated=?,created=? WHERE id=?',yesterday,yesterday,draft.id)
      const chat=conversation(db,'console','对账单导出规则核对')
      for (let i=0;i<16;i++) chat.turn('succeeded',{at:yesterday-50000+i})
      db.run('UPDATE managed_sessions SET updated=? WHERE id=?',yesterday,chat.id)
      for (let i=0;i<85;i++) conversation(db,'console','其他会话 '+i)
      const done=sample(db,'console','succeeded',{prompt:'核对退款审批的筛选条件',at,result:'已列出待处理、已拒绝和已退款三种情况。'})
      perform(db,'progressConfirm',{...perform(db,'progressConfirm',{job:done.id}),decision:'accept'})
      sample(db,'mobile','running',{prompt:'检查详情页加载缓慢的原因',at})
      sample(db,'backend','failed',{prompt:'排查订单接口返回空字段的问题',at:at+1})
      submit(db,{space:'console',prompt:'检查导出列和订单表头是否一致'})
      const edited=sample(db,'mobile','succeeded',{prompt:'修正图片缓存键的生成方式',at:now+1,
        events:[{type:'file_changed',action:'edit',path:'ImageCache.swift'}],result:'调整了缓存键。尚未运行回归测试。'})
      db.emit({source:'agent',job:edited.id,space:'mobile',kind:'success',key:'end:'+edited.id,title:'PRIVATE_EVENT 图片缓存',body:'PRIVATE_TEXT'})
    }
    const count=table=>db.one('SELECT count(*) n FROM '+table).n
    const before=count('jobs')
    if (integrated) {
      desk=startDaemon(db,{binary:host,show:true,testDir,pollMs:80})
      timeout=setTimeout(()=>desk.close(2),175000)
      assert.equal(await desk.done,0,'协作工作台')
      assert.equal(count('jobs'),before+10)
      assert.equal(count('handoff_receipts'),9)
      const goals=db.many("SELECT id FROM missions WHERE status='completed' ORDER BY created")
      assert.equal(goals.length,2)
      const {report}=missionReport(db,goals[1].id)
      if (practice) {
        assert.equal(db.spaces().length,6)
        assert.ok(report.simulated && report.attempts.filter(a=>a.evidence?.simulated && !a.evidence.reliable).length===2)
        const {progressQuery}=await load('progress')
        const result=progressQuery(db,{spaces:['backend','console','mobile']})
        assert.equal(result.counts.completed,0)
        assert.equal(result.counts.verify,0)
        assert.equal(result.counts.review,0)
        assert.equal(result.items.length,2)
        assert.ok(result.items.every(i=>i.simulated && i.state==='archived' &&
          i.facts.every(f=>f.kind!=='testPass' && f.kind!=='reviewPass')))
        console.log('✓ 临时演示库载入三个示例，逐项授权、模拟后续计划与交接，演示未混入真实完成与实测结果')
        return
      }
      assert.deepEqual(report.attempts.filter(a=>a.evidence?.reliable).map(a=>a.evidence.exitCode),[0,0])
      assert.deepEqual(report.attempts.filter(a=>a.review).map(a=>a.review.verdict),['pass','pass'])
      for (const [id] of list) assert.equal(git(db.space(id).root,'status','--porcelain'),'')
      console.log('✓ 实窗编辑和启动，三项目选段交接，两个项目逐版验收、受控测试和独立审查，核对两项目标')
      return
    }
    await new Promise((resolve,reject)=>{
      const done=(code,signal)=>code===0?resolve():reject(Error('M5 实窗退出 '+(code ?? signal)))
      desk=attachDesktop(db,{binary:host,show:true,testDir,onAction:()=>desk.update(),onExit:done,onQuit:()=>done(1)})
      timeout=setTimeout(()=>reject(Error('M5 工作台验收超时')),115000)
    })
    assert.equal(count('jobs'),before+(cold?0:1))
    assert.equal(count('missions'),0)
    assert.equal(count('environments'),0)
    if (!cold) {
      const bubble=JSON.parse(readFileSync(join(testDir,'pet-m5-verify.json'),'utf8'))
      assert.equal(bubble.text,'有修改待验证和复核')
      assert.equal(bubble.clipped,false)
      assert.ok(db.get('progressLastNotice')?.id)
      const file=join(testDir,'progress-test.md')
      const text=readFileSync(file,'utf8')
      assert.match(text,/已核对导出/)
      assert.doesNotMatch(text,/移动端|backend|console|mobile|Users|订单/)
      assert.equal(statSync(file).mode & 0o777,0o600)
      assert.equal(db.one('SELECT status FROM jobs ORDER BY id DESC LIMIT 1').status,'proposed')
    }
    console.log('✓ 真实工作台 '+(cold?'冷启动、单次 Git、中文查询与空状态':'进展、筛选、游标、核对、续接、分享导出与跨项目计划预览'))
  } finally {
    clearTimeout(timeout)
    await desk?.close()
    for (const name of readdirSync(join(f.root,'captures'))) if (name.endsWith('.png') || name.endsWith('.json'))
      copyFileSync(join(f.root,'captures',name),join(screens,name))
    cleanup()
  }
}
if (!process.argv.includes('--collaboration') && !process.argv.includes('--practice')) {
  await verify(true)
  await verify(false)
}
if (!process.argv.includes('--practice')) await verify(false,true)
if (!process.argv.includes('--collaboration')) await verify(false,true,true)
console.log('✓ 常规 1100 × 760 和最小 780 × 580 快照已保存到 '+screens)
