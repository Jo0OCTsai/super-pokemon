import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, until } from './fixture.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { listHistory } from '../src/discovery-protocol.mjs'
import { localHeaders } from '../src/discovery-local-headers.mjs'
import { discoverySources, readHistory } from '../src/discovery-sources.mjs'
import { childEnvironment } from '../src/process.mjs'

const version='0.180.0'
const privateValue='SENSITIVE-SESSION-TEXT'
const thread={id:'native-private-id',cwd:'/sample/客户端',source:'cli',ephemeral:false,updatedAt:1700000000,
  preview:privateValue,name:privateValue,turns:[{prompt:privateValue,reply:privateValue}],gitInfo:{branch:privateValue}}
const acp={protocolVersion:1,agentInfo:{name:'deepseek-harness-acp'},agentCapabilities:{sessionCapabilities:{list:{}}}}
const codex={userAgent:'codex_cli_rs/'+version+' (Mac OS)'}
const signal=()=>new AbortController().signal

test('发现协议 · Codex 只用初始化和索引分页，丢弃标题、对话和子代理，跳过未知节点',async()=>{
  const calls=[],seen=[]
  const peer={
    async call(name,params) {
      calls.push({name,params})
      if (name==='initialize') return codex
      assert.equal(name,'thread/list')
      assert.equal(params.useStateDbOnly,true)
      assert.equal(params.archived,false)
      assert.equal(params.sortKey,'updated_at')
      if (params.cursor==='cursor') return {data:[{...thread,id:'two',updatedAt:-1}]}
      assert.ok(!params.cursor)
      const skipped=[{ephemeral:true},{parentThreadId:'x'},{source:{subagent:'other'}},{source:'unknown'},{id:'\0'},
        {archived:true},{cwd:'/a/../b'},{cwd:'~/project'},{cwd:'/app/sk-aaaaaaaaaaaaaaa'},{environments:[{environmentId:'ssh'}]}]
      return {data:[thread,...skipped.map(change=>({...thread,...change}))],nextCursor:'cursor'}
    },
    notify(name){calls.push({name})},
  }
  const more=await listHistory(peer,{version,signal:signal(),id:'codex'},(rows,skipped)=>seen.push({rows,skipped}))
  assert.equal(more,false)
  assert.deepEqual(calls.map(c=>c.name),['initialize','initialized','thread/list','thread/list'])
  assert.deepEqual(seen.map(r=>r.skipped),[10,0])
  assert.deepEqual(seen.map(r=>r.rows[0].at),[1700000000000,null])
  assert.deepEqual(Object.keys(seen[0].rows[0]),['key','cwd','at'])
  assert.doesNotMatch(JSON.stringify(seen),/SENSITIVE|native-private-id/)
})

test('发现协议 · 先协商 ACP 版本与列表能力，更新时间可空，异常游标及请求拒绝不会恢复对话',async()=>{
  const seen=[]
  let calls=[]
  const listing=hello=>({call:async(name,args)=>{
    calls.push(name)
    if (name==='initialize') return hello
    assert.equal(name,'session/list')
    assert.deepEqual(args,args.cursor?{cursor:'repeated'}:{})
    return {sessions:[{sessionId:thread.id,cwd:thread.cwd,title:privateValue,updatedAt:'2025-06-20T00:00:00Z'},
      {sessionId:'no-date',cwd:thread.cwd,title:privateValue},{sessionId:'no-dir'}],nextCursor:'repeated'}
  }})
  const options={id:'dsh',signal:signal()}
  for (const hello of [{...acp,protocolVersion:2},{...acp,agentCapabilities:{}},{...acp,agentInfo:{name:'unknown'}}]) {
    calls=[]
    await assert.rejects(listHistory(listing(hello),options,()=>assert.fail('无能力不能列举')))
    assert.deepEqual(calls,['initialize'])
  }
  calls=[]
  await assert.rejects(listHistory(listing(acp),options,(rows,skipped)=>seen.push({rows,skipped})))
  assert.deepEqual(calls,['initialize','session/list','session/list'])
  assert.equal(seen[0].skipped,1)
  assert.deepEqual(seen[0].rows.map(r=>r.at),[Date.parse('2025-06-20T00:00:00Z'),null])
  assert.doesNotMatch(JSON.stringify(seen),/SENSITIVE|native-private-id/)
})

test('发现协议 · 请求有页面与记录总量上限，中止后丢弃迟到的页面',async()=>{
  const controller=new AbortController()
  let page=0,rows=0
  const peer={notify(){},call:async name=>name==='initialize'?codex:
    {data:Array(35).fill(thread),nextCursor:String(++page)}}
  const options={id:'codex',version,signal:controller.signal}
  assert.equal(await listHistory(peer,options,items=>{rows+=items.length}),true)
  assert.equal(rows,300)
  assert.equal(page,9)
  page=0
  const sparse={notify(){},call:async name=>name==='initialize'?codex:{data:[],nextCursor:String(++page)}}
  assert.equal(await listHistory(sparse,options,()=>{}),true)
  assert.equal(page,12)
  await assert.rejects(listHistory({notify(){},call:async name=>{
    if(name==='initialize') return codex
    controller.abort()
    return {data:[thread]}
  }},options,()=>assert.fail('取消后不得返回目录')),/abort/i)
  await assert.rejects(listHistory(peer,{id:'codex',version:'0.179.0',signal:signal()},()=>assert.fail('握手版本不符')))
})

function isolated(t) {
  const f=fixture(t)
  const old={...process.env}
  t.after(()=>{
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key]
    Object.assign(process.env,old)
  })
  for (const name of Object.keys(process.env)) if (/^(CODEX_|DSH_|PI_|CLAUDE_|SPM_CLAUDE_|SUPER_POKEMON_)/.test(name)) delete process.env[name]
  Object.assign(process.env,{HOME:f.root,PATH:f.root+':/usr/bin:/bin'})
  return f
}
const fileName=id=>'2026-12-01T09-24-00-000Z_'+id+'.jsonl'
function append(root,id,cwd,override={}) {
  const value={type:'session',id,cwd,timestamp:'2026-12-01T09:24:00Z',version:3,...override}
  writeFileSync(join(root,fileName(id)),JSON.stringify(value)+'\n'+privateValue+'\n')
}
test('发现协议 · Pi 只接受 v3 首行、默认目录和普通文件，拒绝不匹配的标识、超限、未知格式和链接',t=>{
  const {root}=isolated(t)
  const dir=join(root,'--abc--')
  mkdirSync(dir)
  append(dir,'one',root)
  append(dir,'two',root,{id:'mismatched'})
  append(dir,'three',root,{version:4})
  append(dir,'four',root,{other:'a'.repeat(5000)})
  append(root,'flat',root)
  symlinkSync(join(dir,fileName('one')),join(dir,fileName('five')))
  symlinkSync(dir,join(root,'--alias--'))
  const rows=[]
  const result=localHeaders('pi',root,false,row=>rows.push(row))
  assert.equal(result.skipped,3)
  assert.equal(rows.length,1)
  assert.equal(rows[0].cwd,root)
  localHeaders('pi',root,true,row=>rows.push(row))
  assert.equal(rows.length,2)
  assert.notEqual(rows[0].key,rows[1].key)
  assert.doesNotMatch(JSON.stringify(rows),/SENSITIVE|mismatched/)
})

test('发现协议 · 授权前不查历史，隔离位置和会话键，重试不重复计数，撤回不遗留候选',async t=>{
  const {store,root,home}=isolated(t)
  const path=join(root,'pi'),marker=join(root,'unexpected')
  writeFileSync(path,'#!/bin/sh\ntouch "'+marker+'"\n',{mode:0o700})
  const profile=join(root,'profile'),cwd=join(root,'project')
  process.env.PI_CODING_AGENT_SESSION_DIR=profile
  const open=()=>perform(store,'discoveryOpen')
  const {session,sources}=open()
  const entry=sources.find(t=>t.id==='pi')
  assert.ok(entry.stamp && !existsSync(profile))
  const start=input=>perform(store,'discoveryStart',{type:'history',session,...input})
  for (const input of [{sources:[entry]},{sources:[],confirm:true},{sources:[entry,entry],confirm:true},{sources:[{...entry,stamp:'old'}],confirm:true}])
    assert.throws(()=>start(input))
  assert.equal(existsSync(marker),false)
  mkdirSync(profile)
  mkdirSync(cwd)
  append(profile,'first',cwd)
  append(profile,'second',cwd)
  const run=async()=>{
    const {operation}=start({sources:[{...entry,location:root,path:root}],confirm:true})
    return until(()=>{const s=perform(store,'discoveryStatus',{session,operation});return s.active?null:s})
  }
  process.env.PI_CODING_AGENT_SESSION_DIR=root
  assert.equal((await run()).results[0].issue,'changed')
  process.env.PI_CODING_AGENT_SESSION_DIR=profile
  let candidate
  for(let i=0;i<2;i++){
    const s=await run()
    assert.deepEqual(s.rows.map(r=>[r.root,r.count,r.sources]),[[cwd,2,['pi:external']]])
    candidate??=s.rows[0].id
    assert.equal(candidate,s.rows[0].id)
    assert.doesNotMatch(JSON.stringify(s),/SENSITIVE|first|second|"key"/)
  }
  assert.equal(perform(store,'discoveryRefresh',{session}).rows[0].id,candidate)
  process.env.PI_CODING_AGENT_SESSION_DIR=join(root,'another')
  const updated=perform(store,'discoveryRefresh',{session})
  assert.deepEqual(updated.rows,[])
  assert.notEqual(updated.sources.find(s=>s.id==='pi').stamp,entry.stamp)
  assert.throws(()=>start({sources:[entry],confirm:true}),/重新选择/)
  process.env.PI_CODING_AGENT_SESSION_DIR=profile
  perform(store,'discoveryRefresh',{session})
  assert.equal((await run()).rows.length,1)
  assert.equal(existsSync(marker),false)
  assert.ok(!JSON.stringify(snapshot(store)).includes(cwd))
  const removed=await perform(store,'discoveryRemove',{session,source:entry.instance})
  assert.deepEqual(removed.rows,[])
  for (const file of readdirSync(home).filter(name=>name.startsWith('state.sqlite'))) {
    const contents=readFileSync(join(home,file))
    assert.ok(!contents.includes(privateValue) && !contents.includes(cwd))
  }
  store.config.agents.pi={bin:path,args:['custom']}
  assert.ok(discoverySources(store).find(t=>t.id==='pi').reason)
  assert.equal((await run()).results[0].issue,'changed')
})

test('发现协议 · 位置交叉、身份变化、符号链接和私有环境变量均不会扩大授权',async t=>{
  const {store,root,home}=isolated(t)
  const bin=join(root,'codex')
  writeFileSync(bin,'#!/bin/sh\nexit 7\n',{mode:0o700})
  const source=()=>discoverySources(store).find(s=>s.id==='codex')
  const read=s=>readHistory(store,s,signal(),()=>assert.fail('不应出现候选'))
  process.env.CODEX_HOME=join(home,'ai-tools/codex/profile')
  assert.ok(source().reason && !source().stamp)
  process.env.CODEX_HOME=join(root,'shadow')
  symlinkSync(home,process.env.CODEX_HOME)
  assert.equal((await read(source())).issue,process.platform==='darwin'?'scope':'changed')
  const first=source()
  chmodSync(bin,0o600)
  assert.equal((await read(first)).issue,'changed')
  assert.equal(childEnvironment({runtime:'custom',env:{HOME:root}},{}).HOME,root)
  assert.ok(!('OPENAI_API_KEY' in childEnvironment({runtime:'custom'},{OPENAI_API_KEY:'sample'})))
})

test('发现协议 · 一处索引缺失不影响下一处，手动扫描跳过自定义会话目录',async t=>{
  const {store,root}=isolated(t)
  const base=join(root,'projects'),profile=join(base,'session_store'),cwd=join(base,'app')
  for (const tool of ['codex','pi']) writeFileSync(join(root,tool),'#!/bin/sh\nexit 43\n',{mode:0o700})
  mkdirSync(profile,{recursive:true})
  mkdirSync(cwd)
  process.env.PI_CODING_AGENT_SESSION_DIR=profile
  process.env.CODEX_HOME=join(root,'unknown')
  writeFileSync(join(cwd,'go.mod'),'')
  writeFileSync(join(profile,'Package.swift'),'')
  append(profile,'first',cwd)
  const {session,sources}=perform(store,'discoveryOpen')
  const start=async(type,data)=>{
    const {operation}=perform(store,'discoveryStart',{type,session,...data})
    return until(()=>{const s=perform(store,'discoveryStatus',{session,operation});return s.active?null:s})
  }
  if (process.platform==='darwin') {
    const selection=['codex','pi'].map(id=>sources.find(s=>s.id===id))
    const s=await start('history',{sources:selection,confirm:true})
    assert.equal(s.results[0].issue,'absent')
    assert.equal(s.results[1].records,1)
    assert.deepEqual(s.rows.map(r=>r.root),[cwd])
  }
  assert.deepEqual((await start('scan',{path:base})).rows.map(r=>r.root),[cwd])
  assert.equal((await start('scan',{path:profile})).issue,'scope')
  assert.equal((await start('choose',{paths:[profile]})).rows.find(r=>r.root===profile).issue,'private')
})
