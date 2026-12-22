import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { existsSync,readFileSync,writeFileSync } from 'node:fs'
import { cli } from '../src/common.mjs'
import { project } from './environment-fixture.mjs'
import { installHarness } from './session-harness.mjs'

function setup(t) {
  const f=project(t)
  installHarness(f.root,'codex')
  function run(words,status=0,extra={}) {
    const res=spawnSync(process.execPath,[cli,...words],{cwd:f.root,timeout:15000,encoding:'utf8',
      env:{HOME:f.root,SUPER_POKEMON_HOME:f.home,PATH:f.root+':'+process.env.PATH,...extra}})
    assert.equal(res.status,status,words.join(' ')+' '+res.stderr)
    return status?res.stderr:JSON.parse(res.stdout)
  }
  return {...f,run}
}
test('CLI · 预览显式授权，真实 Git 成果导出、验收和单独清理，不覆盖原目录',t=>{
  const {run,source,root}=setup(t)
  const flags=['--space','api','--copy','worktree','--base','main','--report-path','tests.txt']
  assert.deepEqual(run(['templates']),[])
  assert.deepEqual(run(['env','capabilities','--space','api']).modes,['worktree','copy'])
  assert.match(run(['env','create',...flags],1),/预览/)
  const p=run(['env','preview',...flags])
  assert.match(p.plan.source.revision,/^[a-f0-9]{40}$/)
  const e=run(['env','create',...flags,'--confirm',p.stamp,'--env-key','demo-01'])
  assert.equal(run(['environments'])[0].id,e.id)
  assert.equal(run(['env','show',e.id]).plan.owner,e.plan.owner)
  assert.match(run(['environments'],1,{SUPER_POKEMON_WORKER:'1'}),/无权/)
  assert.equal(run(['env','inspect',e.id]).changed,false)
  assert.deepEqual(run(['env','orphans']),[])
  const here=e.resources.work
  writeFileSync(join(here,'tests.txt'),'all passed')
  writeFileSync(join(here,'login.js'),'enabled\n')
  const a=run(['env','collect',e.id])
  assert.equal(run(['artifacts','--environment',e.id])[0].id,a.id)
  assert.equal(run(['artifact','show',a.id]).total,2)
  assert.equal(run(['artifact','diff',a.id,'--report','0']).text,'all passed')
  assert.match(run(['artifact','diff',a.id,'--file','0']).text,/\+enabled/)
  assert.match(run(['artifact','export',a.id,'--directory',source],1),/工作区/)
  const patch=run(['artifact','export',a.id,'--directory',root])
  assert.ok(existsSync(patch.path))
  run(['env','retain',e.id])
  assert.match(run(['env','cleanup',e.id,'--dry-run'],1),/保留/)
  run(['env','release',e.id])
  assert.match(run(['env','cleanup',e.id,'--dry-run'],1),/待验收/)
  run(['artifact','accept',a.id])
  assert.match(run(['env','cleanup',e.id],1),/dry-run/)
  const {stamp}=run(['env','cleanup',e.id,'--dry-run'])
  assert.match(run(['env','cleanup',e.id,'--confirm',stamp,'--discard'],1),/指纹/)
  run(['env','cleanup',e.id,'--confirm',stamp])
  assert.ok(!existsSync(here))
  assert.equal(readFileSync(join(source,'login.js'),'utf8'),'export const enabled = false\n')
  assert.equal(run(['artifact','diff',a.id,'--report','0']).text,'all passed')
})
test('CLI · ask 和 session new 可以直接选择副本，选项错误不能静默派发到宿主',t=>{
  const {run,store}=setup(t)
  const flags=['--space','api','--copy','copy']
  assert.match(run(['ask','hello','--run',...flags],1),/确认|核对/)
  assert.match(run(['ask','hello','--run','--space','api','--environment',''],1),/UUID/)
  assert.match(run(['ingest','chat',...flags],1),/不接受/)
  assert.match(run(['session','new',...flags,'--confirm','wrong'],1),/预览/)
  assert.deepEqual(run(['jobs']),[])
  const {stamp}=run(['env','preview',...flags])
  const j=run(['ask','hello','--run',...flags,'--confirm',stamp])
  assert.equal(j.status,'queued')
  const p=run(['preview','api','hello','--environment',j.environment])
  assert.equal(p.environment,j.environment)
  assert.equal(JSON.parse(store.job(j.id).plan).root,p.destination.root)
  const session=run(['session','new',...flags,'--confirm',stamp,'--env-key','two','消息'])
  assert.ok(session.environment && session.environment!==j.environment)
  assert.equal(run(['session','show',session.id]).target.root,session.target.root)
  assert.equal(run(['environments']).length,2)
})

test('CLI · Runner 额外 Agent 仅适用于副本，保留或显式清空精确版本',t=>{
  const {run}=setup(t)
  const add=['space','add','worker','/srv/api','--ssh','fixture.invalid','--runner','lab',
    '--runner-id','10000000-0000-4000-8000-000000000000','--agent','codex','--agent-version','0.179.0']
  assert.match(run([...add,'--env-agent','pi@latest'],1),/版本/)
  assert.match(run([...add,'--env-agent','pi@0.87.0','--env-agent','pi@0.87.1'],1),/不同于/)
  assert.match(run([...add,'--env-agent','codex@0.178.0'],1),/不同于/)
  assert.match(run(['space','edit','api','--env-agent','pi@0.87.0'],1),/仅 Runner/)
  const pins=['--env-agent','pi@0.87.0','--env-agent','claude@2.1.282']
  const s=run([...add,...pins])
  assert.deepEqual(s.environmentAgents,{pi:'0.87.0',claude:'2.1.282'})
  assert.equal(s.agent,'codex')
  assert.deepEqual(run(['space','edit','worker','--label','Worker']).environmentAgents,s.environmentAgents)
  assert.match(run(['ask','--run','--space','worker','--agent','pi','hello'],1),/仅允许|已核对/)
  assert.match(run(['session','new','--space','worker','--agent','pi'],1),/仅可使用/)
  assert.equal(run(['space','edit','worker','--no-env-agents']).environmentAgents,undefined)
  assert.match(run(['env','capabilities','--space','worker','--agent','pi'],1),/固定/)
})
