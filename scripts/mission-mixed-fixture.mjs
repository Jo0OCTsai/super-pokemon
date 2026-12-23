// Called only under the managed Docker smoke test's isolated teardown.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync,writeFileSync } from 'node:fs'
import { git } from '../test/environment-fixture.mjs'
import { controller,step,patch } from '../test/mission-fixture.mjs'
import { saveConfig } from '../src/settings.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { sha } from '../src/environment-fs.mjs'
import { incoming } from '../src/handoffs.mjs'

export async function runMixedMission({store,call,root,node,base,template,agents}) {
  const local=join(base,'developer')
  git(base,'clone','--no-hardlinks',root,local)
  writeFileSync(join(local,'note.txt'),'local dirty')
  saveSpace(store,{id:'developer',root:local,mode:'work'})
  const implementation="const fs=require('fs');fs.writeFileSync('note.txt','archived');"+
    "fs.writeFileSync('chunk.bin',require('node:crypto').randomBytes(310000));console.log('ready')"
  const review="if(require('fs').readFileSync('note.txt','utf8')!=='archived') process.exit(1);"+
    "console.log(JSON.stringify({summary:'核对了归档标记',verdict:'pass',findings:[],unresolvedQuestions:[]}))"
  const rule={agent:'audit',workspace:'api',copy:'docker',node:'lab',template:template.id}
  saveConfig(store,{agents:{...agents,codex:{bin:process.execPath,args:['-e',implementation]},
    claude:{bin:process.execPath,args:['-e',review],workflowReadOnly:true}},verifications:[rule]})
  const spec={goal:'验证归档修改',acceptance:['检查文件和摘要'],limits:{timeout:100,seconds:180},
    scope:{spaces:['api','developer'],agents:['codex','audit','claude'],nodes:['local','lab'],
      copies:['worktree','docker'],templates:[template.id]}}
  const {id}=call('missionCreate',{spec})
  const steps=[{...step('dev','implementation','codex'),workspace:'developer'},
    {...step('test','test','audit',['dev'],[patch]),copy:'docker',template:template.id,reports:['tests.txt']},
    {...step('review','review','claude',['dev','test'],[patch]),workspace:'developer'}]
  await call('missionSave',{id,generation:0,workflow:{title:'跨节点测试',summary:'本机开发、远端验证、本机审查',steps}})
  const c=controller(store,id)
  c.approve()
  c.act('start')
  await c.acceptArtifact('dev')
  await c.waitFor('test','waiting_handoff',60000)
  const target=c.attempt('test').environment
  const before=environmentRow(node,target)
  assert.equal(before.resources.running,false)
  assert.equal(readFileSync(join(before.resources.work,'note.txt'),'utf8'),'original')
  await c.allow('test')
  await c.waitFor('test','succeeded',90000)
  await c.allow('review')
  // A single Git verification subprocess has its own 30 s timeout.
  // Observe the actual review terminal state before testing convergence.
  await c.waitFor('review','succeeded',60000)
  await c.waitFor(null,'awaiting_acceptance')
  const {report,digest}=call('missionReport',{id})
  const [a,b,r]=report.attempts
  const dest=environmentRow(node,target)
  const source=environmentRow(store,a.environment)
  assert.equal(dest.resources.receipt.tree,a.code.tree)
  assert.equal(b.evidence.tree,a.code.tree)
  assert.equal(b.evidence.basis,'runner_exit')
  assert.equal(b.evidence.output,'2 assertions passed')
  assert.equal(b.evidence.container,dest.resources.containerId)
  assert.equal(b.evidence.reports[0].sha256,sha('2 assertions passed\n'))
  assert.equal(r.review.verdict,'pass')
  assert.equal(r.code.tree,a.code.tree)
  const [h]=incoming(store,b.id)
  assert.equal(h.receipt.batch,dest.resources.receipt.batch)
  assert.equal(h.receipt.sha256,a.code.sha256)
  assert.equal(sha(readFileSync(join(source.resources.work,'chunk.bin'))),sha(readFileSync(join(dest.resources.work,'chunk.bin'))))
  assert.equal(readFileSync(join(root,'note.txt'),'utf8'),'remote dirty')
  assert.equal(readFileSync(join(local,'note.txt'),'utf8'),'local dirty')
  assert.equal(node.one('SELECT count(*) n FROM runs').n,1)
  c.act('accept',{report:digest})
  await call('artifactAccept',{id:b.artifact})
  for (const scope of ['container','profile','copy']) {
    const options={id:target,scope}
    const {stamp}=await call('environmentCleanup',{...options,dryRun:true})
    await call('environmentCleanup',{...options,confirm:stamp})
  }
  console.log('✓ 单次 Agent 夹具 → 私有 OpenSSH Runner → 离线托管 Docker → 独立审查 → 验收和分步回收')
  const deliveries=store.many("SELECT a.step,q.status,q.retries,q.finished-q.created AS elapsedMs FROM effect_queue q "+
    "JOIN step_attempts a ON a.id=q.attempt WHERE q.mission=? AND q.kind='deliver' ORDER BY q.created",id)
  assert.deepEqual(deliveries.map(d=>d.status),['done','done','done'])
  console.log(JSON.stringify({bytes:h.scope.bytes,sha256:h.scope.sha256,tree:a.code.tree,receipt:h.receipt.batch,deliveries,
    exitCode:b.evidence.exitCode,checks:b.evidence.output,unchanged:true}))
}
