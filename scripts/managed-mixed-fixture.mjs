// Exercise the published example as a real private node, including its
// exact static offline command. No request or image can supply CLI flags.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, cpSync } from 'node:fs'
import { join } from 'node:path'
import { saveConfig } from '../src/settings.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { newSession, sessionDetail, answerRequest, changeSession } from '../src/sessions.mjs'
import { installHarness } from '../test/session-harness.mjs'
import { git } from '../test/environment-fixture.mjs'
import { until } from '../test/fixture.mjs'

const example=name=>JSON.parse(readFileSync(new URL('../examples/'+name+'.json',import.meta.url),'utf8'))
export function prepareMixed(f,store,template) {
  const policy=example('runner-environments')
  const config=example('environment-config')
  const docker=policy.environments.templates[0]
  assert.deepEqual(docker,config.environmentTemplates[0])
  assert.deepEqual(policy.agents,config.agents)
  const {root}=f.space
  const local=join(f.base,'local')
  writeFileSync(join(root,'README.md'),'backend-api\n')
  git(root,'init','-q','-b','main')
  git(root,'add','README.md')
  git(root,'commit','-qm','Initial fixture')
  cpSync(root,local,{recursive:true})
  for (const source of [root,local]) writeFileSync(join(source,'README.md'),'')
  installHarness(f.base)
  const {node,instance}=f.policy
  for (const rule of policy.targets) rule.root=root
  const {imageId,uid,gid,bindAccess,agents}=template
  policy.targets[1].version=agents.audit
  Object.assign(docker,{imageId,uid,gid,bindAccess,agents})
  policy.environments.root=f.home+'-work'
  Object.assign(f.policy,policy,{node,instance})
  // Local deterministic editor and remote mock App Server use no model.
  const script=`const fs=require('fs');fs.readFileSync(0)
    if(fs.readFileSync('README.md','utf8')!=='backend-api\\n')process.exit(4)
    fs.appendFileSync('README.md','Local change\\n');console.log('done')`
  saveConfig(store,{parallel:3,agents:{...config.agents,editor:{bin:process.execPath,args:['-e',script]}}})
  saveSpace(store,{id:'local',root:local,agent:'editor',mode:'work'})
  return {agent:policy.targets[0].agent,agentVersion:policy.targets[0].version,environmentAgents:agents}
}

export async function mixedSmoke({store,call,root,docker}) {
  const create=async o=>call('environmentCreate',{...o,stamp:(await call('environmentPreview',o)).stamp})
  const chat=await create({space:'api',agent:'codex',mode:'worktree'})
  const box=await create({space:'api',agent:'audit',mode:'docker',template:'offline'})
  const local=await create({space:'local',agent:'editor',mode:'worktree'})
  assert.equal(new Set([chat,box,local].map(e=>e.baseline)).size,1)
  assert.match(chat.baseline,/^[a-f0-9]{40}$/)
  const {id}=newSession(store,{space:'api',agent:'codex',environment:chat.id,text:'ask'})
  const detail=()=>sessionDetail(store,{id})
  await until(()=>detail().status==='waiting_approval',18000)
  const exec=e=>{
    const data={space:e.space,agent:e.agent,environment:e.id,prompt:'check'}
    return call('dispatch',{...data,stamp:call('context',data).stamp})
  }
  const jobs=[exec(box),exec(local)]
  const artifact=e=>call('artifacts',{environment:e.id})[0]
  try {
    await until(()=>artifact(box) && artifact(local),35000)
    assert.equal(detail().status,'waiting_approval')
    for (const j of jobs) assert.equal(store.job(j.id).status,'succeeded')
    assert.equal(artifact(box).summary.reports[0].tests.passed,1)
    assert.equal(docker('inspect','--format','{{.State.Status}}',box.resources.containerId),'exited')
    assert.match((await call('artifactDiff',{id:artifact(local).id})).text,/Local change/)
    assert.equal(readFileSync(join(root,'README.md'),'utf8'),'')
    assert.equal(readFileSync(join(store.requireSpace('local').root,'README.md'),'utf8'),'')
    console.log('✓ 三个独立环境，同一 SHA，本机编辑、节点模拟会话等待审批与同一节点 Docker 离线检查互不覆盖')
  } catch(error) {
    console.error(store.many('SELECT id,status,reason,error FROM jobs'),call('environments'))
    throw error
  } finally {
    if (detail().status==='waiting_approval') answerRequest(store,{id:detail().requestId,decision:'allow'})
  }
  await until(()=>artifact(chat),15000)
  changeSession(store,{id,action:'archive'})
  for (const e of [box,local,chat]) {
    const a=artifact(e)
    assert.equal(a.agent,e.agent)
    assert.equal(a.environment,e.id)
    assert.ok(a.summary.complete)
    await call('artifactAccept',{id:a.id})
    for (const scope of e===box?['container','profile','copy']:['copy']) {
      const params={id:e.id,scope}
      const {stamp}=await call('environmentCleanup',{...params,dryRun:true})
      await call('environmentCleanup',{...params,confirm:stamp})
    }
  }
  assert.equal(call('environments').filter(e=>e.cleanup==='cleaned').length,3)
  assert.equal(JSON.parse((await call('artifactDiff',{id:artifact(box).id,report:0,transfer:true})).text).passed,1)
  assert.equal(git(root,'worktree','list').split('\n').length,1)
  console.log('✓ 示例策略、独立验收与逐项回收，远端保留报告仍可授权取回')
}
