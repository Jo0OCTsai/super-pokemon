import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { fixture, until } from './fixture.mjs'
import { profiles } from '../scripts/discovery-samples.mjs'
import { otherDomain, unseen } from '../scripts/recommend-cases.mjs'
import { perform } from '../src/app.mjs'
import { root } from '../src/common.mjs'

const previous=join(root,'dist/1.0.0-m2b/super-pokemon.app/Contents/Resources/src/router.mjs')
const baseline=existsSync(previous)?(await import(pathToFileURL(previous))).assessRules:null

for (const [i,examples] of unseen.entries()) test('M3 新问题 · '+['商店','出行'][i],async t=>{
  const f=fixture(t),group=[profiles,otherDomain][i]
  const paths=group.map(([dir,files])=>{
    const path=join(f.root,dir)
    mkdirSync(path,{recursive:true})
    for (const [name,text] of Object.entries(files)) writeFileSync(join(path,name),text)
    return path
  })
  const run=(action,data)=>perform(f.store,'discovery'+action,data)
  const {session}=run('Open')
  const {operation}=run('Start',{type:'choose',paths,session})
  const rows=await until(()=>run('Status',{session,operation}).rows)
  const items=run('Preview',{session,ids:rows.map(r=>r.id)})
  const projects=run('Commit',{session,items,confirm:true}).map(r=>r.project)
  assert.deepEqual(projects.map(s=>s.root),paths)
  const spaces=projects.map(s=>s.id)
  const counts={}
  for (const [expected,prompt] of examples) {
    assert.ok(!JSON.stringify(group).includes(prompt))
    const result=perform(f.store,'projectRecommend',{spaces,prompt})
    assert.ok(result.reason && result.matches.every(m=>spaces.includes(m.space)))
    const old=baseline?.(f.store,prompt,null,new Set(spaces)).route
    const score=(route,label)=>{
      if (!route) return '未安装基线'
      const rank=spaces.indexOf(route.space)
      const key=rank===expected?'hit':route.space===null?'clarify':'corrected'
      counts[label]??={hit:0,corrected:0,clarify:0}
      counts[label][key]++
      return key+' '+(projects[rank]?.label??'—')
    }
    t.diagnostic([prompt,projects[expected].label,score(old,'M2B'),score(result,'M3'),result.reason].join(' | '))
  }
  t.diagnostic(JSON.stringify(counts))
  if (baseline) assert.deepEqual(counts.M2B,i===0?{hit:5,corrected:3,clarify:2}:{hit:4,corrected:0,clarify:6})
  assert.equal(counts.M3.corrected,0)
  assert.ok(counts.M3.hit>=(i===0?8:7) && counts.M3.clarify>0)
  assert.equal(f.store.one('SELECT count(*) AS n FROM jobs').n,0)
  await run('Close',{session})
})
