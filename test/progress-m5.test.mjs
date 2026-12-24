import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdirSync, renameSync, existsSync, readFileSync, symlinkSync } from 'node:fs'
import { fixture } from './fixture.mjs'
import { project } from './environment-fixture.mjs'
import { sample, conversation } from './progress-fixture.mjs'
import { perform } from '../src/app.mjs'
import { retry, feedback } from '../src/jobs.mjs'
import { Store } from '../src/store.mjs'
import { activityBuffer, finishRun, pruneActivities } from '../src/activity.mjs'
import { timeRange, localDate } from '../src/progress-time.mjs'

function setup(t) {
  const f=fixture(t)
  f.local('backend',{label:'订单服务',summary:'处理订单'})
  f.local('mobile',{label:'移动端'})
  f.local('console',{label:'运营后台'})
  const call=(a,d)=>perform(f.store,'progress'+a,d)
  return {...f,call,query:d=>call('Query',d)}
}

test('M5 冷启动不读目录、凭据或历史，外部观察仅表示活动，有界项目筛选',t=>{
  const {store,root,query,call}=setup(t)
  renameSync(join(root,'backend'),join(root,'elsewhere'))
  const before=store.version()
  const {projects,items}=query()
  assert.equal(projects.length,3)
  assert.equal(items.length,0)
  assert.ok(projects.every(p=>p.explanation.includes('暂无足够') && !p.tools.length && !p.last))
  assert.equal(query({scope:'recent'}).projectCount,0)
  assert.equal(call('Home').counts.work,0)
  assert.equal(store.version(),before)
  store.run("INSERT INTO sessions VALUES('PRIVATE_HISTORY',8,'idle','mobile',?)",Date.now())
  const p=query({scope:'recent'})
  assert.deepEqual(p.projects.map(s=>s.id),['mobile'])
  assert.equal(p.items[0].state,'activity')
  assert.equal(p.counts.work,0)
  assert.equal(p.counts.completed,0)
  assert.doesNotMatch(JSON.stringify(p),/PRIVATE_HISTORY/)
  assert.throws(()=>query({scope:'selected',spaces:[]}),/选择/)
  assert.throws(()=>query({scope:'selected',spaces:['missing']}),/项目/)
})

test('M5 日历边界、跨月和跨年、本周周一、非法输入',()=>{
  const at=+new Date(2025,0,1,12,30)
  const period=p=>timeRange({period:p},at)
  assert.equal(period('week').from,'2024-12-30')
  assert.equal(period('lastWeek').to,'2024-12-29')
  assert.equal(period('yesterday').end,period('today').start)
  assert.equal(period('seven').from,'2024-12-26')
  assert.equal(localDate(timeRange({period:'custom',from:'2024-02-29',to:'2024-03-01'}).end),'2024-03-02')
  for (const d of ['2024-13-01','2025-02-29','2025/01/01','']) assert.throws(()=>timeRange({period:'custom',from:d,to:d}))
  assert.throws(()=>timeRange({period:'custom',from:'2025-02-01',to:'2025-01-01'}))
  assert.throws(()=>period('__proto__'))
})

test('M5 中文统一入口只提议本机筛选或编辑计划，不产生任务、语义请求和执行',t=>{
  const {store,call,local}=setup(t)
  const before=store.version()
  const intent=prompt=>call('Intent',{prompt})
  for (const [text,kind,period,filter,scope] of [
    ['帮我看看最近几个项目的进展。','query','seven','all','recent'],
    ['上周有哪些事情已经完成，哪些还没有完成？','query','lastWeek','all'],
    ['我最近做了哪些修改还没有验证？','query','seven','verify'],
    ['今天我应该优先处理哪些事情？','query','today','suggestions'],
    ['帮我继续昨天没有完成的工作。','query','yesterday','open'],
    ['后端接口调整之后，移动端和运营后台是否需要同步修改？','contract','seven','all','selected'],
    ['帮我整理这几个项目的开发周报。','report','week','all'],
    ['请继续推进这个功能，安排开发、测试和独立审查。','delivery','seven','all'],
    ['帮我看看还有什么没有做完。','query','seven','open'],
    ['上周移动端和后台分别完成了什么？','query','lastWeek','completed','selected'],
    ['哪些任务测试失败了？','query','seven','testFailed'],
    ['我有哪些等待用户审批的任务？','query','seven','confirm'],
    ['还有哪些执行状态待核实？','query','seven','unverified'],
    ['有哪些改动还需要代码审查？','query','seven','review'],
    ['帮我整理今天的工作总结。','report','today','all'],
    ['2026年2月1日到2026年2月7日项目进展怎么样？','query','custom','all'],
  ]) {
    const plan=intent(text)
    assert.equal(plan?.type,kind,text)
    assert.equal(plan.options.period,period,text)
    assert.equal(plan.options.filter,filter,text)
    if (scope) assert.equal(plan.options.scope,scope,text)
  }
  assert.deepEqual(intent('上周移动端和后台分别完成了什么？').options.spaces.sort(),['console','mobile'])
  assert.ok(intent('帮我查看火星项目昨天完成了什么').clarify)
  assert.ok(intent('帮我整理这几个项目的开发周报。').clarify)
  assert.equal(intent('上周各项目的工作进展').clarify,'')
  assert.equal(intent('哪些工作失联了？').options.view,'current')
  assert.equal(intent('帮我排查测试失败的原因并修复'),null)
  assert.equal(intent('实现订单列表并运行测试'),null)
  assert.equal(intent('查看 README，定位超时原因'),null)
  assert.equal(intent('只读查看项目说明与当前实现，列出项目职责、可核对的进展和证据不足的事项。不要改动文件。'),null)
  assert.equal(store.version(),before)
  local('another',{label:'移动端'})
  assert.match(intent('移动端今天的进展怎么样？').clarify,/核对/)
  assert.ok(call('Intent',{space:'backend',prompt:'查看后台和后端进展'}).clarify)
})

test('M5 反馈、结果、程序退出与人工核对互不替代，旧记录不猜测日期，单独核对可撤回',t=>{
  const {store,call,query}=setup(t)
  const yesterday=timeRange({period:'yesterday'}).start+3300000
  const {id}=sample(store,'mobile','succeeded',{at:yesterday})
  feedback(store,id,'useful')
  assert.equal(query({period:'today'}).total,0)
  let p=query({period:'yesterday'})
  assert.equal(p.items[0].state,'returned')
  assert.ok(p.items[0].facts.some(f=>f.kind==='answer'))
  assert.ok(p.items[0].facts.some(f=>f.kind==='exit'))
  assert.ok(!p.items[0].facts.some(f=>/review|test|edit/.test(f.kind)))
  const proof=call('Confirm',{job:id})
  assert.throws(()=>call('Confirm',{job:id,decision:'accept',seal:'other'}))
  call('Confirm',{...proof,decision:'accept'})
  assert.equal(query({period:'today'}).counts.completed,1)
  p=query({period:'yesterday'})
  assert.equal(p.items[0].state,'completed')
  assert.equal(p.counts.completed,0)
  assert.ok(!p.items[0].facts.some(f=>f.kind==='checked'))
  assert.equal(store.job(id).feedback,'useful')
  store.run('DELETE FROM execution_runs WHERE job=?',id)
  assert.equal(call('Confirm',{job:id}).confirmed,true)
  assert.equal(query({period:'today'}).counts.completed,1)
  call('Confirm',{...proof,decision:'undo'})
  assert.equal(query({period:'today'}).counts.completed,0)
  store.run("UPDATE jobs SET result='new answer' WHERE id=?",id)
  assert.throws(()=>call('Confirm',{...proof,decision:'accept'}))
  const old=sample(store,'backend','succeeded',{legacy:true})
  assert.throws(()=>call('Confirm',{job:old.id}))
  assert.equal(query({period:'today'}).items[0].facts.some(f=>f.kind==='exit'),false)
  const demo=sample(store,'console','succeeded',{simulated:true})
  assert.throws(()=>call('Confirm',{job:demo.id}))
  assert.equal(query({spaces:['console']}).items[0].facts.some(f=>f.kind==='exit'),false)
})

test('M5 清理活动窗口后仍能找到普通任务和早期轮次的变更提示，不保留事件正文或模拟结果',t=>{
  const {store,query}=setup(t)
  const talk=conversation(store,'mobile')
  const first=talk.turn('succeeded')
  talk.turn('succeeded')
  const ordinary=sample(store,'backend')
  const fake=sample(store,'console','succeeded',{simulated:true})
  for (const j of [first,ordinary,fake]) {
    store.run("UPDATE execution_runs SET status='running',finished=NULL WHERE run_id=?",j.run)
    const buf=activityBuffer(store,j.run)
    buf.push({type:'file_changed',metadata:{action:'edit',path:'PRIVATE_CHANGED_FILE.js'}})
    store.tx(buf.close())
    finishRun(store,j.id,'succeeded',Date.now())
  }
  const open=()=>query({view:'current',filter:'verify'}).items
  assert.equal(open().length,2)
  assert.ok(open().every(i=>i.facts.some(f=>f.kind==='edit' && f.seq===1)))
  pruneActivities(store,Date.now()+32*86400000)
  assert.equal(store.one('SELECT count(*) n FROM execution_events').n,0)
  const hints=store.many('SELECT * FROM progress_edits')
  assert.equal(hints.length,2)
  assert.deepEqual(Object.keys(hints[0]),['job','reported'])
  assert.equal(open().length,2)
  assert.equal(query({filter:'verify'}).total,2)
  assert.ok(open().every(i=>i.facts.some(f=>f.kind==='edit' && !f.seq && /保留期/.test(f.text))))
  const ref=open().find(i=>i.kind==='session').facts.find(f=>f.kind==='edit')
  assert.equal(ref.position,1)
  assert.equal(ref.job,first.id)
  assert.doesNotMatch(JSON.stringify(open()),/PRIVATE_CHANGED_FILE/)
})

test('M5 进程失联、阻塞、事件及建议，跨周待办和仅昨天的交集，隐藏、延后、置顶与恢复',t=>{
  const {store,call,query}=setup(t)
  const at=timeRange({period:'lastWeek'}).start
  const blocked=sample(store,'console','failed',{at})
  const yesterday=timeRange({period:'yesterday'}).end-1000
  const draft=sample(store,'backend','proposed',{at:yesterday})
  sample(store,'mobile','unverified')
  sample(store,'backend','succeeded',{events:[{type:'file_changed',action:'edit',path:'PRIVATE_PATH'},{action:'test'}]})
  const current={view:'current',filter:'suggestions'}
  let list=query(current)
  assert.equal(list.total,4)
  assert.equal(list.items[0].state,'unverified')
  assert.equal(list.counts.verify,1)
  assert.equal(list.counts.completed,0)
  assert.equal(list.counts.review,1)
  assert.doesNotMatch(JSON.stringify(list),/PRIVATE_PATH/)
  assert.ok(list.items.find(i=>i.state==='verify').facts.some(f=>f.kind==='toolTest'))
  assert.deepEqual(query({period:'yesterday',filter:'open'}).items.map(i=>i.job),[draft.id])
  assert.equal(query({period:'today'}).items.some(i=>i.job===blocked.id),false)
  const choice=(i,decision)=>call('Choice',{options:current,key:i.key,condition:i.condition,decision})
  const task=list.items.find(i=>i.job===draft.id)
  choice(task,'pin')
  assert.equal(query(current).items[0].job,draft.id)
  for (const action of ['dismiss','later','never']) {
    choice(task,action)
    assert.equal(query(current).total,3)
    const hidden=query({...current,filter:'hidden'})
    assert.equal(hidden.total,1)
    assert.equal(!!hidden.items[0].until,action!=='never')
    choice(task,'restore')
  }
  choice(task,'never')
  const second=new Store(store.home)
  try { assert.equal(perform(second,'progressQuery',current).total,3) } finally { second.close() }
  store.run("UPDATE jobs SET status='cancelled' WHERE id=?",draft.id)
  assert.throws(()=>choice(task,'restore'))
  assert.equal(query({...current,filter:'hidden'}).total,0)
})

test('M5 重试链只计当前工作，追问保留，游标跨越常规列表上限，记录变更可见',t=>{
  const {store,query}=setup(t)
  const {id}=sample(store,'backend','failed')
  const first=retry(store,id)
  store.run("UPDATE jobs SET status='failed' WHERE id=?",first.id)
  const last=retry(store,first.id)
  const p=query()
  assert.equal(p.total,1)
  assert.equal(p.items[0].attempts,3)
  assert.equal(p.items[0].job,last.id)
  const {id:child}=sample(store,'backend','proposed',{parent:id})
  store.run("INSERT INTO job_routes(job,recommendation) VALUES(?,?)",child,'{"kind":"followup"}')
  assert.equal(query().total,2)
  store.tx(()=>{ for (let i=0;i<250;i++) sample(store,'mobile','succeeded',{prompt:'任务 '+i,legacy:true}) })
  const all=new Set()
  let cursor
  do {
    const r=query({limit:17,cursor})
    for (const i of r.items) { assert.ok(!all.has(i.key)); all.add(i.key) }
    cursor=r.next
  } while (cursor)
  assert.equal(all.size,252)
  assert.equal(query({search:'任务 249'}).total,1)
  assert.equal(query({scope:'selected',spaces:['backend']}).total,2)
  assert.equal(query({sort:'oldest'}).items[0].spaces[0],'backend')
})

test('M5 轮次归并、审批时效与离线保护，不传出正文或原生 ID',t=>{
  const {store,query,call}=setup(t)
  const s=conversation(store,'mobile')
  const first=s.turn('succeeded',{at:timeRange({period:'yesterday'}).start})
  const j=s.turn('running')
  store.run(`INSERT INTO session_requests(id,turn,run_id,native_request,kind,detail,created,expires,status,delivery)
    VALUES('q',?,?,'NATIVE_REQUEST','input','PRIVATE_QUESTION',?,?,'pending','pending')`,j.tid,j.run,Date.now(),Date.now()+59000)
  let q=query()
  assert.equal(q.total,1)
  assert.equal(q.items[0].state,'confirm')
  assert.equal(q.items[0].position,2)
  assert.equal(q.items[0].job,j.id)
  assert.ok(q.items[0].facts.some(f=>f.position===1 && f.job===first.id))
  assert.doesNotMatch(JSON.stringify(q),/PRIVATE_|NATIVE_REQUEST/)
  assert.throws(()=>call('Confirm',{job:first.id}))
  store.run("UPDATE session_requests SET expires=1 WHERE id='q'")
  assert.equal(query().items[0].state,'running')
  store.run('UPDATE managed_sessions SET offline=1 WHERE id=?',s.id)
  assert.equal(query().items[0].state,'unverified')
})

test('M5 本机报告和分享白名单，绝不加入未选项目、知识正文或凭据',t=>{
  const {store,call,note,query}=setup(t)
  sample(store,'mobile','succeeded',{prompt:'PRIVATE_MOBILE /Users/example foo token=abc12345'})
  sample(store,'console','failed',{prompt:'PRIVATE_CONSOLE'})
  note('mobile','PRIVATE_KNOWLEDGE','knowledge')
  note('personal','PRIVATE_NOTE')
  const args={scope:'selected',spaces:['mobile'],period:'today'}
  const local=call('Report',args)
  assert.deepEqual(local.scopeIds,['mobile'])
  assert.match(local.markdown,/PRIVATE\\?_MOBILE/)
  assert.doesNotMatch(JSON.stringify(local),/PRIVATE_CONSOLE|PRIVATE_NOTE|PRIVATE_KNOWLEDGE|abc12345/)
  assert.equal(query(args).counts.work,1)
  const before=store.version()
  const safe=call('Report',{...args,share:true})
  assert.equal(safe.sources.length,0)
  assert.doesNotMatch(JSON.stringify(safe),/PRIVATE|abc12345|mobile|console|移动端|Users|codex|任务 #/)
  assert.equal(store.version(),before)
  const recent=call('Report',{scope:'recent'})
  sample(store,'backend','failed')
  const rechecked=call('Report',{scope:'selected',spaces:recent.scopeIds,share:true})
  assert.equal(rechecked.projectCount,2)
  assert.equal(rechecked.count,2)
  assert.equal('scopeIds' in rechecked,false)
  const pinned=call('Report',{spaces:['mobile','backend','console'],share:true})
  assert.match(pinned.markdown,/项目 1 · 任务 \d+ · 结果待核对/)
})

test('M5 单次 Git 授权，真实提交、工作区、敏感路径与未知发布，拒绝换目录和外部程序',async t=>{
  const {store,source,write,run,first}=project(t)
  const preview=()=>perform(store,'progressGitPreview',{space:'api'})
  const inspect=p=>perform(store,'progressGitInspect',{...p,confirmed:true})
  write('login.js','changed\n')
  write('新文件.txt','text\n')
  write('.env.local','LOCAL_PRIVATE=1\n')
  const index=readFileSync(join(source,'.git/index'))
  const before=store.version()
  const p=preview()
  await assert.rejects(inspect({...p,space:'mobile'}))
  const visible=await inspect(p)
  assert.equal(visible.commits[0].hash,first)
  assert.equal(visible.counts.untracked,2)
  assert.equal(visible.counts.unstaged,1)
  assert.match(visible.release,/未知/)
  assert.doesNotMatch(JSON.stringify(visible),/\\.env|LOCAL_PRIVATE/)
  assert.deepEqual(readFileSync(join(source,'.git/index')),index)
  assert.equal(store.version(),before)
  await assert.rejects(inspect(p),/一次性/)
  run('config','filter.local.clean','touch invoked')
  write('.gitattributes','* filter=local\n')
  await assert.rejects(inspect(preview()),/过滤|配置/)
  assert.equal(existsSync(join(source,'invoked')),false)
  run('config','--unset','filter.local.clean')
  run('config','include.path','../hidden')
  await assert.rejects(inspect(preview()),/配置/)
  const moved=preview()
  renameSync(source,source+'-old')
  mkdirSync(source)
  await assert.rejects(inspect(moved),/变化/)
  symlinkSync(join(source+'-old','.git'),join(source,'.git'))
  await assert.rejects(inspect(preview()),/普通/)
})
