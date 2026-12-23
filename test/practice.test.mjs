import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, linkSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startPractice } from '../src/practice.mjs'
import { Store } from '../src/store.mjs'
import { fixture } from './fixture.mjs'

function setup(t) {
  const {root,store,local,note}=fixture(t)
  const real=local('real',{personal:true,mode:'work'},{'下周计划.md':'真实安排'})
  note('personal','真实个人偏好')
  const version=store.version()
  function start() {
    const old=process.env.TMPDIR
    process.env.TMPDIR=root
    const prior=new Set(readdirSync(root))
    let exercise
    try { exercise=startPractice() }
    finally {
      if(old===undefined) delete process.env.TMPDIR
      else process.env.TMPDIR=old
    }
    const dir=readdirSync(root).find(name=>name.startsWith('super-pokemon-practice-') && !prior.has(name))
    assert.ok(dir)
    const home=join(root,dir)
    const folder=join(home,exercise.view.folder),file=join(folder,exercise.view.plan)
    const read=()=>readFileSync(file,'utf8')
    t.after(()=>exercise.close())
    let state=exercise.view
    const step=(action,input={})=>{
      state=exercise.next({revision:state.revision,action,...input})
      assert.equal(state.simulated,true)
      assert.doesNotMatch(JSON.stringify(state),/真实安排|真实个人偏好|super-pokemon-practice-/)
      return state
    }
    function request() {
      step('ask',{prompt:'找找还有哪些待办？'})
      step('source',{file:1,item:0})
      return step('plan',{prompt:'帮我列出下周计划'})
    }
    return {home,folder,file,read,step,request,close:exercise.close,view:exercise.view}
  }
  const unchanged=()=>{
    assert.equal(store.version(),version)
    assert.equal(readFileSync(join(real.root,'下周计划.md'),'utf8'),'真实安排')
    assert.equal(store.one('SELECT COUNT(*) n FROM jobs').n,0)
  }
  return {root,real,start,unchanged}
}

test('离线练习 · 独立私有资料库、真实行号、核对前不生成，始终不访问个人资料',t=>{
  const {start,unchanged}=setup(t)
  const {home,folder,step,view}=start()
  assert.equal(statSync(home).mode & 0o077,0)
  assert.equal(statSync(folder).mode & 0o077,0)
  assert.equal(view.phase,'ask')
  const privateStore=new Store(home)
  try {
    assert.equal(privateStore.demo,true)
    assert.deepEqual(privateStore.spaces().map(s=>s.root),[folder])
    assert.equal(privateStore.one('SELECT COUNT(*) n FROM notes').n,0)
  } finally { privateStore.close() }
  for(const prompt of ['','a'.repeat(301),'token=example','请订外卖','我还没吃午饭'])
    assert.throws(()=>step('ask',{prompt}))
  const s=step('ask',{prompt:'帮我列一下未完成的工作。'})
  assert.equal(s.findings.length,2)
  assert.throws(()=>step('plan',{prompt:'请制订计划'}),/核对原文/)
  for (const file of [-1,2,'1','../real',null,Infinity]) assert.throws(()=>step('source',{file,item:0}),/示例/)
  s.findings[0].lines[0]=777
  for (const item of [0,1]) for (const file of [0,1]) {
    const {source,files}=step('source',{file,item})
    const lines=readFileSync(join(folder,files[file]),'utf8').trimEnd().split('\n')
    assert.deepEqual(source.lines,lines)
    assert.equal(source.highlight,[4,3][file]+item)
    assert.match(lines[source.highlight-1],item?/中断/:/网络|离线/)
  }
  assert.throws(()=>step('plan',{prompt:'陪我聊天'}),/下周计划/)
  assert.throws(()=>step('plan',{prompt:'帮我安排下个月的计划'}),/下周计划/)
  unchanged()
})

test('离线练习 · 批准前引用的需求已被替换，原建议不能落盘',t=>{
  const {start,unchanged}=setup(t)
  const a=start()
  const before=a.read()
  a.request()
  writeFileSync(join(a.folder,'产品需求.md'),'# 需求已改变')
  assert.throws(()=>a.step('allow'),/已变化/)
  assert.equal(a.read(),before)
  a.close()
  unchanged()
})

test('离线练习 · 拒绝、修订、一次许可、核对磁盘结果、重复练习和清理',t=>{
  const {start,unchanged}=setup(t)
  const a=start()
  const before=a.read()
  const first=a.request()
  assert.equal(first.phase,'permission')
  assert.equal(first.before+'\n',before)
  assert.doesNotMatch(first.after,/验收/)
  assert.equal(a.read(),before)
  assert.equal(a.step('deny').phase,'denied')
  assert.equal(a.read(),before)
  assert.throws(()=>a.step('allow'),/当前步骤/)
  const second=a.step('plan',{prompt:'请优先安排断点续传，加上每项的验收方法。'})
  assert.match(second.after,/周一至周二 · 支持地图断点续传/)
  assert.match(second.after,/验收/)
  assert.throws(()=>a.step('allow',{revision:first.revision}),/已更新/)
  assert.equal(a.read(),before)
  const review=a.step('allow',{after:'无关内容',path:'/ignored'})
  assert.equal(review.phase,'review')
  assert.equal(review.before+'\n',before)
  assert.equal(review.after,second.after)
  assert.equal(a.read(),review.after+'\n')
  assert.throws(()=>a.step('allow'),/当前步骤/)
  assert.equal(a.step('confirm').phase,'complete')
  assert.ok(!existsSync(a.home))
  a.close()
  a.close()
  assert.ok(!existsSync(a.home))
  const b=start()
  assert.notEqual(b.home,a.home)
  assert.equal(b.read(),before)
  assert.throws(()=>b.step('allow',{revision:first.revision}),/已更新/)
  b.close()
  assert.ok(!existsSync(b.home))
  unchanged()
})

test('离线练习 · 识别两种优先级语序，拒绝后重新描述不沿用旧安排',t=>{
  const {start,unchanged}=setup(t)
  const a=start()
  const before=a.read()
  a.step('ask',{prompt:'哪些功能还没实现？'})
  a.step('source',{file:1,item:1})
  for (const [prompt,first] of [
    ['请安排下周计划，把断点续传排在前面。','支持地图断点续传'],
    ['先做离线地图，再做续传。','修复离线地图空白'],
    ['断点续传优先，写清验收方法。','支持地图断点续传'],
    ['请把离线地图放在第一位。','修复离线地图空白'],
  ]) {
    const {after}=a.step('plan',{prompt})
    assert.equal(after.split('\n')[2],'- 周一至周二 · '+first)
    a.step('deny')
    assert.equal(a.read(),before)
  }
  a.close()
  unchanged()
})

test('离线练习 · 文件被替换、改写、删除或链接到真实目录时拒绝读写',t=>{
  const {start,real,unchanged}=setup(t)
  for(const scenario of ['symlink','hardlink','folder','changed','removed']) {
    const a=start()
    a.request()
    if (scenario==='changed') writeFileSync(a.file,'# 外部改动')
    if (scenario==='removed') unlinkSync(a.file)
    if (scenario==='folder') {
      renameSync(a.folder,a.folder+'-old')
      symlinkSync(real.root,a.folder)
    }
    if (scenario==='symlink' || scenario==='hardlink') {
      unlinkSync(a.file)
      const link=scenario==='symlink'?symlinkSync:linkSync
      link(join(real.root,'下周计划.md'),a.file)
    }
    assert.throws(()=>a.step('allow'),/已变化/)
    a.close()
    assert.ok(!existsSync(a.home))
    unchanged()
  }
})

test('离线练习 · 来源变化无法引用，确认前必须重新读取写入结果，中途也能退出',t=>{
  const {start,unchanged}=setup(t)
  const a=start(),b=start()
  writeFileSync(join(a.folder,'开发计划.md'),'# 无依据')
  assert.throws(()=>a.step('ask',{prompt:'找出未完成工作'}),/已变化/)
  a.close()
  assert.throws(()=>a.step('ask',{prompt:'还有哪些待办'}),/更新/)
  assert.ok(!existsSync(a.home))
  b.request()
  b.step('deny')
  const next=b.step('plan',{prompt:'只做离线地图，不写验收'})
  assert.doesNotMatch(next.after,/续传|验收/)
  b.step('allow')
  writeFileSync(b.file,'更改过的结果')
  assert.throws(()=>b.step('confirm'),/变化/)
  b.close()
  assert.ok(!existsSync(b.home))
  unchanged()
})
