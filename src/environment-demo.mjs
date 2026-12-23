// Demonstration only. No Git binary, engine, host agent, network, credentials
// or external files. Archives use the normal manifest and integrity readers.
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { check } from './common.mjs'
import { choices } from './environment-policy.mjs'
import { results, updateEnvironment } from './environment-ledger.mjs'
import { archiveRoot, privateChild, sha, stamp, entry } from './environment-fs.mjs'
import { saveVariant,saveReports } from './artifact-store.mjs'

const base='a8c47d2'+sha('溪流 API 示例').slice(0,33)
const simulated=db=>check(db.demo===true && db.get('demo')===true,'仅限独立演示库')
export function previewDemo(db,space,data,templates) {
  simulated(db)
  const opts=choices(data,templates)
  check(['HEAD','main',base].includes(opts.base),'演示仓库仅提供 main 和 HEAD')
  const {mode,template,days}=opts
  const instance=db.environmentInstance
  const source={root:space.root,sourceId:'demo-source',repo:{commonId:'demo-common',linked:false},
    state:{head:base,branch:'main',dirty:true,staged:0,unstaged:1,untracked:1,special:[]},base:opts.base,
    revision:base,snapshot:sha(base),bytes:18040,files:14,excluded:0,warnings:[],git:'演示'}
  const plan={space:space.id,agent:data.agent,agentMode:space.mode,version:'',output:space.output,mode,
    instance,owner:instance,node:data.demoNode==='demo-lab'?'demo-lab':'local',transport:'local',resource:space.resource || '',source,
    storage:{root:'/demo/environments'},template,engine:template?{id:'demo-engine'}:null,days,
    reports:opts.reports.length?opts.reports:['reports/tests.json'],autoCleanup:false,simulated:true}
  return {plan,stamp:stamp(plan),free:null}
}

export async function prepareDemo(db,e) {
  simulated(db)
  const docker=e.plan.mode==='docker'
  const work='/demo/environments/'+e.id+'/source'
  const resources={work,copyId:'demo-'+e.id,baseline:base,simulated:true}
  const mission=db.one('SELECT mission FROM step_attempts WHERE environment=?',e.id)?.mission
  const wait=ms=>delay(mission?(db.get('demoMission:'+mission)?.fast?5:Math.round(ms/3)):ms)
  await wait(450)
  if (docker) {
    updateEnvironment(db,e.id,{phase:'checking_image'})
    await wait(360)
    updateEnvironment(db,e.id,{phase:'creating_container'})
    await wait(500)
    Object.assign(resources,{containerId:sha(e.id),profileId:'demo-profile-'+e.id,running:false})
  }
  archiveRoot(db.home,e.id,true)
  updateEnvironment(db,e.id,{resources,physical:resources.copyId,bytes:e.plan.source.bytes,phase:'checking_agent'})
  await wait(350)
}
export function inspectDemo(db,e) {
  simulated(db)
  const last=results(db,e.id)[0]
  return {state:last?.summary.state ?? base,head:base,changed:!!last,excluded:0,warnings:[],
    bytes:last?.summary.bytes || e.plan.source.bytes,files:14,simulated:true}
}
function example(agent,version) {
  const paths={
    'src/auth.ts':['import { session } from "./session"','','export async function login(code: string) {',
      '  return session.start(code)','}'],
    'src/validation.ts':['export function validCode(value: string) {','  return value.length > 0','}'],
  }
  if (version && agent!=='pi') {
    if (agent==='claude') {
      paths['src/validation.ts']=['const codePattern = /^[A-Za-z0-9_-]{16,128}$/','',
        'export function validCode(value: string) {',
        version>1?'  return codePattern.test(value)':'  return codePattern.test(value.trim())','}']
      paths['test/validation.test.ts']=['import { test, expect } from "vitest"','import { validCode } from "../src/validation"','',
        'test("rejects short codes", () => {','  expect(validCode("short")).toBe(false)','})']
      if (version>1) paths['test/validation.test.ts'].push('','test("rejects surrounding spaces", () => {',
        '  expect(validCode(" example_code_1234 ")).toBe(false)','})')
    } else {
      const guard=version>1?'  if (!code.trim()) return { status: 400, reason: "missing_code" }':'  if (!code) return { status: 400 }'
      paths['src/auth.ts']=['import { session } from "./session"','import { exchange } from "./oauth"','',
        'export async function login(code: string) {',guard,'  const user = await exchange(code)',
        '  if (!user) return { status: 401 }','  return session.start(user.id)','}']
      paths['test/login.test.ts']=['import { test, expect } from "vitest"','import { login } from "../src/auth"','',
        'test("rejects a missing code", async () => {','  const result = await login("")',
        '  expect(result.status).toBe(400)','})']
      if (version>1) paths['test/login.test.ts'].push('','test("rejects whitespace", async () => {',
        '  expect((await login("  ")).status).toBe(400)','})')
    }
  }
  if (version) {
    const [suite,checks]=agent==='pi'?['baseline',['type check','lint','API smoke tests','health check']]:
      agent==='claude'?['validation',['short code','character set','length limit','empty input']]:
      ['login',['missing code','invalid response','OAuth callback','session creation']]
    if (version>1 && agent!=='pi') checks.push('whitespace')
    paths['reports/tests.json']=JSON.stringify({suite:'stream-api · '+suite,simulated:true,
      revision:version,passed:version>1?9:8,failed:0,durationMs:version>1?438:392,checks},null,2).split('\n')
  }
  return paths
}
// Only the tiny, fixed demo fixtures use a longest common subsequence.
// Real environments always use the execution node's Git diff machinery.
function linePatch(old,lines) {
  const n=old.length,m=lines.length
  const lengths=Array.from({length:n+1},()=>new Uint16Array(m+1))
  for (let i=n-1;i>=0;i--) for (let j=m-1;j>=0;j--)
    lengths[i][j]=old[i]===lines[j]?1+lengths[i+1][j+1]:Math.max(lengths[i+1][j],lengths[i][j+1])
  const body=[]
  let i=0,j=0
  while (i<n || j<m) {
    if (i<n && j<m && old[i]===lines[j]) {
      body.push(' '+old[i++])
      j++
    } else if (i<n && (j===m || lengths[i+1][j]>=lengths[i][j+1])) body.push('-'+old[i++])
    else body.push('+'+lines[j++])
  }
  return {body,added:m-lengths[0][0],removed:n-lengths[0][0]}
}
export function diff(before,after) {
  const files=[],chunks=[]
  let offset=0
  for (const [name,lines] of Object.entries(after)) {
    const old=before[name] || []
    if (stamp(old)===stamp(lines)) continue
    const content=Buffer.from(lines.join('\n')+'\n')
    const headers=['diff --git a/'+name+' b/'+name,...(old.length?[]:['new file mode 100644']),
      '--- '+(old.length?'a/'+name:'/dev/null'),'+++ b/'+name,
      '@@ -'+(old.length?'1,'+old.length:'0,0')+' +1,'+lines.length+' @@']
    const {body,added,removed}=linePatch(old,lines)
    const data=Buffer.from([...headers,...body].join('\n')+'\n')
    files.push({name,from:null,status:old.length?'M':'A',oldMode:old.length?'100644':'000000',mode:'100644',
      bytes:content.length,sha256:sha(content),binary:false,added,removed,symlink:false,
      offset,length:data.length,truncated:false})
    offset+=data.length
    chunks.push(data)
  }
  return {files,patch:Buffer.concat(chunks)}
}
export async function collectDemo(db,e,input,ref) {
  simulated(db)
  if (ref.job && db.one('SELECT 1 FROM step_attempts WHERE job=?',ref.job))
    return (await import('./mission-demo.mjs')).collectMissionDemo(db,e,input,ref)
  await delay(380)
  const directory=privateChild(archiveRoot(db.home,e.id),input.artifactId,true)
  const last=results(db,e.id)[0]
  const version=last?.summary.demoVersion ?? 0
  const denied=ref.turn && db.one("SELECT 1 FROM session_requests WHERE turn=? AND decision='deny'",ref.turn)
  const next=ref.job && db.job(ref.job).status==='succeeded' && !denied && e.plan.agentMode==='work'?version+1:version
  const files=example(e.agent,next)
  const views={cumulative:saveVariant(directory,'cumulative',diff(example(e.agent,0),files))}
  if (last) views.turn=saveVariant(directory,'turn',diff(example(e.agent,version),files))
  const data=Object.entries(files).map(([name,lines])=>entry(name,'100644',Buffer.from(lines.join('\n')+'\n')))
  return {state:stamp(files),tree:stamp(files),head:base,bytes:e.plan.source.bytes+views.cumulative.bytes,
    excluded:0,warnings:['演示内容，仅供体验。未运行模型、Git、容器或真实测试。'],
    reports:saveReports(directory,e.plan.reports,data),views,complete:true,previous:last?.id || null,demoVersion:next}
}

export async function demoScenario(db) {
  simulated(db)
  const { perform }=await import('./app.mjs')
  const tasks=[
    ['codex','worktree','为溪流 API 增加 OAuth 登录回调和缺少授权码的测试'],
    ['claude','copy','检查输入校验，拒绝不符合格式的授权码'],
    ['pi','docker','在断网容器中运行登录回归测试，汇总测试结果'],
  ]
  return Promise.all(tasks.map(async([agent,mode,prompt])=>{
    const opts={space:'stream',agent,mode,...(mode==='docker'?{template:'node24'}:{})}
    const preview=await perform(db,'environmentPreview',opts)
    const e=await perform(db,'environmentCreate',{...opts,stamp:preview.stamp})
    const data={space:opts.space,agent,environment:e.id,prompt,direct:true}
    return perform(db,'dispatch',{...data,stamp:perform(db,'context',data).stamp})
  }))
}
