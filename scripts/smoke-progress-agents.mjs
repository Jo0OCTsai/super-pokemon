// Installed CLIs with fixed, local protocol responders. No user profiles or
// external network. Random per-project markers must be read by the real tools.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { samples } from './discovery-samples.mjs'
import { respond,chat,shield } from './fixture-responses.mjs'
import { Store } from '../src/store.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { perform } from '../src/app.mjs'
import { createMission, saveWorkflow } from '../src/missions.mjs'
import { environmentRow } from '../src/environment-ledger.mjs'
import { handoffAction,incoming } from '../src/handoffs.mjs'
import { missionReport } from '../src/mission-report.mjs'
import { controller } from '../test/mission-fixture.mjs'
import { git } from '../test/environment-fixture.mjs'

const names=['backend','console','mobile']
function parent() {
  const f=samples()
  try {
    assert.ok(f.paths.codex && f.paths.dsh,'需要本机 Codex 和 dsh，无需真实账号')
    copyFileSync(new URL('../test/mcp-fixture.mjs',import.meta.url),join(f.base,'reader.mjs'))
    const p=spawnSync('/usr/bin/sandbox-exec',['-p',shield,process.execPath,process.argv[1],'--child'],{
      cwd:f.base,env:{...f.env,NO_PROXY:'127.0.0.1,localhost'},timeout:240000,stdio:'inherit'})
    assert.equal(p.status,0,p.error?.message || 'M5 跨项目回环验收失败')
  } finally { f.close() }
}

async function start(db,plan) {
  const {spec,workflow}=plan
  const m=createMission(db,spec,undefined,workflow)
  const f=controller(db,m.id)
  await saveWorkflow(db,m.id,{workflow,generation:m.generation})
  f.approve()
  f.act('start')
  return f
}
function workspace(db,base) {
  const projects=new Map()
  for (const [index,id] of names.entries()) {
    const root=join(base,id),marker='line_'+randomUUID().replaceAll('-','')
    const example=new URL('../examples/m5-orders/'+id+'/',import.meta.url)
    const contract=JSON.parse(readFileSync(new URL('order.json',example),'utf8'))
    const {field}=contract
    const source=JSON.stringify({...contract,marker})+'\n'
    const changed=JSON.stringify({...contract,field:'orderId',marker})+'\n'
    mkdirSync(root)
    writeFileSync(join(root,'order.json'),source)
    writeFileSync(join(root,'private.txt'),'PRIVATE_FILE_'+id)
    for (const file of ['order.mjs','check-order.mjs']) copyFileSync(new URL(file,example),join(root,file))
    git(root,'init','-q','-b','main')
    git(root,'add','.')
    git(root,'commit','-qm','temporary interface')
    saveSpace(db,{id,root,label:['订单服务','运营后台','移动端'][index],mode:'work',agent:'codex'})
    for (const status of ['pending','saved'])
      db.run("INSERT INTO notes(scope,kind,body,origin,status,created,updated) VALUES(?,'knowledge',?,'manual',?,?,?)",
        id,'PRIVATE_NOTE_'+id+status,status,Date.now(),Date.now())
    projects.set(id,{root,marker,source,changed,field,excerpt:'SELECTED_'+id+' · order.json L1 · '+field})
  }
  return projects
}
async function child() {
  const base=process.cwd()
  assert.match(base,/^\/private\/tmp\/spm-[a-zA-Z0-9]{6}$/)
  for (const [key,dir] of Object.entries({HOME:'',CFFIXED_USER_HOME:'',SUPER_POKEMON_HOME:'store',CODEX_HOME:'.codex',DSH_HOME:'.dsh'}))
    assert.equal(process.env[key],join(base,dir))
  let db,daemon,projects,problem
  const calls=new Map(),labels=[]
  const record=(key)=>{
    calls.set(key,(calls.get(key) || 0)+1)
    labels.push(key)
    return calls.get(key)
  }
  function ownFile(key,id) {
    const row=db.one("SELECT id,environment FROM jobs WHERE space=? AND status='running' AND origin='mission.step' AND prompt LIKE ?",id,'%'+key+'%')
    assert.ok(row,'回环请求须与正在执行的步骤匹配')
    const folder=environmentRow(db,row.environment).resources.work
    assert.equal(folder,join(base,'store-work',row.environment,'work-'+row.environment))
    assert.notEqual(folder,projects.get(id).root)
    return join(folder,'order.json')
  }
  const server=createServer(async(req,res)=>{
    try {
      if (req.method!=='POST') return res.writeHead(426).end()
      const chunks=[]
      for await (const chunk of req) chunks.push(chunk)
      const buffer=Buffer.concat(chunks)
      const body=(req.headers['content-encoding']==='zstd'?zstdDecompressSync(buffer):buffer).toString()
      const msg=JSON.parse(body)
      assert.doesNotMatch(body,/PRIVATE_FILE_|PRIVATE_NOTE_|UNSELECTED_|fixture-secret/)
      const codex=req.url.endsWith('/responses')
      if (!codex) {
        assert.ok(req.url.endsWith('/messages') || req.url.endsWith('/chat/completions'))
        if (!msg.tools?.length) {
          assert.match(body,/session title/i)
          return chat(req,res,body,'订单核对')
        }
      }
      if (body.includes('SELECTED_')) {
        assert.equal(codex,true)
        assert.doesNotMatch(body,/REQUEST_|CHANGE_/)
        for (const p of projects.values()) {
          assert.ok(body.includes(p.excerpt))
          assert.ok(!body.includes(p.marker))
        }
        assert.equal(record('compare'),1)
        return respond(res,null,'console 与 mobile 均传 id，和后端 orderId 不同。需要同步，旧接口兼容期仍待核实。',labels.length)
      }
      const keys=[...new Set(body.match(/(?:REQUEST|CHANGE)_(?:backend|console|mobile)/g))]
      assert.equal(keys.length,1,'必须只有一个项目的专用要求')
      const key=keys[0],id=key.split('_')[1],project=projects.get(id)
      for (const [other,p] of projects) if (other!==id) assert.ok(!body.includes(p.marker))
      const file=ownFile(key,id),read=key.startsWith('REQUEST')
      const n=record((read?'inspect':codex?'review':'develop')+'-'+id)
      assert.ok(n<=(codex?2:3))
      if (codex) {
        if (!read) assert.ok(body.includes('artifact') && body.includes('evidence'))
        if (n===1) {
          assert.ok(!body.includes(project.marker))
          const namespace='mcp__spm_read',name='read_sample'
          assert.ok(msg.tools.some(t=>t.name===namespace && t.tools?.some(child=>child.name===name)))
          appendFileSync(join(base,'m5-folders'),file.slice(0,-'/order.json'.length)+'\n')
          return respond(res,{namespace,name,arguments:'{}'},'',labels.length)
        }
        assert.ok(body.includes(project.marker),'MCP 必须从副本返回随机标记')
        assert.equal(readFileSync(file,'utf8'),read?project.source:project.changed)
        const text=read?project.excerpt+'\n未选附注 UNSELECTED_'+id:
          JSON.stringify({summary:'核对了同版 order.json 和实测回执。',verdict:'pass',findings:[],unresolvedQuestions:[]})
        return respond(res,null,text,labels.length)
      }
      assert.ok(!read && id!=='backend')
      if (n===1) {
        assert.ok(!body.includes(project.marker))
        assert.ok(msg.tools.some(t=>(t.function || t).name==='read'))
        return chat(req,res,body,null,{name:'read',arguments:JSON.stringify({file_path:file})})
      }
      assert.ok(body.includes(project.marker),'写入前必须由本工具读出该副本的随机标记')
      if (n===2) {
        assert.equal(readFileSync(file,'utf8'),project.source)
        assert.ok(msg.tools.some(t=>(t.function || t).name==='write'))
        return chat(req,res,body,null,{name:'write',arguments:JSON.stringify({file_path:file,content:project.changed})})
      }
      assert.match(JSON.stringify(msg.messages.at(-1)),/tool_result|call_fixture/)
      assert.equal(readFileSync(file,'utf8'),project.changed,JSON.stringify(msg.messages.at(-1)).slice(0,330))
      return chat(req,res,body,'已在当前副本修改参数，请独立验证。')
    } catch (e) {
      if (!problem) console.error('回环核验未通过',e.message.slice(0,220),e.stack.split('\n').find(s=>s.includes('smoke-progress-agents.mjs')))
      problem ||= e
      res.writeHead(400).end()
    }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try {
    const url='http://127.0.0.1:'+server.address().port
    Object.assign(process.env,{DSH_TELEMETRY_MODE:'DISABLED',DEEPSEEK_BASE_URL:url+'/dsh',DEEPSEEK_API_KEY:'fixture-secret',
      CODEX_TEST_KEY:'fixture-secret'})
    writeFileSync(join(base,'.codex/config.toml'),[
      'cli_auth_credentials_store = "file"','model = "gpt-5"','model_provider = "spm_local"','check_for_update_on_startup = false',
      '[model_providers.spm_local]','name = "M5 fixture"','base_url = "'+url+'/v1"','wire_api = "responses"',
      'env_key = "CODEX_TEST_KEY"','supports_websockets = false','request_max_retries = 0','stream_max_retries = 0',
      '[mcp_servers.spm_read]','command = '+JSON.stringify(process.execPath),'args = '+JSON.stringify([join(base,'reader.mjs'),'m5']),
    ].join('\n'))
    for (const name of ['codex','dsh']) {
      const r=spawnSync(name,['--version'],{encoding:'utf8',timeout:12000})
      assert.equal(r.status,0)
      console.log(name,r.stdout.trim().slice(0,90))
    }
    writeFileSync(join(base,'store/config.json'),JSON.stringify({parallel:3,timeoutSeconds:80,
      agents:{verify:{bin:process.execPath,args:['--test','check-order.mjs']}},
      verifications:names.slice(1).map(workspace=>({agent:'verify',workspace,copy:'worktree',node:'local'}))}))
    db=new Store()
    projects=workspace(db,base)
    const {parseOrder}=await import(pathToFileURL(join(projects.get('backend').root,'order.mjs')))
    for (const [id,p] of projects) {
      const baseline=spawnSync(process.execPath,['--test','check-order.mjs'],{cwd:p.root,timeout:12000,encoding:'utf8'})
      assert.equal(baseline.status,id==='backend'?0:1,baseline.stderr)
      if (id==='backend') continue
      const {orderRequest}=await import(pathToFileURL(join(p.root,'order.mjs')))
      const request=orderRequest('A&B +7')
      assert.deepEqual(parseOrder(request.method,request.target),{status:400})
    }
    console.log('✓ 修改前两个调用方的接口用例均失败，合成订单查询返回 400')
    const plan=options=>perform(db,'progressPlan',options)
    const check=plan({type:'contract',topic:'订单接口',projects:names.map((workspace,i)=>({workspace,
      agent:'codex',copy:'worktree',provider:i===0,receiver:'codex',brief:'REQUEST_'+workspace}))})
    assert.equal(db.one('SELECT count(*) n FROM environments').n,0)
    const f=await start(db,check)
    daemon=f.start({pollMs:65})
    await f.waitFor('summary','waiting_handoff',65000)
    assert.equal(calls.size,3)
    const batch=incoming(db,f.attempt('summary').id)
    assert.equal(batch.length,3)
    for (const h of batch) {
      const id=h.scope.source.workspace
      assert.equal(h.scope.selection,'required')
      assert.ok(h.content.includes(projects.get(id).excerpt) && h.content.includes('UNSELECTED_'))
      const selected=handoffAction(db,h.id,'select',{...h,content:projects.get(id).excerpt})
      handoffAction(db,h.id,'approve',{...selected,grants:['read','transfer','input']})
    }
    await f.waitFor(null,'awaiting_acceptance',45000)
    assert.match(db.job(f.attempt('summary').job).result,/兼容期/)
    const source={id:f.id,revision:1,step:'summary',attempt:f.attempt('summary').id}
    f.act('accept',{report:missionReport(db,f.id).digest})
    console.log('✓ 三个真实 Git 工作树分别经 Codex 的只读 MCP 回读，逐项选择和授权，比较请求只含三段选文')
    const delivery=plan({type:'delivery',source,projects:names.slice(1).map(workspace=>({
      workspace,agent:'dsh',reviewer:'codex',program:'verify',copy:'worktree',brief:'CHANGE_'+workspace+' 修改为 orderId'}))})
    const next=await start(db,delivery)
    await Promise.all([1,2].map(async k=>{
      await next.waitFor('develop'+k,'awaiting_artifact',50000)
      await next.acceptArtifact('develop'+k)
      await next.allow('checks'+k)
      await next.waitFor('review'+k,'waiting_handoff',35000)
      await next.allow('review'+k)
    }))
    await next.waitFor(null,'awaiting_acceptance',65000)
    const {report,digest}=missionReport(db,next.id)
    for (const k of [1,2]) {
      const [dev,test,review]=['develop','checks','review'].map(id=>report.attempts.find(a=>a.step===id+k && a.current))
      assert.equal(test.evidence.tree,dev.code.tree)
      assert.equal(test.evidence.exitCode,0)
      assert.ok(test.evidence.passed && test.evidence.reliable && !test.evidence.simulated)
      assert.equal(review.review.verdict,'pass')
      assert.equal(review.inputs.find(i=>i.kind==='patch').artifact,dev.artifact)
      assert.ok(review.inputs.some(i=>i.kind==='evidence'))
      assert.equal(dev.agent,'dsh')
      assert.equal(review.agent,'codex')
      const work=environmentRow(db,next.attempt('checks'+k).environment).resources.work
      const file=join(work,'order.mjs')
      // Only the exact trusted test helper may run in the controller.
      assert.deepEqual(readFileSync(file),readFileSync(new URL('../examples/m5-orders/'+names[k]+'/order.mjs',import.meta.url)))
      const {orderRequest}=await import(pathToFileURL(file))
      const request=orderRequest('A&B +7')
      assert.deepEqual(parseOrder(request.method,request.target),{status:200,orderId:'A&B +7'})
      console.log('✓',names[k],'dsh 实写 → node --test 退出 0 → Codex 回读审查 · 同版 Git 树',dev.code.tree)
    }
    const query=()=>perform(db,'progressQuery')
    assert.equal(query().counts.completed,1)
    next.act('accept',{report:digest})
    assert.equal(query().counts.completed,2)
    assert.equal(query().counts.work,2)
    assert.equal(query().counts.verify,0)
    assert.equal(query().counts.review,0)
    const result=perform(db,'progressReport',{share:true})
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE_|SELECTED_|REQUEST_|CHANGE_|backend|console|mobile|orderId|line_/)
    assert.equal(db.one('SELECT count(*) n FROM handoff_receipts').n,9)
    assert.equal(labels.length,17)
    for (const p of projects.values()) {
      assert.equal(git(p.root,'status','--porcelain'),'')
      assert.equal(readFileSync(join(p.root,'order.json'),'utf8'),p.source)
    }
    console.log('✓ 10 个步骤，9 条交接回执，2 次最终验收，来源目录不变。固定回环请求共',labels.length,'次。')
    console.log(labels.join(' → '))
  } catch (e) { throw problem || e }
  finally {
    await daemon?.close()
    db?.close()
    server.closeAllConnections()
    server.close()
  }
}
if (process.argv[2]==='--child') await child()
else parent()
