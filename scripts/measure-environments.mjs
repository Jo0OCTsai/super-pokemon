// Read-only measurements on synthetic receipts. No Docker, Git or Agent.
// Comparable samples include SQLite reads, checking seals and JSON encoding.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.mjs'
import { seedDemo } from '../src/demo.mjs'
import { previewDemo } from '../src/environment-demo.mjs'
import { operation, registerEnvironment, saveArtifact, updateEnvironment } from '../src/environment-ledger.mjs'
import { environmentBoard, environmentList, environmentHistory } from '../src/environments.mjs'

const home=realpathSync(mkdtempSync(join(tmpdir(),'spm-environment-scale-')))
const db=new Store(home)
function addHistory(plan) {
  const id=randomUUID(),runId=randomUUID(),artifactId=randomUUID()
  const {row}=registerEnvironment(db,{id,key:randomUUID(),plan})
  operation(db,id,'create',row.intent,'done')
  operation(db,id,'execute',runId,'done')
  operation(db,id,'collect',runId,'done')
  const summary={views:{cumulative:{files:1,added:1,removed:0}}}
  saveArtifact(db,id,{runId,artifactId,accepted:Date.now(),summary})
  operation(db,id,'accept',artifactId,'done')
  operation(db,id,'cleanup',randomUUID(),'done')
  updateEnvironment(db,id,{physical:'demo-'+id,phase:'cleaned',cleanup:'cleaned',
    resources:{work:'/demo/'+id,copyId:'demo-'+id,copyRemoved:true}})
}
function measure(read) {
  const samples=[]
  let value,bytes
  for (let i=0;i<6;i++) {
    const start=performance.now()
    value=read(db)
    bytes=Buffer.byteLength(JSON.stringify(value))
    if (i) samples.push(performance.now()-start)
  }
  return {value,bytes,medianMs:Math.round(samples.sort((a,b)=>a-b)[2]*100)/100}
}
try {
  seedDemo(db)
  const {plan}=previewDemo(db,db.requireSpace('stream'),{agent:'codex',mode:'worktree'},[])
  let count=0
  for (const n of [10,100,500,1000]) {
    db.tx(()=>{
      for (;count<n;count++) addHistory(plan)
    })
    const {value:full,...list}=measure(environmentList)
    const {value:frame,...board}=measure(environmentBoard)
    const {environments,environmentHistory:history}=frame
    assert.equal(history.total,n)
    assert.equal(environments.length,Math.min(n,24))
    const rows=[...environments]
    let cursor=history.before
    while (cursor) {
      const page=environmentHistory(db,cursor)
      assert.ok(page.rows.length && rows.length<n)
      rows.push(...page.rows)
      cursor=page.before
    }
    assert.equal(rows.length,n)
    assert.ok(rows.every(r=>!r.invalid && !r.pending && r.latest && !r.copyPresent))
    assert.deepEqual(rows,full)
    console.log(JSON.stringify({environments:n,list,board}))
  }
} finally {
  db.close()
  rmSync(home,{recursive:true,force:true})
}
