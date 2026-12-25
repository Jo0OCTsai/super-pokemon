// Opt-in transport check. The peer runs over stdio only. Docker executes
// against one throwaway, unprivileged, offline container with no host mounts.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { samples } from './discovery-samples.mjs'
import { privateSSH } from '../test/ssh/fixture.mjs'
import { until } from '../test/fixture.mjs'
import { which } from '../src/common.mjs'
import { perform } from '../src/app.mjs'
import { stopDiscovery } from '../src/discovery.mjs'
import { Store } from '../src/store.mjs'
import { quote, unixEndpoint } from '../src/transport.mjs'

const cli=which('docker'),sshClient=which('ssh')
assert.ok(cli && sshClient,'需要本机 Docker CLI 和 OpenSSH')
const endpoint=unixEndpoint(!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST ||
  execFileSync(cli,['context','inspect','--format','{{.Endpoints.docker.Host}}'],{encoding:'utf8'}).trim())
const f=samples()
const {base,projects}=f
const name='spm-discovery-'+randomUUID()
const docker=(...args)=>execFileSync(cli,['--host',endpoint,...args],{encoding:'utf8',timeout:18000}).trim()
let store,containerId
try {
  const {target:ssh,forgetHost}=privateSSH(base,endpoint)
  symlinkSync(process.execPath,join(base,'node'))
  writeFileSync(join(base,'ssh'),['#!/bin/sh','set -eu','for arg do previous=${last-}; last=$arg; done',
    'test "$previous" = '+quote(ssh),'printf %s "$last" > '+quote(join(base,'expected')),
    'exec '+quote(sshClient)+' -F '+quote(join(base,'config'))+' "$@"',''].join('\n'),{mode:0o700})
  f.zcode()
  f.claude()
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env,f.env,{DOCKER_HOST:endpoint,PATH:base+':/usr/bin:/bin'})
  assert.equal(which('ssh'),join(base,'ssh'))
  const image=process.argv[2] || 'alpine:latest'
  containerId=docker('run','--pull=never','--rm','--detach','--network','none','--read-only','--cap-drop','ALL',
    '--security-opt','no-new-privileges','--tmpfs','/workspace:rw,noexec,nosuid,size=1m,mode=1777',
    '--tmpfs','/home/spm-test:rw,noexec,nosuid,nodev,size=1m,mode=1777',
    '--user','65534:65534','--env','HOME=/home/spm-test','--name',name,image,'sleep','120')
  assert.match(containerId,/^[0-9a-f]{64}$/)
  const root="/workspace/样例 ' project"
  docker('exec',containerId,'sh','-c','mkdir -p "$1" && touch "$1/go.mod" && ln -s "$1" /workspace/ignored','test',root)
  const withNode=docker('exec',containerId,'sh','-c','command -v node || :')
  if (withNode) {
    const sessionId=randomUUID()
    const data={type:'user',isSidechain:false,message:{content:'CLAUDE-MUST-STAY-PRIVATE'},cwd:root,sessionId}
    docker('exec',containerId,'sh','-c',
      'dir="$HOME/.claude/projects/-workspace"; mkdir -p "$dir" && printf "%s\\n" "$2" > "$dir/$1.jsonl"',
      'test',sessionId,JSON.stringify(data))
  }
  store=new Store()
  const {session}=perform(store,'discoveryOpen')
  const api=(action,data)=>perform(store,'discovery'+action,{session,...data})
  async function run(type,data) {
    const {operation}=api('Start',{type,confirm:true,...data})
    return until(()=>{const s=api('Status',{operation});return !s.active && s},35000)
  }
  const host={kind:'ssh',ssh}
  const scan=await run('remoteScan',{target:host,path:'~/工作'})
  assert.equal(scan.issue,undefined)
  assert.deepEqual(scan.rows.map(r=>r.root),[projects[0]])
  const history=await run('remoteHistory',{target:host,sources:['zcode','claude']})
  assert.deepEqual(history.results.map(r=>r.issue),[undefined,undefined])
  assert.deepEqual(history.rows.map(r=>r.root).sort(),[...projects].sort())
  assert.ok(history.rows.every(r=>r.count===2))
  assert.equal(history.rows.filter(r=>r.sources.length===3).length,1)
  assert.doesNotMatch(JSON.stringify(history),/MUST-STAY-PRIVATE/)
  console.log('✓ 私有 OpenSSH 主机的目录查找、ZCode 索引与 Claude Code 记录')
  for (const node of ['',ssh]) {
    const kind=node?'ssh-docker':'docker'
    const list=await run('containers',{ssh:node})
    assert.equal(list.issue,undefined)
    const found=list.containers.find(row=>row.containerId===containerId)
    assert.equal(found?.container,name)
    const target={kind,ssh:node,...found}
    const result=await run('remoteScan',{target,path:'/workspace'})
    assert.equal(result.issue,undefined)
    assert.deepEqual(result.rows.filter(r=>r.target.kind===kind).map(r=>r.root),[root])
    const sessions=await run('remoteHistory',{target,sources:['claude']})
    if (withNode) {
      assert.equal(sessions.results[0]?.issue,undefined)
      const matches=sessions.rows.filter(r=>r.target.kind===kind)
      assert.deepEqual(matches.map(r=>[r.root,r.count,r.sources.length]),[[root,1,2]])
      assert.doesNotMatch(JSON.stringify(sessions),/MUST-STAY-PRIVATE/)
      console.log('✓ '+kind+' 在容器内找回 Claude Code 工作目录')
    } else {
      assert.equal(sessions.results[0]?.issue,'runtime')
      assert.deepEqual(sessions.rows.map(r=>r.id),result.rows.map(r=>r.id))
    }
    const id=result.rows.find(r=>r.target.kind===kind).id
    const items=await api('Preview',{ids:[id]})
    assert.ok(items[0].token)
    const [saved]=await api('Commit',{items,confirm:true})
    const space=store.requireSpace(saved.project.id)
    assert.equal(space.kind,kind)
    assert.equal(space.root,root)
    assert.equal(space.containerId,containerId)
    console.log('✓ '+kind+' 列出容器、BusyBox 扫描、预览、绑定完整容器 ID')
  }
  forgetHost()
  assert.equal((await run('remoteScan',{target:host,path:'~/工作'})).issue,'connection')
  assert.equal(store.spaces().length,2)
  assert.equal(store.one('SELECT COUNT(*) n FROM jobs').n,0)
  console.log('✓ 陌生主机密钥拒绝连接，未创建任务')
} finally {
  try {
    if (store) {await stopDiscovery(store);store.close()}
    if (/^[0-9a-f]{64}$/.test(containerId)) docker('rm','-f',containerId)
  } finally {f.close()}
}
