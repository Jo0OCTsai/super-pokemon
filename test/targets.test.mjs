import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { once } from 'node:events'
import { asV4, fixture } from './fixture.mjs'
import { Store, acquire } from '../src/store.mjs'
import { findSpace, saveSpace } from '../src/spaces.mjs'
import { saveConfig } from '../src/settings.mjs'
import { Workers } from '../src/execution.mjs'
import { perform } from '../src/app.mjs'
import { approve, authorizedPlan, beginDispatch, cancel, claim, recover, retry, settle, submit } from '../src/jobs.mjs'
import { contextFor, noteDir, syncVault, workspaceIndex } from '../src/memory.mjs'
import { executionMonitor } from '../src/monitor.mjs'
import { command } from '../src/plugin.mjs'

const queue = (store, space) => approve(store, submit(store, { space, prompt:'检查' + space }).id)
const id1 = 'a'.repeat(64), id2 = 'b'.repeat(64)
const complete = (store, id) => settle(store,id,'succeeded','核对完成')

test('同目录跨节点与容器独立，节点上同一容器的父子路径互斥', t => {
  const { store, local } = fixture(t)
  store.config.parallel = 8
  const { root } = local()
  const cases = [
    ['api', '', '', 'local'],
    ['host', 'me@dev', '', 'ssh'],
    ['docker', '', 'dev', 'docker'],
    ['both', 'me@dev', 'dev', 'ssh-docker'],
    ['peer', 'me@dev', 'other', 'ssh-docker'],
    ['other', 'build', 'dev', 'ssh-docker'],
  ]
  for (const [id,ssh,container,kind] of cases) {
    const s = id === 'api' ? store.space(id) : saveSpace(store,{ id,ssh,container,root })
    assert.equal(s.kind, kind)
    assert.equal(s.node, ssh ? 'ssh:' + ssh : 'local')
    assert.equal(s.transport, ssh ? 'ssh' : 'local')
    assert.equal(s.runtime, container ? 'docker' : 'host')
    const job = queue(store, id)
    const plan = JSON.parse(job.plan)
    assert.equal(plan.ssh, ssh)
    assert.equal(plan.container, container)
    assert.equal(plan.agent, 'codex')
    assert.equal(claim(store).id, job.id)
  }
  saveSpace(store,{ id:'child',ssh:'me@dev',container:'dev',root:join(root,'sub') })
  const wait = queue(store,'child')
  assert.equal(claim(store), undefined)
  assert.deepEqual(executionMonitor(store).queued[0].reasons.filter(r=>r.job).map(r=>r.job),[4])
  complete(store,4)
  assert.equal(claim(store).id,wait.id)
  assert.throws(()=>saveSpace(store,{id:'dup',root,ssh:'me@dev',container:'dev'}),/登记/)
})

test('本机目录按卷实际大小写规则互斥，旧登记拼写不绕过挂载占用', t=>{
  const {root,store,local}=fixture(t)
  const project=join(root,'Project'), alternate=join(root,'project')
  local('project',{root:project,resource:'repo'})
  const alias=existsSync(alternate)
  local('sub',{root:join(alternate,'src')})
  // The earlier registration code retained the caller's spelling.
  store.run("UPDATE spaces SET root=? WHERE id='sub'",join(alternate,'src'))
  assert.equal(findSpace(store,join(alternate,'src')).id,'sub')
  if (alias) {
    assert.equal(findSpace(store,join(project,'src')).id,'sub')
    assert.throws(()=>saveSpace(store,{id:'copy',root:join(project,'src')}),/已.*登记/)
  }
  const a=queue(store,'project'), b=queue(store,'sub')
  assert.equal(claim(store).id,a.id)
  const holds=executionMonitor(store).queued[0].reasons.some(r=>r.job===a.id)
  assert.equal(holds,alias)
  if (alias) {
    assert.equal(claim(store),undefined)
    complete(store,a.id)
  }
  assert.equal(claim(store).id,b.id)
})

test('共享挂载覆盖子目录和 SSH 别名，不可通过编辑、重试或外部工具绕过待核实', t => {
  const { store, local } = fixture(t)
  const resource = 'team.api-01'
  const parent = local('mac', { resource })
  local('nested', { root:join(parent.root,'pkg') })
  saveSpace(store,{ id:'box',root:'/workspace',container:'dev',resource })
  saveSpace(store,{ id:'alias',root:'/srv/api',ssh:'build',resource })
  saveSpace(store,{ id:'ssh',root:'/srv/api',ssh:'dev',resource })
  local('other')
  const old = queue(store,'nested')
  complete(store,claim(store).id)
  const a = queue(store,'ssh')
  const b = queue(store,'nested'), c = queue(store,'alias')
  queue(store,'box')
  claim(store)
  const reasons = () => executionMonitor(store).queued.map(r=>r.reasons.find(x=>x.job))
  assert.ok(reasons().every(x=>x.code === 'resource' && x.job === a.id))
  assert.equal(claim(store), undefined)
  assert.equal(beginDispatch(store,store.job(a.id),[]), true)
  settle(store,a.id,'failed','','断线')
  assert.ok(reasons().every(x=>x.code === 'unverified' && x.job === a.id))
  assert.throws(()=>saveSpace(store,{ id:'mac',resource:'' },true), /核实/)
  assert.throws(()=>saveSpace(store,{ id:'other',resource },true), /核实/)
  assert.throws(()=>retry(store,old.id), /核实/)
  assert.doesNotMatch(command(store,{ rawInput:'verify '+a.id+' --stopped' }).text,/verify/)
  assert.equal(store.job(a.id).status,'unverified')
  assert.equal(claim(store), undefined)
  assert.equal(store.job(c.id).status,'queued')
  perform(store,'verify',{ id:a.id,stopped:true })
  assert.equal(claim(store).id,b.id)
  assert.equal(claim(store),undefined)
})

test('整仓与单独映射的子目录在另一端也互斥，普通公共父目录不会合并无关挂载', t => {
  const { store, local } = fixture(t)
  const base=local('base')
  local('repo',{root:join(base.root,'repo'),resource:'repository'})
  local('pkg',{root:join(base.root,'repo/pkg'),resource:'module'})
  local('unrelated',{root:join(base.root,'sibling'),resource:'assets'})
  saveSpace(store,{id:'whole',ssh:'dev',root:'/build',resource:'repository'})
  saveSpace(store,{id:'part',container:'build',root:'/work',resource:'module'})
  saveSpace(store,{id:'other',ssh:'dev',root:'/images',resource:'assets'})
  const a=queue(store,'whole'), b=queue(store,'part'), c=queue(store,'other')
  assert.equal(claim(store).id,a.id)
  assert.equal(claim(store).id,c.id)
  settle(store,a.id,'failed','','连接中断')
  const {reasons}=executionMonitor(store).queued[0]
  assert.ok(reasons.some(r=>r.code==='unverified' && r.job===a.id && r.resource==='module'))
  assert.equal(claim(store),undefined)
  assert.throws(()=>saveSpace(store,{id:'pkg',resource:''},true),/核实/)
  perform(store,'verify',{id:a.id,stopped:true})
  assert.equal(claim(store).id,b.id)
})

test('同节点已登记的容器名与 ID 关系覆盖其他挂载入口，跨节点和兄弟目录仍可并行', t => {
  const { store, local } = fixture(t)
  store.config.parallel = 4
  local('host',{ resource:'project' })
  saveSpace(store,{ id:'mount', ssh:'dev', container:'box', root:'/work', resource:'project' })
  // Another directory is already pinned. The mount itself has never run.
  saveSpace(store,{ id:'pin', ssh:'dev', container:'box', containerId:id1, root:'/tools' })
  saveSpace(store,{ id:'child', ssh:'dev', container:id1, root:'/work/pkg' })
  saveSpace(store,{ id:'sibling', ssh:'dev', container:id1, root:'/work-other' })
  saveSpace(store,{ id:'away', ssh:'other', container:id1, root:'/work/pkg' })
  const a=queue(store,'host'), b=queue(store,'child')
  const c=queue(store,'sibling'), d=queue(store,'away')
  assert.equal(claim(store).id,a.id)
  const blocked=executionMonitor(store).queued.find(row=>row.id===b.id)
  assert.ok(blocked.reasons.some(r=>r.code==='resource' && r.job===a.id && r.resource==='project'))
  assert.throws(()=>saveSpace(store,{id:'child',mode:'work'},true),/占用/)
  assert.equal(claim(store).id,c.id)
  assert.equal(claim(store).id,d.id)
  assert.equal(claim(store),undefined)
  complete(store,a.id)
  assert.equal(claim(store).id,b.id)
})

test('实际容器 ID 揭示间接共享挂载时在许可前停止，不能通过另一别名绕过待核实', t => {
  const { store } = fixture(t)
  saveSpace(store,{id:'remote',ssh:'dev',root:'/project',resource:'repo'})
  saveSpace(store,{id:'mount',container:'devbox',root:'/work',resource:'repo'})
  saveSpace(store,{id:'tools',container:'devbox',containerId:id1,root:'/tools'})
  saveSpace(store,{id:'alias',container:'another',root:'/work/sub'})
  const previous=queue(store,'alias')
  complete(store,claim(store).id)
  const a=queue(store,'remote'), b=queue(store,'alias')
  assert.equal(claim(store).id,a.id)
  assert.ok(beginDispatch(store,store.job(a.id),[]))
  settle(store,a.id,'failed','','断开')
  const active=claim(store)
  assert.equal(active.id,b.id)
  assert.equal(beginDispatch(store,active,[],id1),false)
  assert.equal(store.job(b.id).status,'proposed')
  assert.equal(store.space('alias').containerId,id1)
  assert.throws(()=>retry(store,previous.id),/核实/)
  assert.throws(()=>saveSpace(store,{id:'alias',resource:'other'},true),/核实/)
  approve(store,b.id)
  assert.equal(claim(store),undefined)
  perform(store,'verify',{id:a.id,stopped:true})
  assert.equal(claim(store).id,b.id)
})

test('保留失联任务原授权的挂载关系，登记记录漂移也不能解除嵌套资源', t => {
  const { store } = fixture(t)
  saveSpace(store,{id:'a',ssh:'dev',root:'/repo',resource:'all'})
  saveSpace(store,{id:'sub',ssh:'dev',root:'/repo/src',resource:'src'})
  saveSpace(store,{id:'mirror',container:'box',root:'/work',resource:'src'})
  const a=queue(store,'a'), b=queue(store,'mirror')
  const active=claim(store)
  assert.ok(beginDispatch(store,active,[]))
  store.run("UPDATE spaces SET ssh='new',root='/new',resource='' WHERE id='a'")
  recover(store)
  assert.equal(store.job(a.id).status,'unverified')
  assert.equal(claim(store),undefined)
  assert.ok(executionMonitor(store).queued.find(q=>q.id===b.id).reasons.some(r=>r.job===a.id))
})

test('快照绑定 SSH、容器、资源和权限，领取和实际交付前都拒绝变化', t => {
  const { store } = fixture(t)
  const original = { id:'api',root:'/work',ssh:'dev',container:'code',resource:'api',containerId:id1 }
  saveSpace(store, original)
  const data = { space:'api',agent:'pi',prompt:'格式化' }
  const { stamp } = perform(store,'context',data)
  saveSpace(store,{ id:'api',resource:'frontend' },true)
  assert.throws(()=>perform(store,'dispatch',{ ...data,stamp }), /预览/)
  for (const [field, value] of Object.entries({ ssh:'other', container:'new', containerId:id2, root:'/new',
    resource:'shared', mode:'work', personal:1, policy:'vault', summary:'其他项目' })) {
    const current = store.space('api')
    const job = queue(store,'api')
    store.run('UPDATE spaces SET '+field+'=? WHERE id=?',value,'api')
    assert.equal(claim(store),undefined)
    assert.equal(store.job(job.id).status,'proposed',field)
    assert.equal(perform(store,'job',{ id:job.id }).route.reviews,1)
    store.run('UPDATE spaces SET '+field+'=? WHERE id=?',field==='personal'?Number(current[field]):current[field],'api')
  }
  const j = queue(store,'api')
  const active = claim(store)
  store.config.agents.codex = { bin:'new', args:[] }
  assert.equal(beginDispatch(store, active, []),false)
  assert.equal(store.job(j.id).status,'proposed')
  assert.equal(executionMonitor(store).unverified.length,0)
  assert.equal(store.job(j.id).inputs,'[]')
})

test('新授权仅保留摘录指纹，正文或实际资料在排队、连接期间变化时退回确认', t => {
  const { store, note } = fixture(t)
  saveSpace(store,{id:'dev',root:'/work',ssh:'remote',personal:true})
  const n = note('personal','原先批准的个人偏好')
  const job = queue(store,'dev')
  assert.doesNotMatch(job.plan,/个人偏好|检查dev/)
  note('dev','新增的项目笔记')
  assert.equal(claim(store),undefined)
  assert.equal(store.job(job.id).status,'proposed')
  approve(store,job.id)
  store.run('UPDATE jobs SET prompt=? WHERE id=?','被改写的任务',job.id)
  assert.equal(claim(store),undefined)
  assert.equal(store.job(job.id).status,'proposed')
  assert.equal(store.job(job.id).plan,null)
  assert.equal(workspaceIndex(store)[0].recent[0].title,null)
  syncVault(store)
  assert.doesNotMatch(readFileSync(join(noteDir(store,'dev'),'概览.md'),'utf8'),/被改写的任务/)
  approve(store,job.id)
  const active = claim(store)
  store.run("UPDATE notes SET status='archived' WHERE id=?",n.id)
  assert.equal(beginDispatch(store,active,[]),false)
  assert.equal(store.job(job.id).status,'proposed')
  assert.equal(store.one('SELECT hits FROM notes WHERE id=?',n.id).hits,0)
})

test('按完整容器 ID 授权时，派发事务也禁止绑定其他 ID', t=>{
  const {store}=fixture(t)
  saveSpace(store,{id:'dev',container:id1,root:'/work'})
  const job=queue(store,'dev')
  assert.equal(beginDispatch(store,claim(store),[]),false)
  assert.equal(store.job(job.id).status,'proposed')
  assert.match(store.job(job.id).reason,/未核对容器身份/)
  approve(store,job.id)
  assert.equal(beginDispatch(store,claim(store),[],id2),false)
  assert.equal(store.space('dev').containerId,'')
  assert.equal(store.job(job.id).status,'proposed')
  assert.equal(perform(store,'job',{id:job.id}).dispatch,null)
  approve(store,job.id)
  assert.equal(beginDispatch(store,claim(store),[],id1),true)
  assert.equal(store.space('dev').containerId,id1)
})

test('已有任务省略正文时只能使用原任务的预览，空白或截断的预览不产生授权', t=>{
  const {store}=fixture(t)
  saveSpace(store,{id:'dev',ssh:'host',root:'/project'})
  const job=submit(store,{space:'dev',prompt:'修改索引'})
  const data={id:job.id,space:'dev'}
  const preview=prompt=>perform(store,'context',{...data,prompt})
  const blank=preview('')
  const original=preview(job.prompt)
  assert.throws(()=>perform(store,'dispatch',{...data,stamp:blank.stamp}),/预览/)
  assert.equal(store.job(job.id).status,'proposed')
  assert.throws(()=>preview('字'.repeat(6001)),/长度|6000/)
  assert.equal(preview(undefined).stamp,original.stamp)
  assert.equal(perform(store,'dispatch',{...data,stamp:original.stamp}).prompt,job.prompt)
})

test('工作台的状态变更回复不携带原始授权快照和自定义程序参数', t=>{
  const {store}=fixture(t)
  saveConfig(store,{agents:{check:{bin:'check',args:['private-argument']}}})
  saveSpace(store,{id:'dev',ssh:'host',root:'/project',agent:'check'})
  const data={space:'dev',prompt:'核对信息'}
  const preview=perform(store,'context',data)
  const job=perform(store,'dispatch',{...data,stamp:preview.stamp})
  assert.match(store.job(job.id).plan,/private-argument/)
  const cancelled=perform(store,'cancel',{id:job.id})
  assert.equal(cancelled.status,'cancelled')
  const a=queue(store,'dev')
  assert.ok(beginDispatch(store,claim(store),[]))
  recover(store)
  const released=perform(store,'verify',{id:a.id,stopped:true})
  for(const entry of [preview,job,cancelled,released,perform(store,'job',{id:a.id})]) {
    assert.equal(Object.hasOwn(entry,'plan'),false)
    assert.doesNotMatch(JSON.stringify(entry),/private-argument/)
  }
})

test('与领取时不一致的适配器、权限和环境在预检之前即被拦截',async t=>{
  const {store}=fixture(t)
  saveSpace(store,{id:'dev',ssh:'host',root:'/project'})
  for(const change of ['override','mode','ssh','summary']) {
    const a=queue(store,'dev')
    const active=claim(store)
    const space=store.space('dev')
    if (change==='override') store.config.agents.codex={bin:'changed',args:[]}
    else store.run('UPDATE spaces SET '+change+'=? WHERE id=?',change==='mode'?'work':'changed','dev')
    // A second change may restore the approved state before stdin is opened.
    const restore=()=>{
      delete store.config.agents.codex
      store.run('UPDATE spaces SET mode=?,ssh=?,summary=? WHERE id=?',space.mode,space.ssh,space.summary,'dev')
    }
    const read=store.requireSpace.bind(store)
    const hook=t.mock.method(store,'requireSpace',id=>{
      const value=read(id)
      if (change!=='override') restore()
      return value
    },{times:1})
    let sent=false
    const workers=new Workers(store,async()=>{sent=true;return '错误的执行目标'})
    await workers.work(active,new AbortController().signal)
    hook.mock.restore()
    restore()
    assert.equal(sent,false,change)
    assert.equal(store.job(a.id).status,'proposed',change)
    assert.equal(perform(store,'job',{id:a.id}).dispatch,null)
  }
})

test('运行中的 Agent 无权代替本机用户批准任务', t=>{
  const {store,local}=fixture(t)
  local()
  const job=submit(store,{space:'api',prompt:'需要本机确认'})
  const old=process.env.SUPER_POKEMON_WORKER
  t.after(()=>{ if(old===undefined) delete process.env.SUPER_POKEMON_WORKER; else process.env.SUPER_POKEMON_WORKER=old })
  process.env.SUPER_POKEMON_WORKER='1'
  assert.throws(()=>approve(store,job.id),/无权/)
  assert.equal(store.job(job.id).status,'proposed')
  assert.equal(claim(store),undefined)
})

test('两项任务在领取后才发现容器别名或嵌套挂载，只有一项可得到输入', t => {
  const { store } = fixture(t)
  saveSpace(store,{id:'named',container:'dev',root:'/work'})
  saveSpace(store,{id:'other',container:'alias',root:'/work/pkg'})
  saveSpace(store,{id:'host',ssh:'dev',root:'/home/project',resource:'repo'})
  const a=queue(store,'named'), b=queue(store,'other'), c=queue(store,'host')
  assert.equal(claim(store).id,a.id)
  assert.equal(claim(store).id,b.id)
  assert.equal(beginDispatch(store,store.job(a.id),[],id1),true)
  assert.equal(beginDispatch(store,store.job(b.id),[],id1),false)
  assert.equal(store.job(b.id).status,'proposed')
  assert.equal(claim(store).id,c.id)
  saveSpace(store,{id:'mount',container:'dev',root:'/work/nested',resource:'repo'})
  assert.equal(beginDispatch(store,store.job(c.id),[]),false)
  assert.equal(store.job(c.id).status,'proposed')
  assert.equal(store.one('SELECT count(*) AS n FROM job_dispatch WHERE dispatched IS NOT NULL').n,1)
})

test('拒绝选项注入、冲突坐标、控制符和不明确路径，保留有效标点', t => {
  const { store } = fixture(t)
  const remote = { id:'tool', root:"/工程/子 目录'名",ssh:'me@dev',container:'api' }
  for (const patch of [
    {ssh:'-oProxyCommand=x'}, {ssh:'me\n@dev'}, {ssh:'@host'}, {ssh:'x;pwd'},
    {container:'--user'}, {container:'x y'}, {container:'../dev'}, {container:'dev\n'},
    {containerId:'abc'}, {containerId:id1+'0'}, {container:id1,containerId:id2},
    {resource:'../a'}, {resource:'a\nb'}, {resource:'x'.repeat(65)},
    {kind:'local'}, {target:'ambiguous'}, {transport:'local'}, {runtime:'host'}, {node:'local'},
    ...['/','//','/a/..','/a/../ok','/a\nhi','/a\u202e','/a\0','../a','work',''].map(root=>({root})),
  ]) assert.throws(()=>saveSpace(store,{ ...remote,...patch }), JSON.stringify(patch))
  assert.equal(saveSpace(store,remote).root,remote.root)
  assert.throws(()=>saveSpace(store,{id:'tool',ssh:'another'},true),/变更/)
  assert.throws(()=>saveSpace(store,{id:'tool',container:'another'},true),/变更/)
})

test('按名登记的旧容器可在空闲时预填完整 ID，绑定后不能清除或替换', t => {
  const { store } = fixture(t)
  saveSpace(store,{id:'dev',kind:'docker',target:'workspace',root:'/work'})
  const data={space:'dev',prompt:'检查环境'}
  const preview=perform(store,'context',data)
  const queued=queue(store,'dev')
  const pin=containerId=>saveSpace(store,{id:'dev',containerId},true)
  assert.throws(()=>pin(id1),/排队/)
  cancel(store,queued.id)
  assert.equal(pin(id1).containerId,id1)
  assert.throws(()=>perform(store,'dispatch',{...data,stamp:preview.stamp}),/预览/)
  assert.throws(()=>pin(''),/目标变更/)
  assert.throws(()=>pin(id2),/目标变更/)
  assert.equal(saveSpace(store,{id:'dev',mode:'work'},true).containerId,id1)
})

// Recreate the exact v2 spaces layout, single_writer predicate and serialized
// approvals on a populated store. The other tables are unchanged in v3.
function asV2(store) {
  asV4(store)
  for (const j of store.many('SELECT * FROM jobs WHERE plan IS NOT NULL')) {
    const { kind, target, root, mode, agent, personal, policy, refs, vault, summary, override } = JSON.parse(j.plan)
    store.run('UPDATE jobs SET plan=? WHERE id=?', JSON.stringify({
      kind,target,root,mode,agent,personal,policy,refs,vault,summary,override,
    }),j.id)
  }
  store.db.exec(`
    PRAGMA foreign_keys=OFF;
    CREATE TABLE spaces_old (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL, root TEXT NOT NULL, target TEXT NOT NULL,
      agent TEXT NOT NULL, policy TEXT NOT NULL, mode TEXT NOT NULL, personal INTEGER NOT NULL,
      summary TEXT NOT NULL, refs TEXT NOT NULL, keywords TEXT NOT NULL, touched INTEGER NOT NULL,
      UNIQUE(kind,target,root)
    );
    INSERT INTO spaces_old SELECT id,label,CASE WHEN ssh<>'' THEN 'ssh' WHEN container<>'' THEN 'docker'
      ELSE 'local' END,root,ssh||container,agent,policy,mode,personal,summary,refs,keywords,touched FROM spaces;
    DROP TABLE spaces;
    ALTER TABLE spaces_old RENAME TO spaces;
    DROP TRIGGER IF EXISTS require_dispatch_release;
    DROP TABLE execution_events;
    DROP TABLE execution_runs;
    DROP TABLE job_dispatch;
    DROP INDEX single_writer;
    CREATE UNIQUE INDEX single_writer ON jobs(space) WHERE status='running';
    PRAGMA user_version=2;
    PRAGMA foreign_keys=ON;
  `)
}

test('v2 升级与重复打开保留历史、关联、授权和有效队列，旧后台占锁时不改库', t => {
  const { store, home, local, note } = fixture(t)
  const mac = local('mac',{ personal:true, agent:'pi' })
  saveSpace(store,{ id:'box', kind:'docker',target:'api',root:'/code' })
  saveSpace(store,{ id:'host', kind:'ssh',target:'me@server',root:'/code',personal:true,refs:['DESIGN.md'] })
  const n = note('host','保留记忆')
  const old = queue(store,'mac')
  complete(store,claim(store).id)
  const lost = queue(store,'host')
  claim(store)
  const cancelled = cancel(store,lost.id)
  const wait = queue(store,'host'), safe = queue(store,'mac'), bad = queue(store,'box')
  asV2(store)
  store.run("UPDATE jobs SET plan='{}' WHERE id=?",bad.id)
  const lock = acquire(store)
  try {
    assert.throws(()=>new Store(home),/停止旧版/)
    assert.equal(store.one('PRAGMA user_version').user_version,2)
    assert.ok(store.one("SELECT kind FROM spaces WHERE kind='docker'"))
  } finally { lock() }
  const migrated = new Store(home)
  const other = new Store(home)
  try {
    assert.equal(other.one('PRAGMA user_version').user_version,5)
    assert.equal(other.one('PRAGMA foreign_keys').foreign_keys,1)
    assert.equal(other.one('PRAGMA foreign_key_check'),undefined)
    assert.equal(other.one('PRAGMA integrity_check').integrity_check,'ok')
    assert.match(other.one("SELECT sql FROM sqlite_schema WHERE name='single_writer'").sql,/unverified/)
    assert.deepEqual(other.space('mac'),mac)
    assert.deepEqual(other.space('host').refs,['DESIGN.md'])
    assert.equal(other.space('host').personal,true)
    assert.equal(other.space('host').ssh,'me@server')
    assert.equal(other.space('box').container,'api')
    assert.equal(other.one('SELECT body FROM notes WHERE id=?',n.id).body,'保留记忆')
    assert.equal(other.job(old.id).result,'核对完成')
    assert.equal(perform(other,'job',{id:old.id}).route.initial.agent,'pi')
    // A v2 process may have opened the file before migration and only now
    // obtained the daemon lock. Its startup recovery lacks release evidence.
    assert.throws(()=>store.run("UPDATE jobs SET status='interrupted' WHERE id=?",lost.id),/占用/)
    assert.throws(()=>store.many("SELECT s.kind,s.root,s.target FROM spaces s JOIN jobs j ON j.space=s.id WHERE j.status='running'"),/column/)
    recover(migrated)
    recover(other)
    assert.equal(migrated.job(lost.id).status,'unverified')
    assert.throws(()=>store.run("UPDATE jobs SET status='cancelled' WHERE id=?",lost.id),/占用/)
    assert.equal(perform(other,'job',{id:lost.id}).dispatch.cancelRequested,cancelled.updated)
    assert.throws(()=>other.run("UPDATE jobs SET status='running' WHERE id=?",wait.id),/UNIQUE/)
    assert.equal(claim(other).id,safe.id)
    assert.equal(claim(migrated),undefined)
    assert.equal(other.job(bad.id).status,'proposed')
    assert.equal(perform(migrated,'verify',{id:lost.id,stopped:true}).status,'cancelled')
    assert.equal(claim(other).id,wait.id)
    assert.equal(other.job(wait.id).agent,'codex')
  } finally { migrated.close(); other.close() }
})

test('更高版本拒绝打开，旧库异常关联使整个迁移回滚', t => {
  const { store, home, local } = fixture(t)
  local()
  asV2(store)
  store.db.exec("PRAGMA foreign_keys=OFF; INSERT INTO dirty VALUES ('missing',1); PRAGMA foreign_keys=ON")
  assert.throws(()=>new Store(home),/关联异常/)
  const db = new DatabaseSync(join(home,'state.sqlite'))
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,2)
    assert.equal(db.prepare('SELECT kind FROM spaces').get().kind,'local')
    db.exec('PRAGMA user_version=6')
    assert.throws(()=>new Store(home),/更高版本/)
  } finally { db.close() }
})

test('v2 活动任务缺少目标或资料损坏时完整回滚，修复数据后能重试并保留无目标提议', t=>{
  const {store,home,local}=fixture(t)
  local()
  const pending=submit(store,{prompt:'未分配的内容'})
  const queued=queue(store,'api')
  const {refs}=store.one('SELECT refs FROM spaces')
  asV2(store)
  store.db.exec('DROP TABLE job_routes; DROP TABLE execution_records')
  store.run('UPDATE jobs SET space=NULL WHERE id IN (?,?)',pending.id,queued.id)
  const rollback=message=>{
    assert.throws(()=>new Store(home),message)
    assert.equal(store.one('PRAGMA user_version').user_version,2)
    assert.equal(store.one("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('job_dispatch','spaces_v3','job_routes','execution_records')").n,0)
    assert.doesNotMatch(store.one("SELECT sql FROM sqlite_schema WHERE name='single_writer'").sql,/unverified/)
    const release=acquire(store)
    assert.ok(release)
    release()
  }
  rollback(/缺少工作区/)
  store.run("UPDATE jobs SET space='api' WHERE id=?",queued.id)
  store.run("UPDATE spaces SET target='wrong'")
  rollback(/旧工作区/)
  store.run("UPDATE spaces SET target='',refs='broken'")
  rollback(/文档引用/)
  store.run('UPDATE spaces SET refs=?',refs)
  const migrated=new Store(home)
  try {
    assert.equal(migrated.job(pending.id).space,null)
    assert.equal(migrated.job(pending.id).status,'proposed')
    assert.equal(claim(migrated).id,queued.id)
    assert.equal(migrated.one('PRAGMA foreign_key_check'),undefined)
  } finally {migrated.close()}
})

test('v2 已授权内容在准备后发生变化，发送前退回确认且不计命中',t=>{
  const {store,home,note}=fixture(t)
  saveSpace(store,{id:'dev',ssh:'host',root:'/project',personal:true})
  const n=note('personal','本次预检中的个人约定')
  queue(store,'dev')
  asV2(store)
  const migrated=new Store(home)
  try {
    const job=claim(migrated), space=migrated.space('dev')
    const {payload,sources}=contextFor(migrated,space,job.prompt)
    const prepared=authorizedPlan(migrated,job,space,payload.items)
    assert.ok(prepared)
    assert.ok(sources.some(source=>source.id===n.id))
    migrated.run("UPDATE notes SET status='archived' WHERE id=?",n.id)
    assert.equal(beginDispatch(migrated,job,sources,null,prepared),false)
    assert.equal(migrated.job(job.id).status,'proposed')
    assert.equal(migrated.one('SELECT hits FROM notes WHERE id=?',n.id).hits,0)
  } finally {migrated.close()}
})

test('两个独立线程同时升级与领取，共享资源仅一个写入者', async t => {
  const { store, home } = fixture(t)
  for (const id of ['first','second']) {
    saveSpace(store,{id,ssh:'host',root:id==='first'?'/project':'/project/pkg'})
    queue(store,id)
  }
  asV2(store)
  const code = `
    import { workerData, parentPort } from 'node:worker_threads'
    import { Store } from '${new URL('../src/store.mjs', import.meta.url)}'
    import { claim } from '${new URL('../src/jobs.mjs', import.meta.url)}'
    const gate = new Int32Array(workerData.gate)
    parentPort.postMessage('ready')
    Atomics.wait(gate,0,0,5000)
    const store = new Store(workerData.home)
    parentPort.postMessage(claim(store)?.id || null)
    store.close()
  `
  const gate = new SharedArrayBuffer(4)
  const workers = Array.from({ length:2 }, () => new Worker(new URL('data:text/javascript,'+encodeURIComponent(code)), { workerData:{ gate,home } }))
  t.after(()=>Promise.all(workers.map(w=>w.terminate())))
  await Promise.all(workers.map(w=>once(w,'message')))
  const claimed = Promise.all(workers.map(w=>once(w,'message')))
  Atomics.store(new Int32Array(gate),0,1)
  Atomics.notify(new Int32Array(gate),0)
  assert.deepEqual((await claimed).flat().sort(),[1,null])
  assert.equal(store.one("SELECT count(*) AS n FROM jobs WHERE status='running'").n,1)
})
