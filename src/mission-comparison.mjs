// Comparisons are a projection of recorded attempts. The decision (if
// any) is a separate user action, never a computed winner.
export function compareResults(v,steps) {
  if (!v) return {groups:[],reviews:[]}
  const byId=new Map(steps.map(c=>[c.step,c]))
  const groups=[]
  for (const s of v.workflow.steps.filter(s=>s.compare)) {
    const decision=byId.get(s.id).decision
    const options=s.compare.map(id=>{
      const c=byId.get(id),a=c.current
      const test=v.workflow.steps.find(t=>t.observe && t.kind==='test' && t.inputs[0]?.from===id && s.dependsOn.includes(t.id))
      const proof=byId.get(test.id)?.current?.evidence
      const expected=proof?.artifacts.find(r=>r.id===a?.artifact)
      return {id,agent:v.workflow.steps[c.position].agent,decision:decision?decision===id:null,status:c.status,
        environment:a?.environment,artifact:a?.artifact,tree:a?.code?.tree,files:a?.code?.files,added:a?.code?.added,removed:a?.code?.removed,
        started:a?.started,finished:a?.dispatch?.released ?? null,usage:a?.usage ?? null,answer:a?.answer,
        test:expected?{passed:proof.passed,exit:proof.exitCode,attempt:proof.attempt,tree:proof.tree}:null}
    })
    groups.push({id:s.id,revision:v.targets[s.compare[0]].plan.source.revision,decision,options})
  }
  const reviews=new Map()
  for (const step of steps) {
    const a=step.current
    if (!a?.review) continue
    const artifact=a.inputs.find(h=>h.kind==='patch')?.artifact
    if (!artifact) continue
    if (!reviews.has(artifact)) reviews.set(artifact,{artifact,opinions:[],positions:new Map()})
    const group=reviews.get(artifact)
    group.opinions.push({step:step.step,agent:a.agent,verdict:a.review.verdict,summary:a.review.summary})
    for (const f of a.review.findings) {
      const key=JSON.stringify([f.file,f.location])
      if (!group.positions.has(key)) group.positions.set(key,{file:f.file,location:f.location,items:[]})
      group.positions.get(key).items.push({step:step.step,agent:a.agent,severity:f.severity,evidence:f.evidence,suggestion:f.suggestion})
    }
  }
  return {groups,reviews:[...reviews.values()].map(g=>({artifact:g.artifact,opinions:g.opinions,
    disagreement:new Set(g.opinions.map(r=>r.verdict)).size>1,
    positions:[...g.positions.values()].map(p=>({...p,overlap:new Set(p.items.map(i=>i.step)).size>1,
      disagreement:new Set(p.items.map(i=>i.severity)).size>1}))}))}
}
