import assert from 'node:assert/strict'
import { execFileSync,spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { cli, root } from '../src/common.mjs'
import { readPolicy } from '../src/runner-store.mjs'
import { configWithFixtures, exerciseMission } from '../scripts/release-mission.mjs'
import { project } from './environment-fixture.mjs'

test('随附配置、Runner 策略和 3 步 CLI 示例从目标到三个独立副本回收',async t=>{
  const f=project(t)
  const examples=join(root,'examples')
  const node=join(f.root,'node')
  mkdirSync(node)
  writeFileSync(join(node,'policy.json'),readFileSync(join(examples,'runner-handoff.json')),{mode:0o600})
  const policy=readPolicy(node)
  assert.ok(policy.targets[0].receive && policy.targets[0].verify)
  const config=configWithFixtures(examples)
  writeFileSync(join(f.home,'config.json'),JSON.stringify(config))
  const options={cwd:f.root,env:{PATH:process.env.PATH,HOME:f.root,SUPER_POKEMON_HOME:f.home}}
  const daemon=spawn(process.execPath,[cli,'start','--headless'],{...options,stdio:['ignore','ignore','inherit']})
  const exit=once(daemon,'exit')
  const call=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,...args],{...options,timeout:18000,encoding:'utf8'}))
  try {
    await exerciseMission(call,examples)
    assert.equal(f.run('status','--porcelain'),'')
    assert.equal(f.run('worktree','list').split('\n').length,1)
  } finally {
    daemon.kill('SIGTERM')
    const timeout=setTimeout(()=>daemon.kill('SIGKILL'),10000)
    try { assert.deepEqual(await exit,[0,null]) } finally { clearTimeout(timeout) }
  }
})

