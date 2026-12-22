import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { dirname,join } from 'node:path'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { referenceFixture } from './managed-reference-fixture.mjs'
import { fixtureImage,sessionSmoke } from './managed-session-fixture.mjs'
import { expireEnvironment } from '../src/environment-provider.mjs'
import { Store } from '../src/store.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { saveConfig } from '../src/settings.mjs'
import { perform } from '../src/app.mjs'
import { unixEndpoint } from '../src/transport.mjs'
import { startDaemon } from '../src/daemon.mjs'
import { which } from '../src/common.mjs'
import { RunnerStore } from '../src/runner-store.mjs'
import { setupNode,startListener } from '../test/runner-fixture.mjs'
import { until } from '../test/fixture.mjs'
import { privateSSH } from '../test/ssh/fixture.mjs'
import { runnerRpc } from '../src/runner-client.mjs'
import { RunnerError } from '../src/runner-contract.mjs'

const endpoint=unixEndpoint(!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST ||
  execFileSync('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],{encoding:'utf8'}).trimEnd())
const docker=(...args)=>execFileSync('docker',['--host',endpoint,...args],
  {encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']}).trim()
let image='alpine:latest'
let imageId=docker('image','inspect','--format','{{.Id}}',image)
// Discover the version in the exact local fixture image without pulling,
// mounts, login data, capabilities or network access.
assert.match(imageId,/^sha256:[0-9a-f]{64}$/)
assert.equal(docker('image','inspect','--format','{{json (index .Config "Volumes")}}',imageId),'null')
let version=docker('run','--rm','--pull=never','--read-only','--network=none','--cap-drop=ALL',
  '--security-opt=no-new-privileges','--cpus=0.5','--memory=128m','--pids-limit=48','--user=1000:1000',
  '--entrypoint','/bin/busybox',imageId,'--help').match(/BusyBox v([0-9.]+)/)?.[1]
assert.ok(version)
const base=realpathSync(mkdtempSync(join(tmpdir(),'spm-managed-')))
const remote=process.argv.includes('--runner')
const expire=process.argv.includes('--expiry')
const sessions=process.argv.includes('--sessions')
const ui=process.argv.includes('--workbench')
const faults=process.argv.includes('--faults')
const references=process.argv.includes('--references')
const mixed=process.argv.includes('--mixed')?await import('./managed-mixed-fixture.mjs'):null
assert.ok(!mixed || remote && !sessions && !ui && !expire && !references && !faults)
assert.ok(!references || !(sessions || expire || faults || ui))
assert.ok(!faults || !(remote || sessions || expire || ui))
assert.ok(!ui || !(remote || sessions || expire))
const agent=sessions?'codex':'audit'
let fixture
assert.ok(!expire || !remote)
const f=remote?setupNode({dir:base}):null
const store=new Store(join(base,'private'))
const home=f?.home || store.home
const root=f?.space.root || join(base,'source')
if (!f) mkdirSync(root)
writeFileSync(join(root,'note.txt'),'original')
if (sessions) {
  assert.ok(!expire)
  fixture=fixtureImage(docker,base,imageId)
  imageId=image=fixture.image
  version='0.179.0'
}
const template={id:'offline',name:'Alpine · 离线检查',image,imageId,uid:process.getuid()||1000,gid:process.getgid()||1000,bindAccess:'private-parent',cpus:0.5,memoryMiB:128,
  pids:48,agents:{[agent]:version},reports:['tests.txt'],autoCleanup:expire}
const sentinel=references?referenceFixture(template,remote):null
const agents={audit:{bin:'busybox',versionFlag:'--help',args:['sh','-c',
  (ui?'sleep 2; ':'')+'cat >/dev/null; test -z "$OPENAI_API_KEY" || exit 2; '+
  (sentinel?.script || '')+'echo result >note.txt; echo "2 passed" > tests.txt; echo OK']}}
const call=(action,data={})=>perform(store,action,data)
const opts={space:'api',mode:'docker',template:'offline',agent,autoCleanup:expire}
let daemon,node,listener
try {
  saveConfig(store,{environmentTemplates:[template],agents})
  if (remote) {
    f.policy.agents=agents
    Object.assign(f.rule,{agent,version,mode:'work',copies:['docker'],templates:['offline'],
      transfer:true,cleanup:true,direct:false,sessions})
    f.policy.environments={root:home+'-work',max:2,days:10,templates:[template],reports:['tests.txt']}
    const pins=mixed?mixed.prepareMixed(f,store,template):{agent,agentVersion:version}
    f.write()
    f.env.PATH=[base,dirname(which('git')),dirname(which('docker')),'/usr/bin','/bin'].join(':')
    node=new RunnerStore(home)
    listener=await startListener(f,{DOCKER_HOST:endpoint,...sentinel?.dummy})
    if (process.argv.includes('--ssh')) {
      const {target,spawnChild}=privateSSH(base)
      f.space.ssh=target
      f.rpc=(s,msg,opts)=>runnerRpc(s,msg,{...opts,spawnChild})
      console.log('· 由临时密钥、独立配置和管道 OpenSSH 测试端传递 Runner 命令')
    }
    store.environmentRpc=f.rpc
    saveSpace(store,{...f.space,id:'api',...pins,mode:'work'})
    console.log('· 通过私有 Runner 服务、独立监督进程和真实本机 Docker 测试')
  } else saveSpace(store,{id:'api',root,agent,mode:faults?'plan':'work'})
  if (faults) await (await import('./managed-fault-fixture.mjs')).faultSmoke({docker,store,opts,call,base,imageId})
  else if (ui) {
    const {buildNative}=await import('./build-native.mjs')
    const testDir=process.env.SPM_UI_SCREEN_DIR || join(base,'screens')
    mkdirSync(testDir,{recursive:true})
    store.set('nickname','真实托管容器测试')
    daemon=startDaemon(store,{binary:buildNative(),testDir,show:true,pollMs:60})
    assert.equal(await daemon.done,0,'真实容器工作台')
    const e=await call('environmentDetail',{id:call('environments')[0].id})
    const done=call('artifacts')[0]
    assert.ok(e.resources.removed && e.resources.profileRemoved && e.resources.copyRemoved)
    assert.equal(e.cleanup,'cleaned')
    assert.ok(done.accepted)
    assert.equal(readFileSync(join(root,'note.txt'),'utf8'),'original')
    assert.equal((await call('artifactDiff',{id:done.id,report:0})).text.trim(),'2 passed')
    console.log('✓ 原生工作台 · 真实离线托管容器，授权、准备、执行、收集、验收、分步回收')
  } else if (mixed) {
    daemon=startDaemon(store,{headless:true,pollMs:55,runnerRpc:f.rpc})
    await mixed.mixedSmoke({store,call,root,docker})
  } else await runChecks()
} finally {
  await teardown()
}
async function runChecks() {
  const preview=await call('environmentPreview',opts)
  const e=await call('environmentCreate',{...opts,stamp:preview.stamp})
  const id=e.id
  const cid=e.resources.containerId
  assert.equal(e.phase,'stopped')
  if (!remote) assert.deepEqual(await call('environmentOrphans'),[])
  assert.equal(docker('inspect','--format','{{.State.Status}}',cid),'exited')
  console.log('✓ 真实容器创建、启动、强制限额与最小挂载核对、停止')
  daemon=startDaemon(store,{headless:true,pollMs:40,runnerRpc:f?.rpc})
  const cleanup=(scope,confirm)=>call('environmentCleanup',{id,scope,confirm,dryRun:!confirm})
  let done
  if (sessions) done=await sessionSmoke({store,e,call,cleanup,root,docker,remote})
  else {
    const data={space:'api',environment:id,agent,prompt:'offline check'}
    const job=call('dispatch',{...data,stamp:call('context',data).stamp})
    done=await until(()=>{
      const j=store.job(job.id)
      if (!['queued','running','succeeded'].includes(j.status)) throw new Error(j.status+' '+j.error+' '+j.reason)
      const a=call('environments')[0]
      if (['collection_failed','unknown'].includes(a.phase)) throw new Error(a.error || a.phase)
      return call('artifacts')[0]
    },30000)
    assert.equal(store.job(job.id).result,sentinel?'[凭据已隐藏]\nOK':'OK')
    assert.equal(docker('inspect','--format','{{.State.Status}}',cid),'exited')
    assert.equal(readFileSync(join(root,'note.txt'),'utf8'),'original')
    assert.equal(readFileSync(join(e.resources.work,'note.txt'),'utf8'),'result\n')
    assert.equal(done.summary.complete,true)
    if (sentinel) sentinel.verify({docker,cid,home,store})
    else console.log('✓ 无网 BusyBox '+version+' 容器内探测、实际进程执行、隔离写入、自动停止与收集')
  }
  await assert.rejects(cleanup('copy'),/容器|节点环境/)
  if (expire) {
    await assert.rejects(expireEnvironment(store,id),/保留时间/)
    const original=Date.now
    try {
      Date.now=()=>original()+10*86400000
      await assert.rejects(expireEnvironment(store,id),/验收/)
    } finally {Date.now=original}
    await call('artifactAccept',{id:done.id})
    await call('environmentRetain',{id})
    try {
      Date.now=()=>original()+10*86400000
      await assert.rejects(expireEnvironment(store,id),/保留时间/)
      await call('environmentRetain',{id,retain:false})
      const path=join(e.resources.work,'note.txt')
      writeFileSync(path,'manual')
      await assert.rejects(expireEnvironment(store,id),/未归档/)
      assert.equal(docker('inspect','--format','{{.State.Status}}',cid),'exited')
      writeFileSync(path,'result\n')
      await expireEnvironment(store,id)
    } finally {Date.now=original}
    assert.equal(existsSync(e.resources.work),false)
    assert.ok(existsSync(join(home+'-work',id,'profile')))
    await cleanup('profile',(await cleanup('profile')).stamp)
    assert.match((await call('artifactDiff',{id:done.id})).text,/result/)
    console.log('✓ 到期自动回收严格限制本机授权、未验收、保留与新修改均阻止删除，原生 HOME 与成果独立保存')
  } else {
    await cleanup('container',(await cleanup('container')).stamp)
    assert.ok(existsSync(e.resources.work))
    assert.equal((await call('artifactDiff',{transfer:remote,id:done.id,report:0})).text.trim(),'2 passed')
    await assert.rejects(cleanup('copy'),/待验收/)
    await call('artifactAccept',{id:done.id})
    await cleanup('profile',(await cleanup('profile')).stamp)
    await cleanup('copy',(await cleanup('copy')).stamp)
    assert.match((await call('artifactDiff',{transfer:remote,id:done.id})).text,sessions?/second/:/result/)
    console.log('✓ 容器、原生历史与副本分开回收')
  }
  if (remote && !sessions && !sentinel) {
    const preview=await call('environmentPreview',opts)
    let delayed
    const rpc=store.environmentRpc
    store.environmentRpc=async(s,m,o)=>{
      if (m.method!=='create') return rpc(s,m,o)
      delayed=m
      throw new RunnerError('connection')
    }
    try {
      await assert.rejects(call('environmentCreate',{...opts,stamp:preview.stamp}),/连接中断/)
    } finally {store.environmentRpc=rpc}
    const missing=delayed.params.id
    const result=await call('environmentRecover',{id:missing})
    assert.ok(result.resources.neverCreated)
    await assert.rejects(rpc(f.space,delayed),/撤回/)
    assert.equal(docker('ps','-a','--no-trunc','--filter','label=io.super-pokemon.environment='+missing,'--format','{{.ID}}'),'')
    assert.equal(existsSync(join(home+'-work',missing)),false)
    console.log('✓ 未送达的 Docker 创建经原引擎核对后撤销，迟到请求被拒绝')
  }
}
async function teardown() {
  await daemon?.close()
  await listener?.close()
  const ledger=node || store
  // Only the fixture's exact ID, pre-registered nonce, image and two
  // fixture-only bind sources may be used for emergency test teardown.
  for (const {id} of ledger.db.prepare('SELECT id FROM environments').all()) {
    const file=join(home,'artifacts',id,'container.id')
    if (!existsSync(file)) continue
    const cid=readFileSync(file,'utf8').trim()
    const receipt=ledger.one("SELECT id FROM environment_operations WHERE environment=? AND kind='docker_create'",id)
    if (!receipt || !/^[a-f0-9]{64}$/.test(cid)) continue
    let data
    try { data=docker('container','inspect','--format','{{.Id}} {{.Image}} {{index .Config.Labels "io.super-pokemon.owner"}}\n{{json .Mounts}}',cid) }
    catch {continue}
    const [header,raw]=data.split('\n')
    const mounts=JSON.parse(raw)
    assert.equal(header,[cid,imageId,receipt.id].join(' '))
    assert.ok(mounts.length===2 && mounts.every(m=>m.Source.startsWith(join(home+'-work',id)+'/')))
    docker('stop','--timeout','2',cid)
    docker('rm',cid)
  }
  fixture?.remove()
  node?.close()
  store.close()
  rmSync(base,{recursive:true,force:true})
}
