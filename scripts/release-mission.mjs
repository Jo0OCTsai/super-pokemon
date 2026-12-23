import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { until } from '../test/fixture.mjs'
import { implement, review } from '../test/mission-fixture.mjs'

export function configWithFixtures(examples) {
  const config=JSON.parse(readFileSync(join(examples,'mission-config.json'),'utf8'))
  Object.assign(config.agents,{
    codex:{bin:process.execPath,args:['-e',implement]},
    claude:{bin:process.execPath,args:['-e',review],workflowReadOnly:true},
  })
  return config
}
// Nothing in the workflow document designates an executable. Only the
// throw-away installation's local config above selects the two fixtures.
export async function exerciseMission(call,examples) {
  const template=call('workflow','template','feature',join(examples,'mission.json'))
  assert.deepEqual(template.workflow.steps.map(s=>s.kind),['analysis','implementation','test','review'])
  const file=join(examples,'workflow.json')
  assert.equal(call('workflow','validate',file).valid,true)
  const created=call('mission','new',file,'--key','release-login')
  const {id}=created
  const show=()=>call('mission','show',id)
  assert.equal(show().status,'draft')
  call('workflow','save',id,'--generation',String(created.generation))
  const m=show()
  assert.equal(m.status,'awaiting_review')
  call('mission','approve',id,'--confirm',m.confirm,'--execute','develop,checks,review')
  call('mission','start',id)
  const state=(step,status)=>until(()=>{
    const c=show().steps.find(s=>s.step===step)
    if (['failed','blocked'].includes(c.status)) throw Error(step+' '+c.reason)
    return c.status===status && c
  },30000)
  const authorise=async step=>{
    const {current}=await state(step,'waiting_handoff')
    for (const h of current.handoffs) {
      const request=call('handoff','show',h.id)
      assert.deepEqual(request.grants,[])
      call('handoff','approve',request.id,'--grant','read,transfer,input','--confirm',request.confirm)
    }
  }
  const dev=await state('develop','awaiting_artifact')
  const artifact=dev.current.artifact
  call('artifact','accept',artifact)
  await authorise('checks')
  await authorise('review')
  await until(()=>show().status==='awaiting_acceptance',30000)
  const {report,digest}=call('mission','report',id)
  const [a,b,c]=report.attempts
  assert.ok(b.evidence.reliable && b.evidence.passed && b.evidence.exitCode===0)
  assert.equal(a.code.id,artifact)
  assert.equal(b.evidence.tree,a.code.tree)
  assert.equal(c.inputs.find(i=>i.kind==='patch').tree,b.evidence.tree)
  assert.equal(c.review.verdict,'pass')
  assert.equal(new Set([a.environment,b.environment,c.environment]).size,3)
  assert.ok(call('handoffs',id).every(h=>h.status==='received'))
  call('mission','accept',id,'--confirm',digest)
  assert.equal(show().status,'completed')
  for (const {environment,code} of report.attempts) {
    // Test and review copies contain the delivered patch too. A final
    // mission decision deliberately grants no artifact or cleanup authority.
    assert.equal(code.tree,a.code.tree)
    if (!code.accepted) call('artifact','accept',code.id)
    const preview=call('env','cleanup',environment,'--dry-run')
    call('env','cleanup',environment,'--confirm',preview.stamp)
  }
  assert.equal(call('mission','report',id).digest,digest)
}

