import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fixture, until } from './fixture.mjs'
import { profiles } from '../scripts/discovery-samples.mjs'
import { perform } from '../src/app.mjs'
import { approve } from '../src/jobs.mjs'

// Held out from the three profiles. The expected owner is the part the
// user meant to investigate, which can be implicit or ambiguous in the text.
const examples=[
  [0,'同一笔退款为什么被重复入账？'],
  [0,'结账时用户扣了款，支付结果页却仍在转圈，查一下接口状态'],
  [0,'昨天一批商户的对账金额都差一分'],
  [1,'按分类筛选后导出的 Excel 只剩下表头'],
  [1,'商品批量下架后在报表里还在售'],
  [1,'查询订单时切到第二页日期条件失效'],
  [2,'地铁里失去网络后，离线页面打不开'],
  [2,'升级系统以后缩略图片全变白了'],
  [2,'用户换账号后还看得到旧的缓存'],
  [2,'App 上我的订单页面往下滑时闪退'],
  [0,'转账失败的通知'],
  [1,'首页一片空白'],
  [0,'把日志打印得再详细一点'],
  [2,'回滚这次改动会影响哪些模块'],
  [2,'消息通知开关没法关闭'],
  [0,'客户拿到钱了，收银台还在显示处理中'],
]

test('发现 G · 固定资料的新问题评估，命中、手动改选、并列与弱匹配，草稿不授权',async t=>{
  const {root,store,local}=fixture(t)
  const paths=profiles.map(([folder,files])=>{
    const path=join(root,folder)
    mkdirSync(path,{recursive:true})
    for (const [name,body] of Object.entries(files)) writeFileSync(join(path,name),body)
    return path
  })
  const {session}=perform(store,'discoveryOpen')
  const {operation}=perform(store,'discoveryStart',{type:'choose',paths,session})
  const rows=await until(()=>perform(store,'discoveryStatus',{session,operation}).rows)
  const items=perform(store,'discoveryPreview',{session,ids:rows.map(r=>r.id)})
  assert.equal(items.length,3)
  const projects=perform(store,'discoveryCommit',{session,items,confirm:true}).map(r=>r.project)
  const spaces=projects.map(s=>s.id)
  assert.deepEqual(projects.map(s=>s.root),paths)
  assert.equal(store.one('SELECT count(*) n FROM notes').n,0)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
  assert.equal(store.config.semanticRouting.enabled,false)
  const ask=prompt=>perform(store,'projectRecommend',{spaces,prompt})
  const outcomes={hit:0,corrected:0,tie:0,weak:0}
  for (const [owner,prompt] of examples) {
    assert.ok(!JSON.stringify(profiles).includes(prompt))
    const m=ask(prompt)
    assert.ok(m.reason && !('agent' in m) && m.matches.every(r=>!('agent' in r)))
    const rank=spaces.indexOf(m.space)
    const kind=rank===owner?'hit':rank<0?m.code:'corrected'
    t.diagnostic([kind,projects[owner].label,projects[rank]?.label??'—',m.reason,prompt].join(' | '))
    outcomes[kind]++
    const preview=perform(store,'projectPreview',{space:spaces[owner],prompt})
    assert.equal(preview.space.id,spaces[owner])
    assert.equal(preview.agent,null)
  }
  t.diagnostic(JSON.stringify(outcomes))
  assert.ok(outcomes.hit>=10 && outcomes.corrected<=1)
  assert.ok(outcomes.tie && outcomes.weak)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
  assert.equal(ask('通知').code,'tie')
  assert.equal(ask('帮我看看').code,'weak')
  // Unrelated registrations, even exact keyword matches, are out of scope.
  local('unrelated',{keywords:'转账、失败、客户、打印、回滚'})
  assert.equal(ask('打印').space,null)
  const [expected,prompt]=examples[9]
  assert.equal(ask(prompt).space,spaces[1])
  const chosen=projects[expected]
  const data={space:chosen.id,prompt,agent:null}
  const first=perform(store,'projectPreview',data)
  const changed=perform(store,'projectUpdate',{...chosen,summary:chosen.summary+'负责设备推送。',mode:'work',personal:true})
  assert.equal(changed.mode,'plan')
  assert.equal(changed.personal,false)
  assert.equal(ask('设备推送无法唤醒').space,chosen.id)
  assert.throws(()=>perform(store,'projectDraft',{...data,stamp:first.stamp}),/变化/)
  const next=perform(store,'projectPreview',data)
  const draft=perform(store,'projectDraft',{...data,stamp:next.stamp})
  assert.equal(store.job(draft.id).space,chosen.id)
  assert.equal(store.job(draft.id).status,'proposed')
  assert.equal(store.job(draft.id).plan,null)
  assert.throws(()=>approve(store,draft.id),/工具|Agent/)
  assert.equal(store.job(draft.id).status,'proposed')
  await perform(store,'discoveryClose',{session})
})
