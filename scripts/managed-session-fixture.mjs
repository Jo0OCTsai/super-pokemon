// Optional, offline fixture. Derive one untagged test-only image from the
// exact local Alpine ID. No builds, model calls, network or host mounts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { until } from '../test/fixture.mjs'
import { newSession, answerRequest, changeSession, sessionDetail, sendMessage } from '../src/sessions.mjs'

export function fixtureImage(docker,base,alpine) {
  const key='io.super-pokemon.test'
  const owner=randomUUID()
  const file=join(base,'codex')
  writeFileSync(file,readFileSync(new URL('../test/fixtures/codex-session.sh',import.meta.url)),{mode:0o755})
  const id=docker('create','--pull=never','--network=none','--cap-drop=ALL','--security-opt=no-new-privileges',
    '--user=1000:1000','--label',key+'='+owner,'--entrypoint=/bin/sh',alpine)
  assert.match(id,/^[a-f0-9]{64}$/)
  const verify=()=>assert.equal(docker('container','inspect','--format',
    '{{.Id}} {{.Image}} {{index .Config.Labels "'+key+'"}} {{.State.Status}}',id),[id,alpine,owner,'created'].join(' '))
  try {
    verify()
    docker('cp',file,id+':/usr/local/bin/codex')
    const image=docker('commit',id)
    assert.match(image,/^sha256:[a-f0-9]{64}$/)
    return {image,remove(){
      const raw=docker('image','inspect','--format','{{.Id}} {{index .Config.Labels "'+key+'"}} {{len .RepoTags}}',image)
      assert.equal(raw,[image,owner,'0'].join(' '))
      docker('image','rm','--no-prune',image)
    }}
  } finally {verify();docker('rm',id)}
}

export async function sessionSmoke({store,e,call,cleanup,root,docker,remote}) {
  const {id}=newSession(store,{space:'api',agent:'codex',environment:e.id,text:'first'})
  const detail=()=>sessionDetail(store,{id})
  const phases=()=>{
    const s=detail()
    if (['failed','unverified','unknown','blocked'].includes(s.status)) throw new Error(JSON.stringify(s))
    const v=call('environments')[0]
    if (['collection_failed','unknown'].includes(v.phase)) throw new Error(v.error || v.phase)
    return s
  }
  let native,first
  const work=join(e.resources.work,'result.txt')
  for (const n of [1,2]) {
    if (n===2) sendMessage(store,{id,text:'again'})
    const s=await until(()=>phases().status==='waiting_approval' && detail(),25000)
    const req=call('approval',{id:s.requestId})
    assert.equal(req.environment,e.id)
    assert.equal(req.target.root,'/workspace')
    assert.equal(req.target.containerId,e.resources.containerId)
    assert.equal(readFileSync(join(e.resources.work,'note.txt'),'utf8'),'original')
    assert.deepEqual(req.options,['deny'])
    assert.throws(()=>answerRequest(store,{id:req.id,decision:'allow'}),/超过/)
    answerRequest(store,{id:req.id,decision:'deny'})
    const ask=await until(()=>{
      const next=phases()
      if (next.status==='waiting_approval' && next.requestId!==req.id) return call('approval',{id:next.requestId})
    },13000)
    assert.equal(ask.operation,'pwd')
    assert.deepEqual(ask.options,['allow','deny'])
    await assert.rejects(cleanup('container'),/执行|会话|待核实/)
    answerRequest(store,{id:ask.id,decision:'allow'})
    const a=await until(()=>{
      phases()
      const rows=call('artifacts')
      return rows.length===n && rows[0]
    },25000)
    assert.equal(a.session,id)
    assert.equal(a.summary.complete,true)
    assert.equal(readFileSync(join(root,'note.txt'),'utf8'),'original')
    assert.equal(readFileSync(work,'utf8').trim(),n===1?'first':'second')
    assert.equal(docker('inspect','--format','{{.State.Status}}',e.resources.containerId),'exited')
    if (n===1) {
      native=detail().nativeId
      assert.ok(native)
      first=a
      await assert.rejects(cleanup('container'),/归档/)
    } else {
      assert.equal(detail().nativeId,native)
      assert.equal(a.summary.previous,first.id)
      const diff=view=>call('artifactDiff',{id:a.id,view,transfer:remote})
      assert.match((await diff('turn')).text,/-first\n\+second/)
      assert.match((await diff('cumulative')).text,/\+second/)
      assert.equal(readFileSync(join(e.resources.work,'note.txt'),'utf8'),'original')
      changeSession(store,{id,action:'archive'})
      await call('artifactAccept',{id:first.id})
      console.log('✓ 真实容器内固定 Codex App Server 帧、拒绝文件扩权与一次性检查审批、同一 HOME 和容器重启续聊、逐轮成果')
      return a
    }
  }
}
