import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { samples } from './discovery-samples.mjs'
import { perform, snapshot } from '../src/app.mjs'
import { Store } from '../src/store.mjs'
import { changeInstall, installation, managedPath, profilePath, release, versions } from '../src/tool-install.mjs'
import { stopDiscovery } from '../src/discovery.mjs'
import { indexRows } from '../src/discovery-index.mjs'
import { sessionHeaders } from '../src/discovery-headers.mjs'

const cache=process.argv[2] && resolve(process.argv[2])
const f=samples()
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(process.env,f.env)
process.chdir(f.base)
function digest(dir) {
  assert.ok(dir.startsWith(f.base+'/'))
  const hash=createHash('sha256')
  for (const name of readdirSync(dir,{recursive:true}).sort()) {
    const file=join(dir,name)
    const s=lstatSync(file)
    hash.update(name)
    if (s.isFile()) hash.update(readFileSync(file)).update(String(s.mtimeMs))
  }
  return hash.digest('hex')
}
function checkSafe(value) {
  assert.doesNotMatch(JSON.stringify(value),/MUST-STAY-PRIVATE|firstPrompt|first_user_message|sessionId|rollout_path/)
  return value
}
function discover(store) {
  const {session,sources}=perform(store,'discoveryOpen')
  const call=(name,input={})=>perform(store,'discovery'+name,{session,...input})
  async function read(...instances) {
    const list=instances.map(i=>sources.find(s=>s.instance===i))
    assert.ok(list.every(s=>s?.stamp),JSON.stringify(list))
    const begin=performance.now()
    let result=call('Start',{type:'history',sources:list,confirm:true})
    while(result.active) {
      assert.ok(performance.now()-begin<110000)
      await delay(15)
      result=checkSafe(call('Status',{operation:result.operation}))
    }
    console.log(instances.join(' + '),result.records,'条记录',result.rows.length,'个目录',Math.round(performance.now()-begin),'ms')
    assert.ok(!result.issue && !result.canceled && !result.truncated && result.results.every(r=>!r.issue),JSON.stringify(result.results))
    return result
  }
  return {sources,call,read}
}
async function managedCheck(version) {
  const store=new Store(f.make('managed-'+version))
  try {
    globalThis.fetch=async url=>{
      assert.equal(url,release(version).url)
      return {url,status:200,body:createReadStream(join(cache,version+'.tgz'))}
    }
    await changeInstall(store,'install',version,{signal:new AbortController().signal})
    const bin=managedPath(store,installation(store).current)
    const path=f.make('只在托管 '+version)
    const profile=profilePath(store)
    await f.codex({bin,profile,roots:[path],count:2})
    const before=digest(profile)
    const {sources,call,read}=discover(store)
    const [a,b]=sources.filter(s=>s.id==='codex')
    assert.notEqual(a.location,b.location)
    assert.throws(()=>call('Start',{type:'history',sources:[{...a,stamp:b.stamp}],confirm:true}),/位置/)
    const first=await read('codex:external')
    assert.equal(first.rows.length,3)
    assert.ok(!JSON.stringify(first.rows).includes(path))
    const second=await read('codex:managed')
    assert.equal(second.rows.length,4)
    assert.equal(second.records,2)
    assert.deepEqual(second.rows.find(r=>r.root===path).sources,['codex:managed'])
    assert.equal(digest(profile),before)
    const removed=await call('Remove',{source:'codex:external'})
    assert.deepEqual(removed.rows.map(r=>r.root),[path])
    console.log('托管',version,'账号未连接，索引隔离检查通过')
  } finally {await stopDiscovery(store);store.close()}
}
const store=new Store()
try {
  const {paths,env,projects}=f
  assert.ok(paths.codex,'需要可见的 Codex CLI')
  const {sources,read,call}=discover(store)
  const stateFile=await f.codex()
  const locations=[env.CODEX_HOME]
  const other=[]
  if (paths.dsh) {await f.dsh();other.push('dsh:external');locations.push(env.DSH_HOME)}
  if (paths.pi) {await f.pi();other.push('pi:external');locations.push(env.PI_CODING_AGENT_DIR)}
  if (sources.find(s=>s.id==='zcode')?.stamp) {f.zcode();other.push('zcode:external');locations.push(join(f.base,'.zcode'))}
  if (paths.claude) {
    assert.ok(sources.find(s=>s.id==='claude')?.stamp,'Claude Code 应可直接读取')
    f.claude()
    other.push('claude:external')
    locations.push(env.CLAUDE_CONFIG_DIR)
  }
  const before=locations.map(digest)
  // The same small readers are streamed to a selected SSH / Docker node.
  const records=checkSafe(indexRows('codex',stateFile)).rows
  assert.equal(records.length,29)
  assert.deepEqual([...new Set(records.map(r=>r.cwd))].sort(),[...projects].sort())
  for (const [kind,dir] of [['pi',env.PI_CODING_AGENT_DIR],['dsh',env.DSH_HOME],['claude',env.CLAUDE_CONFIG_DIR]]) {
    if (!paths[kind]) continue
    const directories=[]
    sessionHeaders(kind,join(dir,kind==='claude'?'projects':'sessions'),false,row=>directories.push(checkSafe(row).cwd))
    assert.deepEqual(directories.sort(),[...projects].sort())
  }
  assert.equal(store.spaces().length,0)
  assert.throws(()=>call('Start',{type:'history',sources}),/允许/)
  const a=await read('codex:external')
  assert.equal(a.records,29)
  assert.deepEqual(a.rows.map(r=>r.root).sort(),[...projects].sort())
  assert.equal(a.rows.reduce((sum,r)=>sum+r.count,0),29)
  assert.ok(a.rows.every(r=>r.at && r.recommended && r.sources.length===1))
  if (other.length) {
    const b=await read(...other)
    assert.equal(b.records,other.length*3)
    assert.equal(b.rows.length,3)
    assert.ok(b.rows.every(r=>r.sources.length===other.length+1))
    const repeated=await read('codex:external')
    assert.equal(repeated.rows.reduce((sum,r)=>sum+r.count,0),29+other.length*3)
    for (const source of other) await call('Remove',{source})
  }
  const final=await read('codex:external')
  const items=checkSafe(call('Preview',{ids:final.rows.map(r=>r.id)}))
  assert.ok(items.every(r=>r.token))
  const added=call('Commit',{items,confirm:true})
  assert.ok(added.every(r=>r.project))
  assert.equal(store.spaces().length,3)
  await call('Clear')
  assert.equal(store.spaces().length,3)
  assert.deepEqual(locations.map(digest),before)
  checkSafe(snapshot(store))
  for (const file of readdirSync(store.home).filter(f=>f.startsWith('state.sqlite')))
    assert.ok(!readFileSync(join(store.home,file)).includes('MUST-STAY-PRIVATE'))
  assert.deepEqual(readdirSync(env.TMPDIR).filter(name=>name.startsWith('spm-list-')),[])
  console.log('官方列表、分页、重复发现、撤销来源、只读比对、登记和隐私检查通过')
  const desktop='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
  if (existsSync(desktop) && paths.dsh!==desktop) {
    const original=env.DSH_HOME
    try {
      env.DSH_HOME=process.env.DSH_HOME=f.make('desktop-history')
      process.env.PATH=dirname(desktop)+':'+env.PATH
      await f.dsh(desktop)
      const before=digest(env.DSH_HOME)
      const client=discover(store)
      assert.equal(client.sources.find(t=>t.id==='dsh').path,desktop)
      const result=await client.read('dsh:external')
      assert.equal(result.rows.length,3)
      assert.equal(digest(env.DSH_HOME),before)
      console.log('DeepSeek Harness Desktop 独立配置和只读 ACP 列表通过')
    } finally {process.env.PATH=env.PATH;env.DSH_HOME=process.env.DSH_HOME=original}
  }
  if (cache) for (const version of versions) await managedCheck(version)
} finally {
  await stopDiscovery(store)
  store.close()
  process.chdir('/private/tmp')
  f.close()
}
