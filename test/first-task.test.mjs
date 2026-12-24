import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { fixture } from './fixture.mjs'
import { Store } from '../src/store.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { submit, approve, claim, beginDispatch, settle, recover } from '../src/jobs.mjs'
import { executionSpace, forJob } from '../src/environment-ledger.mjs'
import { buildPrompt, contextFor } from '../src/memory.mjs'
import { adapter } from '../src/harness.mjs'
import { saveSpace } from '../src/spaces.mjs'

function flow(t) {
  const base=fixture(t)
  const {store}=base
  const rpc=(action,data)=>perform(store,action,data)
  const preview=data=>rpc('context',data)
  const withStamp=data=>({...data,stamp:preview(data).stamp})
  const view=id=>rpc('job',{id})
  return {...base,rpc,view,preview,withStamp}
}
test('M3 草稿 · 先写任务，无项目、无工具、重启、原位更新、并发编辑与双击确认',t=>{
  const {store,home,rpc,local,view,withStamp}=flow(t)
  const prompt='有哪些待办事项？'
  const start={clientKey:randomUUID(),prompt,unselected:true,deferTool:true}
  const saved=rpc('propose',start)
  assert.equal(saved.space,null)
  assert.equal(saved.agent,null)
  assert.throws(()=>rpc('propose',start),/已处理/)
  const s=local('project')
  const edit={id:saved.id,revision:view(saved.id).revision,prompt,space:s.id,agent:null,deferTool:true}
  const data=withStamp(edit)
  const updated=rpc('propose',data)
  assert.equal(updated.id,saved.id)
  assert.equal(updated.space,s.id)
  assert.equal(updated.agent,null)
  assert.throws(()=>approve(store,saved.id),/工具/)
  assert.throws(()=>rpc('propose',data),/更新/)
  const db=new Store(home)
  try {
    const job=perform(db,'job',{id:saved.id})
    assert.equal(job.prompt,prompt)
    assert.equal(job.plan,undefined)
    assert.equal(job.agent,null)
    const ready=withStamp({...edit,revision:job.revision,prompt:'先核对这周的待办事项。',agent:'pi'})
    assert.equal(perform(db,'dispatch',ready).status,'queued')
    assert.throws(()=>rpc('dispatch',ready),/已处理/)
    assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
    assert.equal(store.one('SELECT count(*) n FROM execution_records').n,1)
  } finally {db.close()}
})
test('M3 流程 · 本机预览不建任务、不启动程序，批准时核对根目录和本机程序版本',t=>{
  const {local,store,preview,rpc,withStamp,root}=flow(t)
  const s=local('api')
  const original=process.env.PATH
  try {
    process.env.PATH=root
    const command=join(root,'pi')
    writeFileSync(command,'#!/bin/sh\nexit 1\n',{mode:0o700})
    const data={space:s.id,agent:'pi',prompt:'查看入口'}
    const old=withStamp(data)
    assert.equal(preview(data).items.length,0)
    assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
    writeFileSync(command,'#!/bin/sh\nexit 99\n')
    assert.throws(()=>rpc('dispatch',old),/预览/)
    const second=withStamp(data)
    renameSync(s.root,s.root+'-old')
    mkdirSync(s.root)
    assert.throws(()=>rpc('dispatch',second),/预览/)
    const third=withStamp(data)
    const queued=rpc('dispatch',third)
    assert.throws(()=>rpc('dispatch',third),/已处理/)
    assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
    const claimed=claim(store)
    renameSync(s.root,s.root+'-new')
    mkdirSync(s.root)
    assert.equal(beginDispatch(store,claimed,[]),false)
    assert.equal(store.job(queued.id).status,'proposed')
  } finally { process.env.PATH=original }
})
test('M3 确认 · 单次收紧写权限传递到原目录执行和提示，不能扩大项目权限',t=>{
  const {store,local,withStamp,rpc}=flow(t)
  const s=local('app',{mode:'work'})
  const input={space:s.id,agent:'codex',prompt:'核对原文',analysisOnly:true}
  const locked=withStamp(input)
  assert.throws(()=>rpc('dispatch',{...locked,analysisOnly:false}),/预览/)
  rpc('dispatch',locked)
  const job=claim(store), effective=forJob(store,job)
  assert.equal(effective.mode,'plan')
  assert.equal(executionSpace(store,s.id).mode,'work')
  assert.ok(adapter(store.config,job.agent,effective).args.includes('read-only'))
  assert.match(buildPrompt(job,effective,contextFor(store,effective,job.prompt).payload),/不修改文件/)
  assert.throws(()=>saveSpace(store,{id:s.id,mode:'plan'},true),/占用/)
  // Simulate an external restore of a different project policy after claim.
  store.run("UPDATE spaces SET mode='plan' WHERE id=?",s.id)
  assert.equal(beginDispatch(store,job,[]),false)
  const next=withStamp({...input,id:job.id,analysisOnly:false,mode:'work'})
  rpc('dispatch',next)
  assert.equal(forJob(store,claim(store)).mode,'plan')
})
test('M3 批量 · 澄清、手动选定、恢复草稿都不扩展范围，不能冒用模型推荐',t=>{
  const {local,store,withStamp,rpc,view,preview}=flow(t)
  local('app',{label:'移动端',keywords:'图片、缓存'})
  local('admin',{label:'运营后台',keywords:'订单'})
  local('extra',{label:'其他项目',keywords:'闪退、图片、缓存'})
  const batch=['app','admin']
  const data={prompt:'订单页面闪退',space:'app',batch,deferTool:true}
  const p=preview(data)
  assert.equal(p.route.space,null)
  assert.equal(p.route.code,'conflict')
  assert.equal(p.agent,null)
  assert.throws(()=>preview({...data,space:'extra'}),/本批/)
  assert.throws(()=>preview({...data,routeToken:'fake'}),/本批/)
  const saved=rpc('propose',withStamp(data))
  const job=view(saved.id)
  assert.deepEqual(job.route.task.batch,batch)
  assert.equal(job.space,'app')
  const edit={space:job.space,id:job.id,agent:'pi',prompt:'看一下订单',revision:job.revision}
  assert.throws(()=>preview({...edit,batch:[...batch,'extra']}),/原批次/)
  assert.throws(()=>approve(store,job.id,{space:'extra',agent:'pi'}),/本批/)
  rpc('dispatch',withStamp(edit))
  assert.equal(store.job(job.id).space,'app')
  assert.equal(view(job.id).route.followup.space,'admin')
})
test('M3 关联 · 追问只继承选定的文字，不自动带上旧内容，不可在别的项目继续',t=>{
  const {local,store,rpc,withStamp,preview,view}=flow(t)
  local('a')
  local('b')
  const id=submit(store,{space:'a',agent:'pi',prompt:'上一项要求'}).id
  approve(store,id)
  beginDispatch(store,claim(store),[])
  settle(store,id,'succeeded','上一项私密回答')
  const child={space:'a',agent:'pi',parent:id,relation:'followup',prompt:'只看现在的内容'}
  assert.throws(()=>preview({...child,space:'b'}),/原项目/)
  const saved=rpc('propose',withStamp(child))
  assert.equal(view(saved.id).route.recommendation.kind,'followup')
  assert.equal(saved.prompt,child.prompt)
  assert.equal(saved.parent,id)
  assert.throws(()=>approve(store,saved.id,{space:'b'}),/原项目/)
  const next=withStamp({...child,id:saved.id})
  rpc('dispatch',next)
  const job=claim(store)
  const s=forJob(store,job)
  assert.doesNotMatch(buildPrompt(job,s,contextFor(store,s,job.prompt).payload),/上一项/)
  beginDispatch(store,job,[])
  recover(store)
  assert.equal(store.job(job.id).status,'unverified')
  assert.throws(()=>rpc('retry',{id:job.id}),/核实/)
  assert.throws(()=>rpc('dispatch',next),/已处理/)
  assert.throws(()=>preview({...child,parent:job.id}),/已完成/)
  assert.throws(()=>rpc('projectKnowledge',{id:job.id,body:'错误反馈',confirm:true}),/已完成/)
})
test('M3 建议 · 仅固定标记和已登记文档，不运行构建、不需要 README 或笔记',t=>{
  const {local,rpc,store}=flow(t)
  const get=s=>rpc('taskIdeas',{space:s.id})
  const swift=get(local('swift',{}, {'Package.swift':'// app','Some.swift':'private'}))
  assert.match(swift[0].prompt,/Package\.swift.*源码/)
  const docs=get(local('docs',{}, {'todo.txt':'任务'}))
  assert.match(docs[0].prompt,/资料/)
  assert.match(docs[1].prompt,/未完成/)
  const js=get(local('node',{}, {'README.md':'# 示例','package.json':'{}'}))
  assert.match(js[1].prompt,/启动方式和测试方法/)
  for (const set of [swift,docs,js]) {
    assert.equal(set.length,3)
    assert.ok(set.every(v=>v.prompt.includes('不要修改文件')))
  }
  assert.equal(snapshot(store).jobs.length,0)
  assert.equal(snapshot(store).taskTips,true)
  rpc('taskTips',{on:false})
  assert.equal(snapshot(store).taskTips,false)
})

test('M3 批次 · 从没有目标的草稿进入批量发现，原位登记范围，重开后不能发起跨批次语义调用',t=>{
  const {store,local,rpc,view,withStamp,preview}=flow(t)
  const prompt='检查缓存'
  const j=rpc('propose',{prompt,unselected:true,deferTool:true})
  local('app',{keywords:'缓存'})
  local('web')
  local('extra')
  const before=view(j.id)
  const edit={id:j.id,prompt,revision:before.revision,batch:['app','web'],unselected:true,deferTool:true}
  rpc('propose',edit)
  assert.throws(()=>rpc('suggest',{id:j.id,prompt,withScope:true}),/本批/)
  const next={...edit,revision:view(j.id).revision,agent:'pi',space:'app'}
  assert.throws(()=>preview({...next,space:'extra'}),/本批/)
  rpc('dispatch',withStamp(next))
  assert.deepEqual(view(j.id).route.task.batch,edit.batch)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
})
test('M3 恢复 · 原安装被覆盖、项目路径丢失都可预览和保存，但不能按其他程序或目录分发',t=>{
  const {store,local,rpc,view,preview,withStamp}=flow(t)
  const s=local('alpha',{mode:'work'})
  const data={space:s.id,prompt:'看一下这个 API 的入口',agent:'codex',instance:'codex:managed',allowUnavailable:true,allowWrite:false}
  const info=preview(data)
  assert.equal(info.blocked,true)
  assert.equal(info.space.mode,'plan')
  assert.equal(info.agentInfo.instance,'codex:managed')
  const saved=rpc('propose',{...data,stamp:info.stamp})
  assert.equal(view(saved.id).route.instance,'codex:managed')
  assert.throws(()=>rpc('dispatch',{...data,stamp:info.stamp,clientKey:randomUUID()}),/检查原 AI 工具/)
  renameSync(s.root,s.root+'-old')
  const choice={...data,instance:null,agent:'pi',id:saved.id,revision:view(saved.id).revision}
  const offline=preview(choice)
  assert.equal(offline.unavailableRoot,true)
  assert.throws(()=>rpc('dispatch',withStamp(choice)),/目录已移动/)
  rpc('propose',{...choice,stamp:offline.stamp})
  assert.equal(view(saved.id).agent,'pi')
  assert.equal(store.one('SELECT count(*) n FROM execution_records').n,0)
})

test('M3 重试 · 诊断和补充要求复用同一待确认任务，失败时保留原评价',t=>{
  const {store,local,rpc,view,withStamp}=flow(t)
  local('shop')
  const start=outcome=>{
    const {id}=rpc('dispatch',withStamp({prompt:'检查价格刷新逻辑',space:'shop',agent:'pi'}))
    const j=claim(store)
    beginDispatch(store,j,[])
    settle(store,id,outcome,'回答','暂不可用')
    return id
  }
  const failed=start('failed')
  assert.throws(()=>rpc('retry',{id:failed,revise:true}),/完成|成功/)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
  const retry=rpc('retry',{id:failed})
  assert.equal(rpc('retry',{id:failed}).id,retry.id)
  assert.equal(retry.status,'proposed')
  const current=view(retry.id)
  assert.equal(current.route.recommendation.kind,'retry')
  rpc('dispatch',withStamp({id:current.id,revision:current.revision,space:'shop',agent:'pi',prompt:current.prompt}))
  assert.throws(()=>rpc('retry',{id:failed}),/重试中/)
  const j=claim(store)
  beginDispatch(store,j,[])
  settle(store,j.id,'succeeded','已排查')
  rpc('feedback',{id:j.id,value:'useful'})
  const request={id:j.id,correction:'补上最小复现',revise:true}
  const next=rpc('retry',request)
  assert.equal(view(j.id).feedback,'revise')
  assert.equal(rpc('retry',request).id,next.id)
  assert.equal(next.parent,j.id)
  assert.match(next.prompt,/检查价格刷新逻辑\n补充要求：补上最小复现/)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,3)
  assert.equal(store.one('SELECT count(*) n FROM execution_records').n,2)
})

test('M3 局部编辑 · 只更新正文保留项目、安装和权限，明确清空后才重新选择',t=>{
  const {store,local,rpc,view,withStamp,preview}=flow(t)
  local('manual',{mode:'work'})
  const draft={space:'manual',prompt:'给出依据',agent:'codex',instance:'codex:managed',allowUnavailable:true,allowWrite:false}
  const {id}=rpc('propose',withStamp(draft))
  const change={id,revision:view(id).revision,prompt:'请说明查到的依据',allowUnavailable:true}
  const ready=withStamp(change)
  assert.equal(preview(change).agentInfo.instance,'codex:managed')
  assert.throws(()=>rpc('propose',{...ready,instance:null}),/预览/)
  rpc('propose',ready)
  const edited=view(id)
  assert.equal(edited.space,'manual')
  assert.equal(edited.route.instance,'codex:managed')
  assert.equal(edited.agent,'codex')
  assert.equal(edited.prompt,change.prompt)
  assert.equal(edited.route.task.analysisOnly,true)
  assert.throws(()=>rpc('dispatch',withStamp({...change,revision:edited.revision})),/检查原 AI 工具/)
  rpc('propose',withStamp({id,revision:edited.revision,agent:null,instance:null,deferTool:true}))
  const cleared=view(id)
  assert.equal(cleared.agent,null)
  assert.equal(cleared.route.instance,undefined)
  assert.equal(cleared.prompt,edited.prompt)
  assert.equal(cleared.space,'manual')
  assert.equal(store.one('SELECT count(*) n FROM execution_records').n,0)
})

test('M3 确认事务 · 校验预览后、写入授权前程序被替换，不消耗请求或留下任务',t=>{
  const {root,store,local,rpc,withStamp}=flow(t)
  local('app')
  const env=process.env.PATH,run=store.run
  const file=join(root,'pi')
  try {
    process.env.PATH=root
    writeFileSync(file,'#!/bin/sh\nexit 31\n',{mode:0o700})
    const data={clientKey:randomUUID(),space:'app',agent:'pi',prompt:'检查使用说明'}
    const ready=withStamp(data)
    let replaced=false
    store.run=function(sql,...args){
      const result=run.call(this,sql,...args)
      if (!replaced && sql.startsWith('INSERT INTO jobs(')) {
        replaced=true
        renameSync(file,file+'-before')
        writeFileSync(file,'#!/bin/sh\nexit 32\n',{mode:0o700})
      }
      return result
    }
    assert.throws(()=>rpc('dispatch',ready),/预览/)
    assert.equal(replaced,true)
    for (const table of ['jobs','job_routes','draft_requests','execution_records']) {
      assert.equal(store.one('SELECT count(*) n FROM '+table).n,0)
    }
    assert.throws(()=>rpc('dispatch',ready),/预览/)
    const queued=rpc('dispatch',withStamp(data))
    assert.equal(queued.status,'queued')
    assert.equal(store.one('SELECT count(*) n FROM jobs').n,1)
  } finally {
    store.run=run
    process.env.PATH=env
  }
})
