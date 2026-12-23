import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { root, which } from '../src/common.mjs'
import { Store } from '../src/store.mjs'
import { until } from '../test/fixture.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { releaseDirectory } from './release-files.mjs'

const dsh = process.env.DSH_CLI || which('dsh')
assert.ok(dsh, '需要本机 dsh CLI')
const openWindow = process.platform === 'darwin' && process.argv.includes('--open')
const base = mkdtempSync(join(tmpdir(), 'super-pokemon-dsh-'))
const home = join(base, 'super-pokemon')
const sample = join(base, 'sample')
const env = { PATH: process.env.PATH, HOME: base, CFFIXED_USER_HOME:base, SHELL: '/bin/sh', SUPER_POKEMON_HOME: home, DSH_HOME: join(base, 'dsh'),
  DSH_TELEMETRY_MODE: 'DISABLED', DSH_PRIMARY_RUNTIME: '', TMPDIR: base }
const profile = join(env.DSH_HOME, 'profiles', 'super-pokemon-smoke')
const modules = join(profile, 'node_modules')
const probe = join(modules, 'super-pokemon-probe')
const write = (path, value) => writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
const launch = (...args) => spawnSync(dsh, ['super-pokemon-smoke', ...args], { cwd: sample, env, encoding: 'utf8', timeout: 20000, maxBuffer: 6000000 })
try {
  const db = new Store(home)
  mkdirSync(sample)
  saveSpace(db, { id: 'sample', root: sample })
  db.close()
  const binary = process.argv.includes('--release')
  let archive
  if(binary) {
    const meta=JSON.parse(readFileSync(join(root,'package.json'),'utf8'))
    archive=join(releaseDirectory(meta.version),meta.name+'-'+meta.version+'.tgz')
  } else {
    const pack = spawnSync('npm',['pack','--ignore-scripts','--silent','--pack-destination',base],
      {cwd:root,env,encoding:'utf8',timeout:20000})
    assert.equal(pack.status,0,pack.stderr)
    archive=join(base,pack.stdout.trim())
  }
  const install=spawnSync(dsh,['plugin','--profile','super-pokemon-smoke','add','--offline','--ignore-scripts','file:'+archive],
    {cwd:base,env,encoding:'utf8',timeout:45000})
  assert.equal(install.status,0,install.stderr+install.stdout)
  mkdirSync(probe, { recursive: true })
  write(join(profile, 'cordis.patch.yml'), '- insert:\n    - id: super-pokemon-probe\n      name: super-pokemon-probe\n')
  write(join(probe, 'package.json'), { name: 'super-pokemon-probe', version: '1.0.0', type: 'module', main: './index.mjs' })
  write(join(probe, 'index.mjs'), [
    "import { writeFileSync } from 'node:fs'",
    "export const inject = ['sessions', 'commands', 'tools','pluginPackages']",
    "export const name = 'super-pokemon-probe'",
    'export function apply(ctx) {',
    "  let attempts = 0",
    "  const test = async () => {",
    '    try {',
    "      if (!ctx.tools.get('spm_recall') && ++attempts < 100) return setTimeout(test, 30)",
    "      const meta=ctx.pluginPackages.metaOf('super-pokemon-dsh',import.meta.url)",
    "      let session, data, leave",
    "      if(typeof ctx.sessions.create==='function') session=ctx.sessions.create('super-pokemon-sample',{meta:{cwd:process.cwd()}})",
    "      else {",
    "        data=await ctx.get('sessionData').create('super-pokemon-sample',{cwd:process.cwd()})",
    "        session=ctx.sessions.prepare(data,{mode:'create'})",
    "        await data.flush()",
    "        leave=ctx.sessions.enter(session)",
    "        ctx.sessions.announce(session)",
    "      }",
    '      const agent = {session}',
    "      const command = ctx.commands.find(agent,'spm')",
    "      const status = await command.handler({agent, rawInput: ' status'})",
    "      const sent = await command.handler({agent, rawInput: ' send #sample 检查依赖'})",
    "      const goal = await command.handler({agent,rawInput:' mission 完成离线目标'})",
    "      const number=/#([0-9]+)/.exec(goal.text)?.[1]",
    "      const progress = await command.handler({agent,rawInput:' progress '+number})",
    "      const recall = await ctx.tools.get('spm_recall').execute({query:'test'}, {agent})",
    "      const proposed = await ctx.tools.get('spm_propose').execute({task:'检查测试'}, {agent})",
    "      session.append('turn/start',{turn:1})",
    "      session.append('approval/asked',{id:'a',toolName:'test'})",
    "      session.append('approval/decided',{id:'a',outcome:'denied'})",
    "      session.append('turn/end',{turn:1,reason:{kind:'completed'}})",
    "      if(data) { await ctx.sessions.flush(session); leave(); await data.close() }",
    openWindow ? "      const opened=await command.handler({agent,rawInput:' open'})" : "      const opened=null",
    "      writeFileSync('probe.json', JSON.stringify({status,sent,goal,progress,recall,proposed,meta,opened}))",
    '    } catch (e) { console.error(e); process.exitCode=2 }',
    '    setTimeout(() => process.exit(process.exitCode || 0), 80)',
    '  }',
    '  setImmediate(test)',
    '}',
  ].join('\n'))
  const dump = launch('--dump-config')
  assert.equal(dump.status, 0, dump.stderr)
  assert.match(dump.stdout, /super-pokemon-dsh/)
  const mounted = launch()
  assert.equal(mounted.status, 0, (mounted.stderr + mounted.stdout + mounted.error).slice(-4000))
  const probeResult = join(sample, 'probe.json')
  assert.ok(existsSync(probeResult), mounted.stderr + mounted.stdout)
  const result = JSON.parse(readFileSync(probeResult, 'utf8'))
  assert.equal(result.meta?.error,undefined)
  assert.equal(result.meta?.title?.zh,'超级精灵')
  assert.equal(result.meta?.icon,'data:image/png;base64,'+readFileSync(join(root,'web/pikatail-256.png'),'base64'))
  assert.equal(result.status.kind, 'success')
  assert.equal(result.sent.kind, 'success')
  assert.equal(result.goal.kind,'success',result.goal.text)
  assert.match(result.progress.text,/等待本机确认/)
  assert.doesNotMatch(result.progress.text,/离线目标/)
  assert.equal(JSON.parse(result.recall).workspace, 'sample')
  assert.ok(result.proposed.includes('#2'))
  const state = new Store(home)
  assert.equal(state.one('SELECT count(*) AS n FROM mission_proposals WHERE decided IS NULL').n,1)
  for (const table of ['missions','plans','authorization_records','handoffs'])
    assert.equal(state.one('SELECT count(*) AS n FROM '+table).n,0)
  assert.equal(state.job(1).status, 'proposed')
  assert.equal(state.job(2).status, 'proposed')
  assert.equal(state.one('SELECT count(*) AS n FROM job_routes').n, 2)
  assert.equal(state.one('SELECT count(*) AS n FROM execution_records').n, 0)
  assert.equal(state.one('SELECT count(*) AS n FROM execution_runs').n, 0)
  assert.equal(state.one('SELECT count(*) AS n FROM execution_events').n, 0)
  assert.equal(state.one('SELECT phase FROM sessions').phase, 'idle')
  assert.equal(state.one("SELECT count(*) AS n FROM events WHERE kind='success'").n, 1)
  assert.equal(state.one("SELECT seen FROM events WHERE kind='attention'").seen, 1)
  if(openWindow) {
    try {
      assert.equal(result.opened.kind,'success',result.opened.text)
      await until(()=>state.services().desktop?.state==='已就绪',binary?16000:100000)
      if(binary) assert.equal(existsSync(join(home,'bin','modules')),false,'发布包不应在首次启动时编译 Swift')
      console.log('✓ 从临时 dsh 会话通过 /spm open 唤起已安装的桌宠')
    } finally {
      if(state.services().daemon?.owner) {
        state.set('stopRequested',state.services().daemon.owner)
        await until(()=>state.services().daemon?.state==='已停止',9000)
      }
    }
  }
  state.close()
  console.log('✓ dsh 离线安装并加载 tgz，验证中文元信息、图标、命令、目标提议与进度权限、Agent 工具及真实 Session 审批和结束事件。未调用模型。')
} finally {
  rmSync(base, { recursive: true, force: true })
}
