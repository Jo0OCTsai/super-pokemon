// Only a local throwaway engine fixture. Lose the *reply* after Docker
// has actually performed the operation, not before invoking the engine.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { which } from '../src/common.mjs'
import { quote } from '../src/transport.mjs'

export async function faultSmoke({docker,store,opts,call,base,imageId}) {
  const client=which('docker'),path=process.env.PATH
  const marker=join(base,'fail')
  const wrapper=join(base,'docker')
  writeFileSync(wrapper,`#!/bin/sh
set -eu
if [ "$1" = --host ] && [ "$3" = "$(cat ${quote(marker)})" ]; then
  ${quote(client)} "$@" >/dev/null
  exit 97
fi
exec ${quote(client)} "$@"
`,{mode:0o700})
  const fail=verb=>writeFileSync(marker,verb)
  const state=id=>docker('container','inspect','--format','{{.Id}} {{.State.Status}}',id)
  fail('')
  process.env.PATH=base+':'+path
  try {
    for (const verb of ['create','start','stop']) {
      const {stamp,plan}=await call('environmentPreview',opts)
      assert.equal(plan.agentMode,'plan')
      const data={...opts,stamp,key:randomUUID()}
      fail(verb)
      await assert.rejects(call('environmentCreate',data),/回执|调用失败/)
      fail('')
      const e=await call('environmentCreate',data)
      assert.ok(e.duplicate)
      assert.equal(e.phase,'failed')
      const {id}=e
      const cid=readFileSync(join(store.home,'artifacts',id,'container.id'),'utf8').trim()
      assert.match(cid,/^[a-f0-9]{64}$/)
      assert.equal(state(cid),cid+' '+({create:'created',start:'running',stop:'exited'})[verb])
      assert.equal(docker('ps','--no-trunc','-a','--filter','label=io.super-pokemon.environment='+id,'--format','{{.ID}}'),cid)
      const resolved=await call('environmentRecover',{id})
      assert.equal(resolved.resources.containerId,cid)
      assert.equal(resolved.resources.running,false)
      assert.equal(resolved.phase,'stopped')
      assert.equal(docker('container','inspect','--format',
        '{{range .Mounts}}{{if eq .Destination "/workspace"}}{{.RW}}{{end}}{{end}}',cid),'false')
      const cleanup=(scope,confirm)=>call('environmentCleanup',{id,scope,dryRun:!confirm,confirm})
      if (verb==='create') {
        // Simulate an out-of-band restart on our exact, proven test ID.
        assert.equal(docker('start',cid),cid)
        const proof=docker('exec',cid,'/bin/sh','-c',[
          'pwd','test -w . && echo write-check || echo read-check',
          'test -w "$HOME" && echo has-home || echo no-home',
          'touch .test 2>/dev/null && echo write-succeeded || echo write-refused',
          'grep " /workspace " /proc/self/mountinfo | cut -d " " -f 6','cat note.txt',
        ].join('; '))
        console.log(proof.replaceAll('\n',' '))
        assert.match(proof,/has-home\nwrite-refused\nro(?:,.*)?\noriginal$/)
        await assert.rejects(call('environmentInspect',{id}),/外部/)
        await assert.rejects(call('environmentRecover',{id}),/外部/)
        await assert.rejects(cleanup('container'),/核实/)
        assert.equal(state(cid),cid+' running')
        assert.equal(docker('stop','--timeout','2',cid),cid)
        await call('environmentRecover',{id})
        console.log('✓ 真实只读工作副本与可写私有 HOME，外部重启不冒认或自动停止')
      }
      const receipt=await cleanup('container')
      fail('rm')
      await assert.rejects(cleanup('container',receipt.stamp),/调用失败/)
      fail('')
      // This unrelated same-name fixture must survive recovery. No labels,
      // mounts, network, or ability to read the previous work directory.
      const owner=randomUUID()
      const other=docker('create','--name','spm-'+id,'--pull=never','--network=none','--user=1000:1000',
        '--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--label','spm.fixture='+owner,imageId)
      assert.match(other,/^[a-f0-9]{64}$/)
      try {
        const result=await call('environmentRecover',{id})
        assert.ok(result.resources.removed)
        assert.equal(result.resources.containerId,cid)
        assert.ok((await cleanup('container',receipt.stamp)).duplicate)
        await cleanup('copy',(await cleanup('copy')).stamp)
        assert.ok(!existsSync(resolved.resources.work))
        const earlier=await cleanup('profile')
        assert.ok(earlier.state && Number.isSafeInteger(earlier.bytes))
        const later=join(resolved.resources.work,'..','profile','late-history')
        writeFileSync(later,'new history')
        await assert.rejects(cleanup('profile',earlier.stamp),/预览指纹/)
        assert.equal(readFileSync(later,'utf8'),'new history')
        const updated=await cleanup('profile')
        assert.notEqual(updated.state,earlier.state)
        await cleanup('profile',updated.stamp)
        assert.ok(!existsSync(later))
        assert.equal(state(other),other+' created')
      } finally {
        assert.equal(docker('container','inspect','--format','{{.Id}} {{.Image}} {{index .Config.Labels "spm.fixture"}}',other),
          [other,imageId,owner].join(' '))
        docker('rm',other)
      }
      console.log('✓ 真实 '+verb+' 与 rm 回执丢失，按原登记恢复，保留同名替代容器')
    }
    // Simulate external removal of an exact, already stopped fixture
    // container, outside the product's own cleanup journal.
    const {stamp}=await call('environmentPreview',opts)
    const e=await call('environmentCreate',{...opts,stamp})
    const {id,resources:{containerId:cid,work}}=e
    const receipt=e.operations.find(item=>item.kind==='docker_create')
    assert.equal(state(cid),cid+' exited')
    assert.equal(docker('container','inspect','--format','{{.Id}} {{.Image}} {{index .Config.Labels "io.super-pokemon.owner"}}',cid),
      [cid,imageId,receipt.id].join(' '))
    assert.equal(docker('rm',cid),cid)
    writeFileSync(join(work,'tests.txt'),'manual rescue')
    await assert.rejects(call('environmentInspect',{id}),/容器/)
    fail('ps')
    await assert.rejects(call('environmentRecover',{id}),/调用失败/)
    assert.ok(!(await call('environmentDetail',{id})).resources.removed)
    fail('')
    const restored=await call('environmentRecover',{id})
    assert.ok(restored.resources.removed && restored.resources.externalRemoval)
    assert.equal(restored.resources.containerId,cid)
    assert.throws(()=>call('context',{space:opts.space,agent:opts.agent,environment:id,prompt:'do not resume'}),/已经回收/)
    const scope=async(scope,confirm)=>call('environmentCleanup',{id,scope,confirm,dryRun:!confirm})
    await assert.rejects(scope('copy'),/未归档/)
    const a=await call('environmentCollect',{id})
    assert.equal((await call('artifactDiff',{id:a.id,report:0})).text,'manual rescue')
    await call('artifactAccept',{id:a.id})
    for (const kind of ['profile','copy']) await scope(kind,(await scope(kind)).stamp)
    assert.equal((await call('artifactDiff',{id:a.id,report:0})).text,'manual rescue')
    console.log('✓ 外部删除原容器后，查询失败仍保留，核实缺失后允许收集、验收和手动回收，不能重新执行')
  } finally {process.env.PATH=path}
}
