// One temporary host identity, no user SSH config, no TCP SSH listener.
// The only service receiving a Docker socket is the isolated Runner.
import assert from 'node:assert/strict'
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs'
import { dirname,join } from 'node:path'
import { which } from '../src/common.mjs'
import { sha } from '../src/environment-fs.mjs'
import { saveConfig } from '../src/settings.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { perform } from '../src/app.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { incoming } from '../src/handoffs.mjs'
import { RunnerStore } from '../src/runner-store.mjs'
import { runnerRpc } from '../src/runner-client.mjs'
import { git } from '../test/environment-fixture.mjs'
import { setupNode,startListener } from '../test/runner-fixture.mjs'
import { privateSSH } from '../test/ssh/fixture.mjs'
import { removeLabContainers } from './docker-lab.mjs'

export async function missionSSH({db,root,temp,expected,plan,lab}) {
  assert.match(expected,/^[a-f0-9]{64}$/)
  const dir=join(temp,'lab')
  mkdirSync(dir,{mode:0o700})
  const f=setupNode({dir})
  git(f.space.root,'clone','--no-hardlinks',root,'.')
  writeFileSync(join(f.space.root,'codex-write.md'),'untouched\n')
  const {image,imageId,version,endpoint,docker}=lab
  const template={id:'offline',name:'离线核对 SHA-256',image,imageId,uid:process.getuid()||1000,gid:process.getgid()||1000,
    bindAccess:'private-parent',cpus:0.5,memoryMiB:128,pids:48,agents:{audit:version},reports:['tests.txt']}
  const agents={audit:{bin:'busybox',versionFlag:'--help',args:['sh','-c',[
    'set -eu','cat >/dev/null','test -z "${ANTHROPIC_API_KEY-}${CODEX_TEST_KEY-}${DOCKER_HOST-}"',
    'content=$(cat codex-write.md)','digest=$(printf %s "$content" | sha256sum | cut -d" " -f1)',
    'test "$digest" = '+expected,'echo "digest verified" | tee tests.txt',
  ].join('\n')]}}
  const rule={agent:'audit',workspace:'quality',node:f.space.runner,copy:'docker',template:template.id}
  f.policy.agents=agents
  Object.assign(f.rule,{agent:rule.agent,version,mode:'work',copies:['docker'],templates:[template.id],
    transfer:true,receive:true,cleanup:true,verify:true,direct:false})
  f.policy.environments={root:f.home+'-work',max:1,days:3,templates:[template],reports:template.reports}
  f.write()
  f.env.PATH=[dir,dirname(which('git')),dirname(which('docker')),'/usr/bin','/bin'].join(':')
  const {target,spawnChild}=privateSSH(dir)
  const rpc=(s,msg,opts)=>runnerRpc(s,msg,{...opts,spawnChild})
  db.environmentRpc=rpc
  saveConfig(db,{environmentTemplates:[template],agents,verifications:[rule]})
  saveSpace(db,{...f.space,ssh:target,id:rule.workspace,agent:rule.agent,agentVersion:version,mode:'work'})
  Object.assign(plan.steps[1],{agent:rule.agent,workspace:rule.workspace,copy:'docker',template:rule.template,reports:template.reports})
  plan.steps[2].inputs.push({from:'test',type:'evidence'})
  const ledger=new RunnerStore(f.home)
  const listener=await startListener(f,{DOCKER_HOST:endpoint})
  return {
    scope:{spaces:['api',rule.workspace],agents:['codex','claude',rule.agent],copies:['worktree','docker'],
      nodes:['local',rule.node],templates:[template.id]},rpc,
    async verifyAndRelease(first,check,last) {
      const e=environmentRow(ledger,check.environment)
      assert.equal(ledger.one('SELECT count(*) n FROM runs').n,1)
      assert.equal(ledger.one("SELECT count(*) n FROM environment_operations WHERE kind='receive' AND status='done'").n,1)
      const [sent]=incoming(db,check.id)
      assert.equal(sent.receipt.batch,e.resources.receipt.batch)
      assert.equal(sent.receipt.sha256,first.code.sha256)
      assert.equal(e.resources.receipt.tree,first.code.tree)
      const proof=check.evidence
      assert.equal(proof.basis,'runner_exit')
      assert.equal(proof.container,e.resources.containerId)
      assert.equal(proof.instance,f.space.runnerId)
      assert.equal(proof.artifacts[0].sha256,first.code.sha256)
      assert.equal(proof.output,'digest verified')
      assert.equal(proof.reports[0].sha256,sha('digest verified\n'))
      assert.equal(last.code.tree,first.code.tree)
      assert.ok(last.inputs.some(i=>i.kind==='evidence' && i.source==='test'))
      assert.equal(readFileSync(join(f.space.root,'codex-write.md'),'utf8'),'untouched\n')
      assert.equal(git(f.space.root,'status','--porcelain'),'?? codex-write.md')
      await perform(db,'artifactAccept',{id:check.artifact})
      for (const scope of ['container','profile','copy']) {
        const options={id:e.id,scope}
        const {stamp}=await perform(db,'environmentCleanup',{...options,dryRun:true})
        await perform(db,'environmentCleanup',{...options,confirm:stamp})
      }
      assert.equal(environmentRow(ledger,e.id).phase,'cleaned')
      console.log(JSON.stringify({imageId,version,receipt:e.resources.receipt.batch,proof:proof.basis,
        report:proof.reports[0].sha256,unchanged:true,cleaned:true}))
    },
    async close() {
      await listener.close()
      try { removeLabContainers({ledger,home:f.home,docker,imageId}) }
      finally {ledger.close()}
    },
  }
}
