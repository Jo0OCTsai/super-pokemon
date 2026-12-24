import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { agentIds, check, configAt, now } from './common.mjs'
import { advisorySpec, ExecutionTimeout, runProcess } from './execution.mjs'

// A model may write the second line only. Status, counts and the destination
// of a click are always decided locally, independently of the wording.
export const bubbleTones = { warm:'温柔', lively:'活泼', brief:'简洁' }
const scenes = {
  proposal: { title:'有任务待确认', pose:'waiting', warm:'先看看任务要求吧', lively:'准备好再出发！', brief:'请核对任务' },
  attention:{ title:'会话等你回应', pose:'waiting', warm:'回原会话看看吧', lively:'去原会话瞧瞧！', brief:'请回原会话' },
  success:  { title:'任务已完成', pose:'success', warm:'来看看成果吧', lively:'收工啦，来看看！', brief:'可查看结果' },
  error:    { title:'任务未完成', pose:'error', warm:'别急，先看看原因', lively:'一起找找原因吧！', brief:'请查看详情' },
  message:  { title:'收到新消息', pose:'waiting', warm:'有空时打开看看', lively:'叮咚，来信啦！', brief:'可打开消息' },
  note:     { title:'有笔记待审核', pose:'waiting', warm:'看看哪些值得留下', lively:'挑出有用的经验吧！', brief:'请核对内容' },
  plan:     { title:'分工已就绪', pose:'waiting', warm:'按你的节奏逐项确认', lively:'挑一步开始吧！', brief:'请逐项确认' },
  busy:     { title:'任务执行中', pose:'busy', warm:'我在这儿守着呢', lively:'正在加把劲！', brief:'可查看进度' },
  queued:   { title:'有任务排队中', pose:'waiting', warm:'可以看看等待原因', lively:'去看看队伍吧！', brief:'可查看队列' },
  idle:     { title:'我在呢', pose:'happy', warm:'陪你歇一小会儿', lively:'电力满格，随时出发！', brief:'随时待命' },
}
const keys = Object.keys(scenes)
const defaults = { enabled:false, tone:'warm', agent:'codex', packs:{} }
const invalid = '气泡文案不符合要求，请重新生成或使用内置文案'

function checkedTone(tone) {
  check(typeof tone === 'string' && Object.hasOwn(bubbleTones,tone), '请选择气泡语气')
  return tone
}

function checkedLines(lines) {
  check(lines && typeof lines === 'object' && !Array.isArray(lines) && Object.keys(lines).length === keys.length, invalid)
  for (const key of keys) {
    const text = lines[key]
    check(Object.hasOwn(lines,key) && typeof text === 'string' &&
      /^[\p{Script=Han}，。！？、…～]{2,11}$/u.test(text) && /\p{Script=Han}/u.test(text) &&
      !/密码|口令|密钥|验证码|转账|付款|扫码|授权|批准|已执行|已完成|已通过|已确认|已取消|失败|成功/u.test(text), invalid)
  }
  return lines
}

export function bubbleOptions({ enabled, tone, agent, packs = {} }) {
  check(typeof enabled === 'boolean', '智能气泡开关无效')
  check(agentIds.includes(agent), '智能气泡只支持内置 Agent')
  check(packs && typeof packs === 'object' && !Array.isArray(packs), invalid)
  const saved = {}
  for (const [key,pack] of Object.entries(packs)) {
    check(agentIds.includes(pack?.agent), invalid)
    saved[checkedTone(key)] = { agent:pack.agent, lines:checkedLines(pack.lines) }
  }
  return { enabled, tone:checkedTone(tone), agent, packs:saved }
}

export function bubbleSettings(store) {
  try { return bubbleOptions(store.get('smartBubbles', defaults)) }
  catch { return {...defaults,packs:{}} } // A damaged display preference must not block the desktop.
}

function compose(options, key, title = scenes[key].title) {
  return title + '\n' + (options.lines?.[key] ?? scenes[key][options.tone])
}

export function previewBubbles({ tone, lines = null }) {
  const options = { tone:checkedTone(tone), lines:lines === null ? null : checkedLines(lines) }
  return keys.map(key => ({ key, pose:scenes[key].pose, text:compose(options,key) }))
}

const missionScenes={
  mission_plan:'计划等待确认',mission_execute:'有步骤需要你批准',mission_handoff:'交接范围待确认',
  mission_result:'有成果等待验收',mission_test:'测试发现问题',mission_attention:'超级任务需要处理',
  mission_final:'等待最终验收',mission_done:'超级任务已完成',
}
const count = n => n > 99 ? '99+' : String(n)
function notification(options, event, counts) {
  const { kind, source } = event
  if (source==='mission') return compose(options,kind==='mission_done'?'success':kind==='mission_test'?'error':'message',
    Object.hasOwn(missionScenes,kind)?missionScenes[kind]:'超级任务有新进展')
  if (source==='environment') return kind==='error'?compose(options,'error','执行环境需要核实'):
    compose(options,'success','有新成果待验收')
  switch (kind) {
    case 'goal': return compose(options,'message','新目标等待确认')
    case 'proposal': return compose(options,kind,counts.proposed ? count(counts.proposed)+' 个任务待确认' : undefined)
    case 'success': return compose(options,kind,source === 'dsh' ? '会话已完成' : undefined)
    case 'error': return compose(options,kind,source === 'dsh' ? '会话未完成' :
      source === 'planner' ? '分工未完成' : source === 'agent' ? '任务未完成' : '值守遇到问题')
    case 'attention': return compose(options,kind,source==='session'?
      (counts.questions?'会话等待补充信息':'会话等待审批'):undefined)
    case 'plan': case 'note': case 'message': return compose(options,kind)
    default: return source === 'agent' && kind === 'info' ? '任务已取消' :
      source === 'dsh' && kind === 'info' ? '会话已停止' : '工作台有新动态'
  }
}

// Only the current display strings go to the pet. Never interpolate an event
// title, source name, task, workspace, nickname or other free-form input.
export function petBubbles({ enabled, tone, packs }, { taskTips=true, events, counts, sessions, monitor, paused, quiet, hidden }) {
  if (!enabled || hidden || quiet > now()) return null
  const options = { tone, lines:packs[tone]?.lines }
  const event = events.find(e=>!e.seen && (taskTips || !e.job || e.kind==='attention'))
  const notice = event ? { id:event.id, text:notification(options,event,counts) } : {}
  // Interactions describe current work, which may differ from the latest
  // unread event. Keep the click destination on the workbench side.
  function tip(key, target, title) {
    const text = compose(options,key,title)
    return { ...notice, touch:text, hover:text, pose:scenes[key].pose, target }
  }
  if (counts.requests) return tip('attention','approvals',counts.questions?'会话等待补充信息':count(counts.requests)+' 项操作待审批')
  if (counts.missions) return tip('message','approvals',count(counts.missions)+' 个超级任务待处理')
  if (sessions.some(s=>s.phase !== 'busy')) return tip('attention','home')
  if (taskTips && counts.unverified) return tip('attention','monitor',count(counts.unverified)+' 个任务待核实')
  if (counts.environmentIssues) return tip('error','environments',count(counts.environmentIssues)+' 个环境待核实')
  if (counts.review) return tip('success','environments',count(counts.review)+' 份成果待验收')
  if (taskTips && counts.proposed) return tip('proposal','proposed',count(counts.proposed)+' 个任务待确认')
  if (taskTips && counts.issues) return tip('error','monitor','执行中有异常提示')
  if (taskTips && counts.tools) return tip('busy','monitor',count(counts.tools)+' 项工具调用中')
  if (taskTips && monitor.running.length) return tip('busy','monitor',count(monitor.running.length)+' 项工作进行中')
  if (taskTips && monitor.queued.length) return tip('queued','monitor',paused ? '分发已暂停' : count(monitor.queued.length)+' 项工作排队中')
  if (sessions.length) return tip('busy','home','会话进行中')
  if (taskTips && counts.pending) return tip('note','notes',count(counts.pending)+' 条笔记待审核')
  if (event) return { ...notice, touch:notice.text, hover:notice.text, pose:scenes[event.kind]?.pose || 'idle', target:'latest' }
  return { ...tip('idle','home'), hover:'双击打开工作台 · 右键菜单' }
}

export function bubblePrompt(tone) {
  const titles = Object.fromEntries(keys.map(key=>[key,scenes[key].title]))
  return [
    '为桌面伙伴写一组' + bubbleTones[checkedTone(tone)] + '的中文气泡。只写文案，禁止调用工具、读写文件、联网或执行任务。',
    '每个场景的第一行已由应用给出。只写第二行，用自然的短句鼓励用户或提示下一步，不要重复第一行。',
    '每句含标点共二至十一字，只用汉字和中文标点，不能包含数字、空格、表情、链接或个人信息。',
    '不要断言工作结果、声称采取了操作、索取信息或要求授权。会话需要用户回应时提醒回原会话。',
    '只输出一个 JSON 对象，保留以下所有键，每个值替换为对应的第二行字符串。',
    JSON.stringify(titles),
  ].join('\n')
}

export function parseBubbleLines(output) {
  check(typeof output === 'string' && output.length <= 2048, invalid)
  const body = output.trim()
  const json = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu)?.[1] ?? body
  // The schema is flat. Reject duplicate fields before JSON.parse can mask them.
  check(json.replace(/"(?:[^"\\]|\\.)*"/gu,'').match(/:/gu)?.length === keys.length, invalid)
  let lines
  try { lines = JSON.parse(json) } catch { throw new Error(invalid) }
  return checkedLines(lines)
}

async function generate(store, tone, agent, signal, run) {
  if (store.demo) {
    await delay(700, undefined, { signal })
    const samples = {
      warm: { proposal:'先读一读要求吧', attention:'回原会话聊聊吧', success:'辛苦了，看看成果吧', error:'慢慢来，一起排查',
        message:'方便时再看看', note:'有值得留下的经验吗', plan:'一步一步来就好', busy:'我陪你等结果', queued:'来看看还要等什么', idle:'伸个懒腰吧' },
      lively: { proposal:'准备好就出发！', attention:'快回原会话看看！', success:'来收获成果吧！', error:'我们一起找线索！',
        message:'叮咚，点开瞧瞧！', note:'挑几条收好吧！', plan:'从哪一步开始呢？', busy:'交给我盯着！', queued:'看看队伍排到哪啦', idle:'今天也元气满满！' },
      brief: { proposal:'请检查要求', attention:'请在原会话回应', success:'请查看结果', error:'请核对原因',
        message:'请查收', note:'请审核内容', plan:'可逐项核对', busy:'进度可查', queued:'可查看等待原因', idle:'随时为你值守' },
    }
    return JSON.stringify(samples[tone])
  }
  const config = configAt(store.home)
  check(!Object.hasOwn(config.agents,agent), '请选择未被自定义程序覆盖的内置 Agent')
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-bubbles-')))
  try {
    const spec = advisorySpec(config,agent,dir,bubblePrompt(tone))
    return await run(spec,{agent,signal,timeoutMs:Math.min(30,config.timeoutSeconds)*1000})
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

export class BubbleGenerator {
  constructor(store, run = runProcess) {
    this.store = store
    this.run = run
  }
  async generate({ tone, agent, request }) {
    checkedTone(tone)
    check(agentIds.includes(agent) && !Object.hasOwn(this.store.config.agents,agent), '请选择未被覆盖的内置 Agent')
    check(!this.active, '正在生成气泡，请稍后再试')
    const controller = new AbortController()
    const task = generate(this.store,tone,agent,controller.signal,this.run)
    this.active = { request, controller, task }
    let output
    try {
      output = await task
    } catch (error) {
      if (controller.signal.aborted) throw new Error('已取消生成气泡')
      // A CLI failure can contain private paths, credentials or a transcript.
      throw new Error(error instanceof ExecutionTimeout ? '气泡生成超时，请重试或使用内置文案' :
        '无法生成气泡，请检查本机 Agent 和登录状态，或使用内置文案')
    } finally { this.active = null }
    check(!controller.signal.aborted, '已取消生成气泡')
    return parseBubbleLines(output)
  }
  cancel(request) {
    if (this.active?.request === request) this.active?.controller.abort()
  }
  async close() {
    this.active?.controller.abort()
    await this.active?.task.catch(()=>{})
  }
}

const generators = new WeakMap()
export function bubbleGenerator(store) {
  if (!generators.has(store)) generators.set(store,new BubbleGenerator(store))
  return generators.get(store)
}
