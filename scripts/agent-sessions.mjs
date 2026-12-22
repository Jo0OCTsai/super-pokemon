// Invoked only from the macOS loopback fixture, with an empty HOME and
// synthetic provider credentials. Exercise actual CLI persistence across exits.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { defaults, which } from '../src/common.mjs'
import { sessionSpec, resumeArgs, compatibleVersion, hashOf } from '../src/session-spec.mjs'
import { sessionDriver } from '../src/session-driver.mjs'
import { runProcess } from '../src/process.mjs'

export async function agentSessions({agent,env,policy,root,input,answer,seen,continued,permission,question,deny,planning,control,modified,addition,writing}) {
  const mode=planning?'plan':'work'
  const spec=sessionSpec(defaults(),{mode},agent)
  const bin=which(spec.bin)
  const prefix=['-p',policy,bin]
  const version=execFileSync('/usr/bin/sandbox-exec',[...prefix,'--version'],
    {env,cwd:root,encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']}).match(/\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?/)[0]
  assert.ok(compatibleVersion(spec,version))
  const target={agent,root,mode,protocol:spec.protocol,version}
  const session={sessionId:randomUUID(),nativeId:null}
  const requests=[]
  if (control==='missing') session.nativeId=randomUUID()
  const abort=new AbortController()
  let sent=false
  const outgoing=[]
  for (const message of control?[input]:[input,'回环后续问题']) {
    session.runId=randomUUID()
    session.turnId=randomUUID()
    const events=[]
    let latest,log='',trace=[]
    const hooks={
      save(s) { latest=structuredClone(s) },
      guard() {},
      take(s) {
        if (control && control!=='missing' && !sent && seen.has(agent)) {
          sent=true
          if (control==='interrupt') return queueMicrotask(()=>abort.abort())
          return {...session,id:randomUUID(),nativeId:s.nativeId,nativeTurn:s.nativeTurn,kind:control,text:addition}
        }
        const req=s.requests.find(a=>a.status==='pending')
        if (!req) return
        requests.push(req.detail)
        return {...session,id:randomUUID(),nativeId:s.nativeId,nativeTurn:s.nativeTurn,kind:'decision',
          requestId:req.id,scope:hashOf(req.detail),...(question && req.detail.type==='input'?
            {decision:'answer',answers:[addition]}:{decision:!deny && req.detail.options.includes('allow')?'allow':'deny'})}
      },
    }
    const dialog=sessionDriver(session,target,message,hooks,25000)
    const runtime={bin,cwd:root,dialog,runtime:agent,args:resumeArgs(spec,session)}
    let result
    try {
      result=await runProcess(runtime,{agent,timeoutMs:25000,signal:abort.signal,onEvent:e=>events.push(e),
        spawnChild(_bin,args,opts) {
          const child=spawn('/usr/bin/sandbox-exec',[...prefix,...args],{...opts,env:{...env,...spec.env}})
          if (control) {
            const write=child.stdin.write.bind(child.stdin)
            child.stdin.write=(frame,...args)=>{
              const f=JSON.parse(frame)
              outgoing.push(f.method || f.request?.subtype || f.type)
              return write(frame,...args)
            }
          }
          child.stderr.on('data',b=>{log=(log+b).slice(-600)})
          if (process.env.SUPER_POKEMON_TEST_TRACE) child.stdout.on('data',buf=>{
            for (const line of buf.toString().trim().split('\n')) {
              try {
                const f=JSON.parse(line)
                if (f.method?.endsWith('/requestApproval')) console.log('fixture scope',
                  JSON.stringify({cmd:f.params.command,here:f.params.cwd===root,env:f.params.environmentId,
                    kind:f.params.kind,options:f.params.availableDecisions,extra:!!f.params.additionalPermissions}))
                trace.push([f.type || f.method || f.id,f.subtype,f.response?.response?.current_permission_mode,
                  f.params?.item?.type,f.params?.turn?.status,f.params?.update?.sessionUpdate,
                  f.params?.command,f.params?.cwd,f.params?.environmentId,f.params?.kind,
                  f.request?.tool_name,f.error?.code,f.error?.message?.slice(0,100),f.result?.thread?.status])
              } catch { /* diagnostic only */ }
            }
          })
          return child
        }})
    } catch (error) {
      if (control==='interrupt') {
        assert.ok(seen.has(agent) && sent && abort.signal.aborted && error.evidence==='local_exit')
        const method={pi:'abort',dsh:'session/cancel',codex:'turn/interrupt',claude:'interrupt'}[agent]
        assert.ok(outgoing.includes(method))
        console.log('✓ '+agent+' '+version+' · 运行中发送 '+method+' 并确认进程组退出')
        return
      }
      if (control==='missing') {
        assert.equal(seen.has(agent),false,'丢失的会话不应向回环模型发送消息')
        assert.ok(error.evidence==='local_exit')
        assert.ok(!outgoing.some(method=>['turn/start','user','prompt','session/prompt'].includes(method)))
        console.log('✓ '+agent+' '+version+' · 原生会话缺失，没有请求回环模型 · '+outgoing.join(', '))
        return
      }
      if (agent==='codex' && deny && !session.nativeId && /本轮已中断|拒绝/.test(error.message)) {
        assert.equal(latest.requests[0].decision,'deny')
        assert.ok(['resolved','written'].includes(latest.requests[0].delivery))
        assert.ok(!events.some(e=>e.type==='tool_completed' && e.status==='completed'))
        session.nativeId=latest.nativeId
        continue
      }
      if (process.env.SUPER_POKEMON_TEST_TRACE) console.log(JSON.stringify(trace.slice(-50)),log.replaceAll(root,'<tmp>'))
      throw error
    }
    if (control) {
      assert.ok(sent && modified.has(agent),control+' 未抵达运行中的模型会话')
      assert.equal(latest.receipts[0]?.status,'accepted')
      console.log('✓ '+agent+' '+version+' · '+control+' 回执及追加内容抵达回环请求')
    }
    assert.equal(result,answer)
    assert.ok(seen.has(agent))
    assert.ok(events.some(e=>e.type==='turn_completed'))
    assert.ok(events.some(e=>e.type==='agent_completed'))
    if (writing && !session.nativeId) {
      if (process.env.SUPER_POKEMON_TEST_TRACE) console.log('file events',events.map(e=>[e.type,e.status,e.metadata?.path]),requests)
      assert.equal(events.some(e=>e.type==='file_changed' && e.metadata.path===agent+'-write.md'),!deny,'文件变更事件与操作不符')
    }
    assert.ok(latest.nativeId)
    if (session.nativeId) {
      assert.equal(latest.nativeId,session.nativeId)
      if (!(agent==='codex' && deny)) assert.ok(continued.has(agent),'第二次模型请求未带原会话的上下文')
    }
    session.nativeId=latest.nativeId
    assert.doesNotMatch(JSON.stringify({events,latest}),/fixture-secret|SUPER_POKEMON_OK|super-pokemon-model-/)
  }
  if (control) return
  if (agent==='codex' && writing) {
    assert.equal(requests[0]?.type,'file')
    assert.deepEqual(requests[0].files,['codex-write.md'])
    assert.deepEqual(requests[0].options,['allow','deny'])
    console.log('✓ Codex · 实际补丁请求、路径核对和'+(deny?'拒绝':'本次允许'))
  }
  if (question) {
    assert.equal(requests.length,1,'未收到原生提问')
    assert.equal(requests[0].type,'input')
    assert.deepEqual(requests[0].options,['answer','deny'])
    assert.ok(modified.has(agent),'用户答复未抵达回环服务')
    const method=agent==='codex'?'requestUserInput（临时配置开启实验能力）':'AskUserQuestion'
    console.log('✓ '+agent+' '+version+' · 原生 '+method+' 与中文答复已抵达回环服务')
  }
  if (permission) {
    console.log('  真实请求',requests.map(a=>[a.type,a.options]))
    assert.ok(requests.length,'未收到原生权限请求')
    if (deny && agent==='dsh') assert.deepEqual(requests[0].options,['deny'])
    if (!deny) assert.ok(requests.some(a=>a.options.includes('allow')),'未观察到可批准的权限请求')
  }
  console.log('✓ '+agent+' '+version+' · 真实协议、独立进程两轮、原生历史、活动与回答')
}
