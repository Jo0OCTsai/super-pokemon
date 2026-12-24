import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { saveSpace } from './spaces.mjs'
import { check, now } from './common.mjs'
import { orderFiles, orderProjects } from './progress-demo.mjs'
import { receive } from './events.mjs'
import { proposeNote, reviewNote, syncVault } from './memory.mjs'
import { submit, approve, claim, beginDispatch, settle, feedback } from './jobs.mjs'
import { activityBuffer } from './activity.mjs'
import { Store } from './store.mjs'

// Both entry points own a new private store. The caller can never supply an
// existing home, a real workspace, a vault or a path to remove.
export function temporaryDemo(practice = false) {
  const home = mkdtempSync(join(tmpdir(),practice?'super-pokemon-practice-':'super-pokemon-demo-'))
  let store, closed = false
  function close() {
    if (closed) return
    try { store?.close() }
    finally {
      store = null
      rmSync(home,{recursive:true,force:true,maxRetries:3})
      closed = true
    }
  }
  try {
    store = new Store(home)
    if (practice) markDemo(store)
    else seedDemo(store)
    return { store, close }
  } catch (error) {
    close()
    throw error
  }
}

function markDemo(store) {
  store.set('demo',true)
  store.demo = true
}

// Synthetic activities stay in the explicitly marked, temporary demo store.
function sampleSteps() {
  const read = {toolCallId:'t1',metadata:{action:'read',path:'README.md'}}
  const search = {toolCallId:'t2',metadata:{action:'search'}}
  return [
    [250, {type:'session_started'}],
    [250, {type:'turn_started'}],
    [400, {type:'tool_started',...read}],
    [450, {type:'tool_started',...search}],
    [1000,{type:'tool_completed',status:'completed',durationMs:1450,...read}],
    [1150,{type:'tool_completed',status:'completed',durationMs:2150,...search}],
    [650, {type:'message_completed'}],
    [500, {type:'turn_completed'}],
    [150, {type:'agent_completed'}],
  ]
}

// An actual temporary store, with the model and event stream replaced. Never contacts an account.
export function seedDemo(store) {
  markDemo(store)
  store.set('orderExercise','available')
  const api = join(store.home, 'sample', 'stream-api')
  mkdirSync(api, { recursive: true })
  writeFileSync(join(api, 'README.md'), '# 溪流 API\n\n用于移动端的内容服务，提供搜索、同步和健康检查。\n')
  writeFileSync(join(api, 'AGENTS.md'), '# 开发约定\n\n提交前检查请求是否幂等，接口变更需附兼容性说明。\n')
  saveSpace(store, { id: 'notes', label: '山野手册', kind: 'ssh', root: '/work/field-notes', target: 'studio',
    agent: 'claude', keywords: '手册 文档 选题', summary: '团队的产品手册与发布记录', refs: ['README.md', 'docs/index.md'] })
  saveSpace(store, { id: 'lab', label: '数据实验室', kind: 'docker', target: 'lab-dev', root: '/work',
    agent: 'pi', keywords: '数据 分析', summary: '数据清洗和可视化实验', policy: 'vault' })
  saveSpace(store, { id: 'stream', label: '溪流 API', root: api, agent: 'codex', mode:'work', personal: true,
    keywords: '溪流 搜索 接口 缓存', summary: '移动端内容服务，负责搜索、同步与离线缓存' })
  store.run("UPDATE spaces SET touched=? - CASE id WHEN 'stream' THEN 0 WHEN 'lab' THEN 1 ELSE 2 END",now())
  const preference = proposeNote(store, { scope: 'personal', kind: 'memory', body: '汇报先说结论，再列验证命令和风险。' })
  reviewNote(store, preference.id, 'save')
  const detail = proposeNote(store, { scope: 'stream', kind: 'knowledge', body: '搜索接口的分页游标由服务端返回，客户端只负责透传。' })
  reviewNote(store, detail.id, 'save')
  for (const [space, prompt, output] of [
    ['lab', '整理本周数据质量报告', '已按缺失率和异常值分类，建议优先处理来源字段。'],
    ['stream', '检查搜索接口的缓存策略', '缓存命中时仍会校验权限，建议补充离线用例。\nSUPER_POKEMON_NOTE {"kind":"knowledge","body":"接口缓存按用户分区，离线读取前仍需校验权限。"}'],
  ]) {
    const j = submit(store, { space, prompt })
    approve(store, j.id)
    const old = now() - (3 - j.id) * 1300_000
    const job = claim(store)
    beginDispatch(store,job,[],null,undefined,{simulated:true})
    const events = activityBuffer(store,job.runId)
    let timestamp = old-5800
    for (const [ms,row] of sampleSteps()) {
      timestamp+=ms
      events.push({...row,timestamp})
    }
    store.tx(events.close())
    settle(store, j.id, 'succeeded', output)
    if (j.id === 1) feedback(store, j.id, 'useful')
    store.run('UPDATE execution_runs SET started=?,finished=? WHERE job=?',old-60000,old,j.id)
    store.run('UPDATE job_dispatch SET dispatched=?,disconnected=?,released=? WHERE job=?',old-59000,old,old,j.id)
    store.run(`UPDATE execution_events SET timestamp=CASE type WHEN 'run_started' THEN ? WHEN 'input_permitted' THEN ?
      WHEN 'run_completed' THEN ? ELSE timestamp END WHERE run_id=?`,old-60000,old-59000,old,job.runId)
    store.run('UPDATE jobs SET created=?,started=?,updated=? WHERE id=?', old - 80000, old - 60000, old, j.id)
    store.run("UPDATE execution_records SET queued=?,started=?,finished=? WHERE kind='job' AND ref=?",old-67000,old-60000,old,j.id)
    store.run('UPDATE events SET created=?,seen=1 WHERE job=?', old, j.id)
  }
  receive(store, 'feishu', { key: 'demo-1', title: '飞书 · 新任务待确认', body: '整理发布手册，列出上线前的检查项',
    task: { prompt: '整理发布手册，列出上线前的检查项' } })
  submit(store, { origin: 'dsh', cwd: api, prompt: '排查移动端搜索结果重复的问题，给出修复建议' })
  store.run('UPDATE events SET created=created-180000 WHERE job=3')
  store.run('UPDATE jobs SET created=created-180000 WHERE id=3')
  store.service('dsh', '演示数据')
  store.service('feishu', '演示数据')
  syncVault(store)
}
// Only the separately started temporary demo may add these three fixed
// projects. Never accept a path, a project name or a tool from the web view.
export function loadOrderExercise(store) {
  check(store.demo && store.get('demo')===true && ['available','ready'].includes(store.get('orderExercise')),
    '请从启动演示打开独立的临时资料库')
  const ids=orderProjects.map(p=>p.id)
  return store.tx(()=>{
    if (store.get('orderExercise')==='ready') return ids
    check(ids.every(id=>!store.space(id)),'示例项目已被占用，请重新打开演示')
    const folder=mkdtempSync(join(store.home,'practice-orders-'))
    for (const p of orderProjects) {
      const root=join(folder,p.id)
      mkdirSync(root)
      writeFileSync(join(root,'order.json'),orderFiles(p.id,0)['order.json'][0]+'\n',{flag:'wx',mode:0o600})
      saveSpace(store,{...p,root,policy:'vault'})
    }
    store.set('orderExercise','ready')
    return ids
  })
}
export async function demoRunner(spec, { agent, signal, onEvent }) {
  if (spec.protocol === 'text') await delay(3500, undefined, { signal })
  else for (const [ms,row] of sampleSteps()) {
    await delay(ms, undefined, { signal })
    onEvent({...row,timestamp:now()})
  }
  if (spec.simulatedCopy) return '演示 · '+agent+' 已在独立副本完成登录案例。请在执行环境中查看模拟差异和测试报告。未调用真实模型。'
  return '演示任务已走完分发流程。\n\n本次选择 ' + agent + '，可在下方核对所用资料。演示模式未连接外部服务，也没有执行实际任务。' +
    '\n\n你可以点击「有帮助」记录反馈，或去记忆库审核下面这条演示笔记。' +
    '\nSUPER_POKEMON_NOTE {"kind":"memory","body":"排查问题先保留最小复现步骤，再对照工作区规范列出验证项。"}'
}

// Fixed examples keep the demo offline even when semantic routing is enabled.
export async function demoRoute(prompt, cards, signal) {
  await delay(800, undefined, { signal })
  const matches = [
    ['notes', /教程|指引|指南|新手|入门|上手|发版|changelog|onboarding/iu, '面向新用户的说明由维护产品手册和发布记录的团队负责。'],
    ['lab', /趋势|图表|报表|异常值|统计|可视化|chart|dataset/iu, '整理指标与图表符合清洗和可视化实验的职责。'],
    ['stream', /断网|弱网|翻页|游标|重复请求|pagination|offline/iu, '与移动端内容的检索和离线访问有关。'],
  ].filter(([id, pattern])=>cards.some(c=>c.id===id) && pattern.test(prompt))
  return JSON.stringify(matches.length===1 ? {space:matches[0][0],confidence:0.91,reason:matches[0][2]} :
    {space:null,confidence:0,reason:'没有唯一的匹配示例'})
}
