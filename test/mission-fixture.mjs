import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { project } from './environment-fixture.mjs'
import { configAt } from '../src/common.mjs'
import { createMission, saveWorkflow, missionAction } from '../src/missions.mjs'
import { handoffAction, incoming } from '../src/handoffs.mjs'
import { missionRow, stepRow, stepRows, attemptRow, versionRow } from '../src/mission-ledger.mjs'
import { artifactAction } from '../src/environments.mjs'
import { startDaemon } from '../src/daemon.mjs'

export const spec={goal:'让登录开关默认开启',acceptance:['回归测试与独立审查通过'],scope:{spaces:['api'],agents:['codex','claude','verify']}}
export function step(id,kind,agent,dependsOn=[],inputs=[]) {
  return {id,title:'完成 '+id,kind,agent,workspace:'api',prompt:'启用登录并补充单元测试',acceptance:['行为符合预期'],dependsOn,inputs}
}
export const patch={from:'dev',type:'patch'}
export const workflow={title:'启用登录',summary:'开发后测试，再交付审查',steps:[
  step('dev','implementation','codex'),
  {...step('test','test','verify',['dev'],[patch]),rework:'dev'},
  {...step('review','review','claude',['dev','test'],[patch]),rework:'dev'},
]}
export const implement=[
  "const fs=require('node:fs'),text=fs.readFileSync(0,'utf8');",
  "if(text.includes('PRIVATE_NOTE')) throw Error('leaked');",
  "fs.writeFileSync('login.js','export const enabled = true\\n');",
  'fs.writeFileSync("login.test.mjs", "import {enabled} from \'./login.js\'; import assert from \'node:assert\'; assert.equal(enabled,true)\\n");',
  "console.log('已经开启开关，声称测试通过\\nSUPER_POKEMON_NOTE {\"kind\":\"knowledge\",\"body\":\"do not save\"}')",
].join('\n')
export const review=[
  "const fs=require('node:fs'),text=fs.readFileSync(0,'utf8');",
  "if(!fs.readFileSync('login.js','utf8').includes('true')|| !text.includes('artifact') || text.includes('PRIVATE_NOTE')) process.exit(2);",
  "console.log(JSON.stringify({verdict:'pass',summary:'已核对默认值',findings:[],unresolvedQuestions:[]}))",
].join('\n')
export function configure(db,agents={},options={}) {
  const config={...db.config,agents:{codex:{bin:process.execPath,args:['-e',implement]},
    claude:{bin:process.execPath,args:['-e',review],workflowReadOnly:true},
    verify:{bin:process.execPath,args:['--test','login.test.mjs']},...agents},
    verifications:[{agent:'verify',workspace:'api',node:'local',copy:'worktree'}],...options}
  writeFileSync(join(db.home,'config.json'),JSON.stringify(config))
  db.config=configAt(db.home)
}
export function controller(db,id) {
  const mission=()=>missionRow(db,id)
  const version=()=>versionRow(db,mission())
  const cursor=step=>stepRow(db,mission(),step)
  const state=()=>stepRows(db,mission())
  const attempt=step=>attemptRow(db,cursor(step).attempt)
  const meta=()=>{ const {revision,generation}=mission(); return {revision,generation} }
  const act=(action,extra={})=>missionAction(db,id,action,{...meta(),...extra})
  async function waitFor(step,status,timeout=20000) {
    const start=Date.now()
    while (Date.now()-start<timeout) {
      const m=mission()
      const c=step?cursor(step):m
      if ((Array.isArray(status)?status:[status]).includes(c.status)) return c
      if (m.status==='paused' || step && ['failed','blocked'].includes(c.status)) break
      await delay(25)
    }
    throw Error('未到达 '+step+' '+status+' '+JSON.stringify([mission().status,mission().reason,state(),
      db.many('SELECT kind,status,reason FROM effect_queue WHERE mission=?',id),db.many('SELECT id,status,error FROM jobs')]))
  }
  const acceptArtifact=async step=>{
    await waitFor(step,'awaiting_artifact')
    return artifactAction(db,'artifactAccept',{id:attempt(step).artifact})
  }
  const allow=async step=>{
    await waitFor(step,'waiting_handoff')
    for (const h of incoming(db,attempt(step).id)) handoffAction(db,h.id,'approve',{...h,grants:['read','transfer','input']})
  }
  const approve=(extra={})=>act('approve',{seal:version().seal,execute:version().workflow.steps.filter(s=>s.agent).map(s=>s.id),...extra})
  const start=(options={})=>startDaemon(db,{headless:true,pollMs:20,...options})
  return {id,db,mission,version,cursor,state,attempt,act,meta,approve,waitFor,acceptArtifact,allow,start}
}
export async function setupMission(t,{agents,config,spec:overrides,plan=workflow}={}) {
  const f=project(t)
  const db=f.store
  f.write('login.js','用户未提交的文件\n')
  f.note('api','PRIVATE_NOTE 私有内容')
  configure(db,agents,config)
  const m=createMission(db,{...spec,...overrides})
  const c=controller(db,m.id)
  if (plan) await saveWorkflow(db,m.id,{generation:0,workflow:plan})
  return {...f,...c}
}
