// Opt-in integration test. Uses an existing image, no downloads, mounts or network.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, readFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { defaults, which } from '../src/common.mjs'
import { unixEndpoint } from '../src/transport.mjs'
import { launchSpec, runProcess, Workers } from '../src/execution.mjs'
import { Store } from '../src/store.mjs'
import { saveConfig } from '../src/settings.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { approve, cancel, claim, dispatchRecord, settle, submit, verify } from '../src/jobs.mjs'
import { until } from '../test/fixture.mjs'
import { privateSSH } from '../test/ssh/fixture.mjs'
import { setupNode, startListener } from '../test/runner-fixture.mjs'
import { answerRequest, sendMessage, sessionDetail } from '../src/sessions.mjs'
import { runnerSessionSmoke } from './session-runner-smoke.mjs'
import { runnerRpc } from '../src/runner-client.mjs'

const name = 'super-pokemon-test-' + randomUUID()
const endpoint = unixEndpoint((!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST) ||
  execFileSync('docker', ['context','inspect','--format','{{.Endpoints.docker.Host}}'],
    { encoding:'utf8', timeout:12000 }).replace(/\n$/, ''))
delete process.env.DOCKER_CONTEXT
process.env.DOCKER_HOST = endpoint
const docker = (...args) => execFileSync('docker', ['--host',endpoint,...args], { encoding:'utf8', timeout:12000 }).trim()
const image = docker('image','inspect','--format','{{.Id}}','alpine:latest')
assert.match(image, /^sha256:[a-f0-9]{64}$/)
const container = docker('run', '--pull=never', '--init', '--detach', '--rm', '--read-only', '--network=none', '--cap-drop=ALL',
  '--security-opt=no-new-privileges', '--user=65534:65534','--tmpfs','/spm:rw,exec,uid=65534,gid=65534,mode=0700,size=1048576',
  '--env','PATH=/spm:/usr/local/bin:/usr/bin:/bin','--name',name,image,'sleep','120')
// Alpine has no model CLI. Exercise the real wrapper and stdout decoder
// with fixed protocol frames and the same identity/permission handshake.
async function structured(target,input,spawnChild) {
  const config = defaults()
  const sample=readFileSync(new URL('../test/fixtures/codex.jsonl',import.meta.url),'utf8')
  config.agents.fixture = { bin:'/bin/sh',args:['-c','grep -q 结束 || exit 9\ncat <<\'EOF\'\n'+sample+'EOF\n'] }
  const spec=launchSpec(config,target,'fixture',input)
  const rows=[], sent=[]
  const answer=await runProcess({...spec,protocol:'codex'},{
    agent:'fixture',signal:new AbortController().signal,timeoutMs:12000,spawnChild,
    beforeSend:id=>sent.push(id),onEvent:e=>rows.push(e),
  })
  assert.deepEqual(sent,[container])
  assert.equal(answer,'已检查 🍃 中文 "引号" & <标记>\n第二行')
  assert.equal(rows.filter(e=>e.type==='tool_completed').length,2)
  assert.equal(rows.at(-1).type,'agent_completed')
  assert.doesNotMatch(JSON.stringify(rows),/private-/)
  console.log('✓ '+(target.ssh?'私有 SSH + ':'')+'真实 Docker 内的固定 JSONL、并行工具和最终回答。')
}
let stopped = false
async function runnerContainer() {
  const f=setupNode()
  let listener
  try {
    const peer=process.argv.includes('--ssh') ? privateSSH(f.base,endpoint) : null
    if (!peer) symlinkSync(which('docker'),join(f.base,'docker'))
    const version=docker('exec',container,'busybox','--help').match(/v(\d+\.\d+\.\d+)/)[1]
    const target={root:'/tmp',container:name,containerId:container}
    Object.assign(f.rule,target,{uid:65534,version})
    Object.assign(f.space,target,{agentVersion:version})
    // Keep the image and root filesystem untouched. The only interactive
    // peer is a fixed stdio fixture, discarded with the networkless container.
    execFileSync('docker',['--host',endpoint,'exec','-i',container,'sh','-c',
      'mkdir /spm/repo && cat >/spm/codex && chmod 700 /spm/codex'],
      {input:readFileSync(new URL('../test/fixtures/codex-session.sh',import.meta.url)),timeout:12000})
    const dialog={...target,uid:65534,version:'0.179.0',agent:'codex',root:'/spm/repo',output:'auto',mode:'work',sessions:true}
    f.policy.targets.push(dialog)
    const wrongId=(container[0]==='a'?'b':'a').repeat(64)
    // These requests all have matching grants. Reject the actual identity,
    // UID and directory permissions rather than relying on policy alone.
    f.policy.targets.push({...f.rule,containerId:wrongId},{...f.rule,output:'text',uid:65533},
      {...f.rule,mode:'work',root:'/etc'},{...f.rule,root:'/dev/shm'})
    f.agents.mock={bin:'busybox',versionFlag:'--help',args:['sh','-c',`
      data=$(cat)
      case "$data" in
        stop) exec sleep 25 ;;
        orphan) sleep 9 </dev/null >/dev/null 2>&1 & echo early ;;
        multiline)
          mkfifo wait || exit 1
          { echo "fixture worker" >/proc/self/comm; read done <wait; } </dev/null >/dev/null 2>&1 &
          echo $! >child
          echo early ;;
        *) pwd; echo "$data" ;;
      esac`]}
    f.write()
    listener=await startListener(f,{DOCKER_HOST:endpoint})
    const place={...f.space,ssh:peer?.target ?? f.space.ssh}
    const rpc=async (message,permit)=> (await runnerRpc(place,message,{spawnChild:peer?.spawnChild ?? f.spawnChild,permit})).frame
    const start=async (input,root=target.root)=>{
      const {runId,fingerprint,ticket}=await rpc(f.start(input,randomUUID(),{...f.start().target,root}),()=>input)
      return {op:'query',runId,fingerprint,ticket,after:0}
    }
    const wait=key=>until(async()=>{
      const page=await rpc(key)
      return ['unknown','stopped'].includes(page.phase) && page
    },12000)
    const probe=await rpc({op:'probe',target:f.start().target})
    assert.equal(probe.report.uid,65534)
    assert.equal(probe.report.containerId,container)
    const denied=patch=>rpc({op:'probe',target:{...f.start().target,...patch}})
    await assert.rejects(denied({containerId:wrongId}),{code:'container'})
    await assert.rejects(denied({output:'text'}),{code:'directory'})
    await assert.rejects(denied({mode:'work',root:'/etc'}),{code:'container'})
    const done=await wait(await start('测试\n第二行'))
    assert.equal(done.answer,'/tmp\n测试\n第二行')
    assert.equal(done.proof.kind,'container_group')
    const cancelKey=await start('stop')
    const sleeping=seconds=>docker('top',container,'-eo','pid,args').split('\n').some(r=>r.trim().replace(/^\d+\s+/,'')==='sleep '+seconds)
    await until(()=>sleeping(25),8000)
    assert.ok((await rpc({...cancelKey,op:'cancel'})).cancelAck)
    const cancelled=await wait(cancelKey)
    assert.equal(cancelled.proof.outcome,'cancelled')
    assert.ok(cancelled.proof.groupStopped)
    assert.ok(!sleeping(25))
    // Keep the container, user and visible path. Only the actual directory
    // has changed. Neither the listener nor the supervisor may forward a grant.
    const checkAfter=async({store,id,wait})=>{
      assert.equal(docker('exec',container,'cat','/spm/repo/resumed'),'')
      docker('exec',container,'touch','/spm/repo/ask_again')
      sendMessage(store,{id,text:'请求再次确认当前目录'})
      const before=await wait('waiting_approval')
      assert.equal(before.turns.length,3)
      assert.equal(before.turns.at(-1).requests[0].valid,true)
      docker('exec',container,'sh','-c','mv /spm/repo /spm/previous && mkdir /spm/repo')
      const decide=()=>answerRequest(store,{id:before.requestId,decision:'allow'})
      if (sessionDetail(store,{id}).status==='waiting_approval') decide()
      else assert.throws(decide)
      const after=await until(()=>{
        const row=sessionDetail(store,{id})
        return row.status==='failed' && row
      },14000)
      const turn=after.turns.at(-1)
      assert.equal(turn.runId,before.runId)
      assert.ok(['withdrawn','rejected'].includes(turn.requests[0].deliveryStatus))
      assert.equal(turn.requests[0].valid,false)
      assert.throws(decide)
      assert.equal(docker('exec',container,'sh','-c',
        'test ! -e /spm/duplicate && test -e /spm/previous/allowed && test ! -e /spm/repo/started && echo safe'),'safe')
    }
    await runnerSessionSmoke(f,{...place,agent:'codex',agentVersion:dialog.version,root:dialog.root,mode:'work'},
      peer?.spawnChild ?? f.spawnChild,{checkAfter})
    console.log('✓ '+(peer?'私有 OpenSSH + ':'')+'Runner v2 容器内双向审批、原生续聊、审批期间替换实际目录后禁止写入。')
    const unknown=await wait(await start('orphan'))
    assert.equal(unknown.phase,'unknown')
    assert.equal(unknown.proof,null)
    assert.equal(unknown.answer,null)
    assert.ok(sleeping(9))
    // The newline written by echo belongs to the Linux process name.
    // Its group ID therefore appears on the next line of /proc/PID/stat.
    const multiline=await wait(await start('multiline','/dev/shm'))
    const stat=docker('exec',container,'sh','-c','cat /proc/$(cat /dev/shm/child)/stat')
    assert.match(stat,/^\d+ \(fixture worker\n\) /)
    assert.equal(multiline.phase,'unknown')
    assert.equal(multiline.proof,null)
    assert.equal(multiline.answer,null)
    console.log('✓ '+(peer?'私有 OpenSSH + ':'')+'Runner 固定已有容器与用户，正常退出、组内取消及遗留子进程保护。')
  } finally {await listener?.close(); f.close()}
}
async function cancellation(target) {
  const home = mkdtempSync(join(tmpdir(),'super-pokemon-docker-'))
  const store = new Store(join(home,'private'))
  const workers = new Workers(store)
  try {
    saveConfig(store,{parallel:1,agents:{probe:{bin:'/bin/sh',args:['-c','cat >/dev/null; exec sleep 20']}}})
    saveSpace(store,{...target,id:'box',agent:'probe',resource:'sample'})
    for (const id of ['mirror','other']) {
      const root = join(home,id)
      mkdirSync(root)
      saveSpace(store,{id,root,agent:'probe',resource:id==='mirror'?'sample':''})
    }
    const queue = space=>approve(store,submit(store,{space,prompt:'隔离取消测试'}).id)
    const a=queue('box'), b=queue('mirror'), c=queue('other')
    workers.tick()
    const task=workers.active.get(a.id).task
    const live = ()=>docker('top',container,'-eo','pid,args').split('\n').some(row=>/^\s*\d+\s+sleep 20\s*$/.test(row))
    await until(()=>dispatchRecord(store,a.id).dispatched && live(),8000)
    cancel(store,a.id)
    workers.tick(true)
    await task
    assert.equal(store.job(a.id).status,'unverified')
    assert.equal(dispatchRecord(store,a.id).outcome,'unknown')
    assert.equal(claim(store).id,c.id)
    settle(store,c.id,'succeeded','独立任务可领取')
    assert.equal(claim(store),undefined)
    const observed=live()
    // Stop only this script's isolated container before acknowledging it.
    docker('stop','--time=1',container)
    stopped=true
    assert.equal(docker('ps','-q','--filter','id='+container),'')
    verify(store,a.id,{stopped:true,reason:'测试容器已停止，已核对完整 ID'})
    assert.equal(claim(store).id,b.id)
    console.log('✓ 取消真实 Docker 客户端后'+(observed?'仍观察到容器内进程':'未观察到容器内进程')+
      '。关联任务保持等待，独立任务可领取，确认容器停止并核实后才解除。')
  } finally {
    await workers.close()
    store.close()
    rmSync(home,{recursive:true,force:true})
  }
}
try {
  const config = defaults()
  config.agents = { test: { bin: '/bin/sh', args: ['-c', 'pwd; echo "$SUPER_POKEMON_WORKER"; cat'] } }
  const target = { kind:'docker', target:name, containerId:container, root:'/tmp', mode:'plan' }
  const input = '测试一条消息\n$(echo 123) * -- " \'' + '\n' + '结束。'
  const spec = launchSpec(config, target, 'test', input)
  const sent = []
  const options = { signal:new AbortController().signal, agent:'test', timeoutMs:8000, beforeSend:id=>sent.push(id) }
  const result = await runProcess(spec, options)
  assert.equal(result, '/tmp\n1\n' + input)
  await assert.rejects(runProcess(launchSpec(config, { ...target, root:'/missing' }, 'test', input),options), /目录/)
  await assert.rejects(runProcess(launchSpec(config, { ...target, containerId:'0'.repeat(64) }, 'test', input),options), /身份/)
  assert.deepEqual(sent, [container])
  console.log('✓ Docker 本机已有镜像验证了容器身份、工作目录、环境标记和多行 stdin，身份或路径异常时未发送。')
  await structured(target,input)
  if(process.argv.includes('--ssh')) {
    const dir=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-ssh-docker-')))
    try {
      const peer=privateSSH(dir,endpoint)
      const remote={ssh:peer.target,container:name,containerId:container,root:'/tmp',mode:'plan'}
      const run=changes=>runProcess(launchSpec(config,{...remote,...changes},'test',input),
        {...options,timeoutMs:12000,spawnChild:peer.spawnChild})
      assert.equal(await run(),result)
      await structured(remote,input,peer.spawnChild)
      await assert.rejects(run({containerId:'0'.repeat(64)}),/身份/)
      await assert.rejects(run({root:'/missing'}),/目录/)
      assert.deepEqual(sent,[container,container])
      console.log('✓ 私有 OpenSSH 管道调用真实 Docker，验证完整容器 ID、工作目录和标准输入。')
    } finally { rmSync(dir,{recursive:true,force:true}) }
  }
  await runnerContainer()
  await cancellation(target)
} finally {
  if (!stopped) docker('stop', '--time=1', container)
}
