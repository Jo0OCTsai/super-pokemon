import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { zstdCompressSync, constants } from 'node:zlib'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, until } from './fixture.mjs'
import { installTransport, containerId } from './transport-fixture.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { readRemoteHistory, remoteCatalog, scanRemote } from '../src/discovery-remote.mjs'

const ssh='fixture.invalid'
const targets=[{kind:'ssh',ssh},{kind:'docker',container:'dev'},{kind:'ssh-docker',ssh,container:'dev'}]
function setup(t) {
  const f=fixture(t)
  const {root,store}=f
  const transport=installTransport(root)
  const old={...process.env}
  t.after(()=>{
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(old,key)) delete process.env[key]
    Object.assign(process.env,old)
  })
  Object.assign(process.env,{HOME:root,PATH:root+':/usr/bin:/bin',EXTRA_PRIVATE:'DO-NOT-SEND',OPENAI_API_KEY:'DO-NOT-SEND'})
  for (const key of ['DOCKER_HOST','DOCKER_CONTEXT','SUPER_POKEMON_WORKER']) delete process.env[key]
  const {session}=perform(store,'discoveryOpen')
  const api=(action,data)=>perform(store,'discovery'+action,{session,...data})
  const run=async(type,input)=>{
    const {operation}=api('Start',{type,confirm:true,...input})
    return until(()=>{const s=api('Status',{operation});return !s.active && s},12000)
  }
  const make=(name,marker)=>{
    const path=join(root,name)
    mkdirSync(path,{recursive:true})
    if (marker) writeFileSync(join(path,marker),'PRIVATE-FILE-CONTENTS')
    return path
  }
  const preview=rows=>api('Preview',{ids:rows.map(r=>r.id)})
  const commit=items=>api('Commit',{items,confirm:true})
  return {...f,...transport,make,api,run,preview,commit}
}

test('执行环境发现 · 仅读取具体别名和已登记主机，容器列表显式选择节点、过滤及空结果',async t=>{
  const {store,api,run,make,root,commands,configure}=setup(t)
  const dir=make('.ssh')
  saveSpace(store,{id:'registered',ssh:'dev@registered',root:'/projects/registered'})
  const conf=make('.ssh/config.d')
  writeFileSync(join(dir,'config'),'Host a b\n  HostName PRIVATE-HOST\nHost * !ignored host-? .bad -i\n'+
    'HOST = "alpha"\nMatch exec "touch leak"\nInclude config.d/*.conf\nInclude /etc/passwd\n')
  writeFileSync(join(conf,'dev.conf'),' Host dev-1 a # tail\nUser PRIVATE-USER')
  symlinkSync(join(dir,'config'),join(conf,'alias.conf'))
  assert.throws(()=>api('Hosts'),/确认/)
  assert.deepEqual((await api('Hosts',{confirm:true})).hosts,['a','alpha','b','dev-1','dev@registered'])
  assert.equal(existsSync(join(root,'leak')),false)
  assert.deepEqual(commands(),[])
  assert.throws(()=>api('Start',{type:'containers',ssh}),/确认/)
  assert.throws(()=>api('Start',{type:'containers',confirm:true,ssh:'-oBad'}))
  const id='c'.repeat(64)
  configure({containers:id+'\tdev-one\nbad-row\n'+id+'\tspm-0b58b94a-1ce5-4265-a029-df68913e0564\n'})
  for (const host of ['',ssh]) {
    const listed=await run('containers',{ssh:host})
    assert.deepEqual(listed.containers,[{container:'dev-one',containerId:id}])
    assert.equal(listed.skipped,2)
    assert.deepEqual(listed.rows,[])
  }
  configure({containers:''})
  assert.deepEqual((await run('containers',{ssh:''})).containers,[])
  configure({remoteHost:'tcp://remote.invalid:2375'})
  assert.equal((await run('containers',{ssh})).issue,'docker')
  assert.equal(commands().filter(c=>c.args[0]==='ps').length,3)
  assert.ok(!commands().some(c=>c.args.includes('exec')))
})

test('跨环境 · 同路径本机、SSH、Docker 和 SSH 内容器分开，预览与登记不接管权限或执行',async t=>{
  const {store,root,api,run,make,preview,commit,commands}=setup(t)
  const path=make("开发 区/同名 ' $(touch leak)",'go.mod')
  writeFileSync(join(path,'README.md'),'项目职责：PRIVATE-FILE-CONTENTS')
  await run('choose',{paths:[path]})
  for (const target of targets) {
    const result=await run('remoteScan',{target,path:'~/开发 区'})
    assert.ok(!result.issue,JSON.stringify(result))
    assert.equal(result.visited,2)
  }
  const {rows}=await run('remotePaths',{target:targets[2],text:path})
  assert.deepEqual(rows.map(r=>r.target?.kind),[undefined,'ssh','docker','ssh-docker'])
  assert.ok(rows.every(r=>r.root===path && r.type==='Go' && !r.existing))
  assert.equal(rows[3].sources.length,2)
  assert.equal(existsSync(join(root,'leak')),false)
  assert.doesNotMatch(JSON.stringify(commands()),/开发 区|同名|DO-NOT-SEND/)
  assert.doesNotMatch(JSON.stringify(snapshot(store)),/同名/)
  const items=await preview(rows)
  assert.ok(items.every(p=>p.token),JSON.stringify(items))
  assert.doesNotMatch(JSON.stringify(items.slice(1)),/PRIVATE-FILE-CONTENTS/)
  assert.equal(store.spaces().length,0)
  items[3].summary='支付订单'
  items[3].keywords='履约，退款'
  Object.assign(items[3],{target:targets[0],path:'/tmp/bogus',mode:'work',personal:true,agent:'pi',refs:['secret.md']})
  const result=await commit(items)
  const projects=result.map(r=>store.requireSpace(r.project.id))
  assert.deepEqual(projects.map(p=>p.kind),['local','ssh','docker','ssh-docker'])
  assert.ok(projects.every(p=>p.root===path && p.mode==='plan' && !p.personal))
  for (const p of projects.slice(1)) {
    assert.deepEqual(p.refs,[])
    assert.equal(p.policy,'vault')
    assert.equal(p.containerId,p.container?containerId:'')
  }
  const remote=projects[3]
  assert.equal(remote.ssh,ssh)
  const batch=projects.map(s=>s.id)
  const prompt='查一下退款失败'
  assert.equal(perform(store,'projectRecommend',{spaces:batch,prompt}).space,remote.id)
  const input={batch,prompt,space:remote.id,agent:'zcode'}
  const payload=perform(store,'context',input)
  assert.equal(payload.space.kind,'ssh-docker')
  assert.equal(payload.agent,'zcode')
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
  assert.ok((await commit(items)).every(r=>r.existing))
  await api('Clear')
  assert.equal((await run('remoteScan',{target:targets[1],path})).rows[0].existing,projects[2].id)
  assert.equal(store.spaces().length,4)
})

test('跨环境 · 具体目录、深度、依赖、敏感目录、链接、无标记路径、撤回与单项重试',async t=>{
  const {store,root,api,run,make,preview,commit,commands}=setup(t)
  const target=targets[0],path=make('work')
  const repo=make('work/repo','package.json'),nested=make('work/repo/app','Cargo.toml')
  make('work/repo/app/sub','Gemfile')
  make('work/dist/lib','go.mod')
  make('work/node_modules/module','go.mod')
  make('work/.hidden','go.mod')
  make('work/other')
  symlinkSync(nested,join(path,'link'))
  symlinkSync(join(nested,'Cargo.toml'),join(path,'other','Cargo.toml'))
  const manual=make('empty')
  for (const bad of [{target:{...target,ssh:'-oFail'}},{target:{kind:'docker',container:'dev; ls'}},
    {target:{kind:'local'}},{target:{...target,container:'dev'}},{depth:7},{confirm:false},{path:'/'},{path:'~/'},
    {path:path+'\n'+repo},{path:path+'/../x'},{path:path+'/.ssh'},{path:'file:///tmp/xyz'}])
    assert.throws(()=>api('Start',{type:'remoteScan',path,target,confirm:true,...bad}))
  assert.equal(commands().length,0)
  assert.equal((await run('remoteScan',{target,path:root})).issue,'scope')
  assert.equal((await run('remoteScan',{target,path:join(path,'link')})).issue,'outside')
  const result=await run('remoteScan',{target,path,depth:2})
  assert.deepEqual(result.rows.map(r=>r.root),[repo,nested])
  assert.ok(result.rows[1].notes.some(n=>n.includes('嵌套')))
  const missing=join(path,'missing')
  const more=await run('remotePaths',{target,text:repo+'\n'+manual+'\n'+missing})
  assert.equal(more.rows[3].issue,'missing')
  assert.equal(more.rows[2].type,'普通文件夹')
  const removed=await api('Remove',{source:result.rows[0].sources[0]})
  assert.deepEqual(removed.rows.map(r=>r.root),[repo,manual,missing])
  make('work/missing')
  const again=await run('retry',{id:more.rows[3].id})
  assert.ok(again.rows.every(r=>!r.issue && r.target.kind==='ssh'))
  const items=await preview(again.rows)
  renameSync(repo,repo+'.old')
  make('work/repo','package.json')
  const added=await commit(items)
  assert.ok(added[0].retryDirectory)
  assert.equal(store.spaces().length,2)
  assert.ok(store.spaces().every(s=>s.ssh===ssh))
})

test('跨环境 · 容器重建、离线与关闭窗口均不带入旧授权',async t=>{
  const {store,make,api,run,preview,commit,commands,configure}=setup(t)
  const target=targets[1],path=make('container','go.mod')
  const {rows}=await run('remoteScan',{target,path})
  const items=await preview(rows)
  const count=commands().filter(c=>c.args[0]==='exec').length
  configure({id:'b'.repeat(64)})
  assert.ok((await commit(items))[0].retryDirectory)
  assert.equal(commands().filter(c=>c.args[0]==='exec').length,count)
  assert.equal((await run('remoteScan',{target:{...target,containerId},path})).issue,'containerChanged')
  assert.equal((await run('retry',{id:rows[0].id})).issue,'containerChanged')
  configure({reject:true})
  assert.equal((await run('remoteScan',{target:targets[0],path})).issue,'connection')
  configure({})
  const valid=await preview(rows)
  configure({delay:1500})
  const pending=commit(valid)
  await api('Close')
  await assert.rejects(pending,/取消|关闭/)
  assert.equal(store.spaces().length,0)
})

test('跨环境 · 目标端回包无法带入清单以外的路径、标记或诊断',async()=>{
  const target=targets[0]
  const frame=(path,marker)=>['spm1','/home/dev',path,'1:2','',marker,'done','1','0','0','',''].join('\0')
  for (const out of ['PRIVATE',frame('/other/root','.git'),frame('/src/a/b','.git'),frame('/src/a','bogus')]) {
    await assert.rejects(scanRemote({execute:async()=>out,target,roots:[]},['/src'],1),/protocol/)
  }
})

test('目标工具历史 · 显式选择 Codex、Claude Code、ZCode、Pi 与 dsh，跨来源计数合并，不执行工具或带回正文',async t=>{
  const {root,api,make,run,commands,store}=setup(t)
  const target=targets[2],path=make('project','pom.xml')
  const privateData='PRIVATE-CONVERSATION'
  const sources=['codex','claude','zcode','pi','dsh']
  assert.throws(()=>api('Start',{type:'remoteHistory',target,sources}),/允许/)
  assert.throws(()=>api('Start',{type:'remoteHistory',target,sources:['fake'],confirm:true}),/来源/)
  assert.equal(commands().length,0)
  for (const id of sources) writeFileSync(join(root,id),'#!/bin/sh\ntouch "$HOME/invoked"\n',{mode:0o700})
  symlinkSync(process.execPath,join(root,'node'))
  const zcode=new DatabaseSync(join(make('.zcode/cli/db'),'db.sqlite'))
  zcode.exec('CREATE TABLE session(id TEXT, directory TEXT, time_updated INTEGER, workspace_id TEXT, title TEXT)')
  const zrow=zcode.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?)')
  zrow.run('sess_'+randomUUID(),path,1700000000000,null,privateData)
  zrow.run('sess_'+randomUUID(),path,1700000000000,'remote:docker:other:'+path,privateData)
  zcode.close()
  const codex=new DatabaseSync(join(make('.codex'),'state_5.sqlite'))
  codex.exec('CREATE TABLE threads(id TEXT, cwd TEXT, updated_at INTEGER, source TEXT, archived INTEGER, title TEXT)')
  for (const archived of [0,1]) codex.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?)').run(randomUUID(),path,1700000000,'cli',archived,privateData)
  codex.close()
  const id=randomUUID(),common={type:'session',id,cwd:path}
  const claude=join(make('.claude/projects/-project'),id+'.jsonl')
  writeFileSync(claude,JSON.stringify({type:'queue-operation',content:privateData})+'\n'+
    JSON.stringify({type:'user',isSidechain:false,message:{content:privateData,cwd:'/private'},cwd:path,sessionId:id})+'\n')
  const pi=join(make('.pi/agent/sessions/--project--'),'2026-12-01T09-24-00-000Z_'+id+'.jsonl')
  writeFileSync(pi,JSON.stringify({...common,timestamp:'2026-12-01T09:24:00Z',version:3})+'\n'+privateData)
  const dsh=join(make('.dsh/sessions/--project--/'+id),'session.v4.jsonl.zstd')
  const header=zstdCompressSync(JSON.stringify({...common,version:4,delegationDepth:0})+'\n',
    {params:{[constants.ZSTD_c_contentSizeFlag]:0,[constants.ZSTD_c_checksumFlag]:1}})
  header[5]=0x58 // v4 streaming writer's window descriptor
  writeFileSync(dsh,Buffer.concat([header,Buffer.from('not another zstd frame: '+privateData)]))
  const first=await run('remoteHistory',{target,sources})
  assert.equal(first.records,sources.length,JSON.stringify(first.results))
  assert.equal(first.rows.length,1)
  assert.equal(first.rows[0].count,sources.length)
  assert.equal(first.rows[0].target.containerId,containerId)
  assert.equal(first.rows[0].sources.length,sources.length)
  assert.ok(first.rows[0].recommended && !first.issue)
  assert.ok(!JSON.stringify([first,commands(),snapshot(store)]).includes(id))
  assert.doesNotMatch(JSON.stringify([first,commands(),snapshot(store)]),/PRIVATE-CONVERSATION/)
  const second=await run('remoteHistory',{target,sources:['claude']})
  assert.equal(second.rows[0].count,sources.length)
  assert.equal((await api('Remove',{source:second.results[0].source})).rows[0].count,sources.length-1)
  const separate=await run('remoteHistory',{target:targets[0],sources:['claude']})
  assert.equal(separate.rows.length,2)
  assert.equal(separate.rows[1].count,1)
  const docker=await run('remoteHistory',{target:targets[1],sources:['claude']})
  assert.equal(docker.rows.length,3)
  assert.equal(docker.rows.find(row=>row.target.kind==='docker').count,1)
  assert.equal(existsSync(join(root,'invoked')),false)
})

test('Claude Code · 直接检查目标端读取器输出，正文、嵌套路径、解析错误和原生 ID 不上行',async t=>{
  const {root,make}=setup(t)
  const folder=make('.claude/projects/-sample'),cwd=make('工作 空间'),sessionId=randomUUID()
  symlinkSync(process.execPath,join(root,'node'))
  const data={type:'user',isSidechain:false,message:{content:'PRIVATE-BODY',cwd:'/PRIVATE-INNER'},cwd,sessionId}
  writeFileSync(join(folder,sessionId+'.jsonl'),JSON.stringify(data)+'\n')
  writeFileSync(join(folder,randomUUID()+'.jsonl'),'{"type":"user","message":"PRIVATE-PARSE-ERROR"\n')
  const connection={execute([bin,...args],input) {
    const output=execFileSync(bin,args,{input,encoding:'utf8',env:{HOME:root,PATH:root+':/usr/bin:/bin'}})
    assert.ok(!output.includes(sessionId))
    assert.doesNotMatch(output,/PRIVATE|message|sessionId/)
    const {rows}=JSON.parse(output)
    assert.deepEqual(rows.map(row=>Object.keys(row).sort()),[['at','cwd','key']])
    assert.match(rows[0].key,/^[0-9a-f]{64}$/)
    return output
  }}
  const result=await readRemoteHistory(connection,remoteCatalog.find(s=>s.id==='claude'))
  assert.equal(result.skipped,1)
  assert.deepEqual([...result.origins.keys()],[cwd])
})

test('目标工具历史 · 缺少运行时或记录时保留其他找到的项目，可直接查找',async t=>{
  const {make,run,root}=setup(t)
  const target=targets[0],path=make('project','go.mod')
  const first=await run('remoteScan',{target,path})
  assert.equal(first.rows.length,1)
  const history=await run('remoteHistory',{target,sources:['codex']})
  assert.ok(['runtime','absent'].includes(history.results[0].issue))
  symlinkSync(process.execPath,join(root,'node'))
  const missing=await run('remoteHistory',{target,sources:['pi','zcode','claude']})
  assert.deepEqual(missing.results.map(r=>r.issue),['absent','absent','absent'])
  assert.equal(missing.rows.length,1)
})

test('批量外部项目 · 长目录清单不被显示截断，按节点合并核对并限制每批 100 项',async t=>{
  const {root,store,make,run,api,preview,commit,commands}=setup(t)
  const target=targets[0],dir=Array(4).fill('d'.repeat(128)).join('/')
  const paths=Array.from({length:103},(_,i)=>make(dir+'/repo-'+i,'go.mod'))
  make(dir+'/Pods/ignored','go.mod')
  make(dir+'/Vendor/ignored','go.mod')
  const result=await run('remoteScan',{target,path:join(root,dir)})
  assert.equal(result.issue,undefined)
  assert.equal(result.visited,104)
  assert.deepEqual(result.rows.map(r=>r.root).sort(),paths.sort())
  assert.ok(JSON.stringify(result.rows.map(r=>r.root)).length>48000)
  assert.throws(()=>preview(result.rows),/100/)
  assert.throws(()=>api('Start',{type:'remotePaths',target,text:paths.join('\n'),confirm:true}),/100/)
  assert.equal(commands().length,1)
  const items=await preview(result.rows.slice(0,100))
  assert.ok(items.every(item=>item.token))
  const registered=await commit(items)
  assert.ok(registered.every(item=>item.project))
  assert.equal(commands().length,3)
  assert.equal(store.spaces().length,100)
  assert.equal(store.one('SELECT count(*) n FROM jobs').n,0)
})

test('容器清单只作选择，列出后纳入受管环境的容器不能再次直连，其他节点不受影响',async t=>{
  const {store,make,run,commands,root}=setup(t)
  const project=make('sources/sample','go.mod')
  const before=await run('containers',{ssh:''})
  assert.deepEqual(before.containers,[{container:'dev',containerId}])
  saveSpace(store,{id:'sample',root:project})
  const plan=JSON.stringify({storage:{root:join(root,'copies')}})
  store.run('INSERT INTO environments(id,creation_key,intent,space,agent,instance,plan,resources,phase,created,updated) '+
    'VALUES(?,?,?,?,?,?,?,?,?,?,?)',randomUUID(),randomUUID(),'sample','sample','codex','local',plan,
    JSON.stringify({containerId}),'ready',Date.now(),Date.now())
  const denied=await run('remoteScan',{target:{kind:'docker',...before.containers[0]},path:project})
  assert.equal(denied.issue,'protected')
  assert.equal((await run('containers',{ssh:''})).containers.length,0)
  assert.deepEqual((await run('containers',{ssh})).containers,before.containers)
  assert.equal(commands().filter(c=>c.args[0]==='exec').length,0)
})
