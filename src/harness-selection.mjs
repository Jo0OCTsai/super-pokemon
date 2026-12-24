import { rootIdentity } from './evidence.mjs'
import { check } from './common.mjs'
import { overlap, topicalTerms } from './project-match.mjs'
import { hashOf } from './session-spec.mjs'
import { toolInstances, toolBinding, factKey, commandConfiguration } from './tool-registry.mjs'
import { describeHarness, capabilityNames, harnessTitle, knownIssue } from './harness-capabilities.mjs'
import { policyFor, permissionReason, globalPreference, ordinary, commandKey, installKey, enforcePolicy } from './harness-policy.mjs'

const intents=[
  ['复核',/独立复核|交叉审查|第二意见|independent review/],
  ['审查',/审查|评审|review|核对改动|检查变更/],
  ['排查',/排查|诊断|定位|失败|报错|崩溃|闪退|异常|debug|troubleshoot/],
  ['验证',/验证|测试|test\b|跑一下|回归/],
  ['设计',/方案|设计|规划|架构|design/],
  ['文档',/文档|说明书|readme|手册|整理/],
  ['开发',/实现|开发|新增|添加功能|implement/],
  ['修改',/修改|更新|修复|改写|编辑|fix\b|edit\b/],
  ['阅读',/解释|分析|阅读|了解|梳理|代码|read\b|explain/],
]
const onlyAnalysis=/只(?:做)?(?:分析|读|看|解释|给|排查|审查|定位)|仅(?:分析|给|阅读)|不(?:要|得|可|必|用)?(?:修改|改动|写入|编辑)|read.only|do not (?:write|modify|edit)/
const noCommand=/(?:不|勿|别|禁止|无需)(?:需要|要|得|可|必|用)?(?:实际)?(?:执行|运行|跑)|do not run|without running/
const shell=/(?:执行|运行|跑)(?:一下|一遍|全部|所有|实际|指定|单元|回归|自动化|项目的?)?(?:命令|脚本|测试|用例)|(?:执行|运行|跑|run)\s*(?:npm |node |python|pytest|swift |cargo |make |go test|git |tests?\b)|run (?:the )?(?:test suite|commands?)/
const resumeIntent=/(?:继续|恢复|接着)(?:(?:之前|上次|上一轮|刚才|原来|已有|原有)的?(?:原生)?|原生|原)(?:会话|对话)|(?:resume|continue) (?:the |my )?(?:native|previous|existing|last) (?:session|conversation)/u
function requestsResume(clause) {
  return resumeIntent.test(clause) &&
    !/(?:不要|不再|不用|无需|不能|勿|禁止)(?:继续|恢复|接着)|(?:do not|don't|without) (?:resume|continue)/u.test(clause) &&
    !/(?:实现|设计|开发|测试|解释|排查|修复).{0,10}(?:恢复|继续).{0,8}(?:会话|对话)(?:的)?(?:功能|问题|接口|失败|流程|按钮)/u.test(clause)
}
export function requirements(prompt,{write=false,interactive=false,commands=false,independent=null,native=null}={}) {
  const text=prompt.normalize('NFKC').toLowerCase()
  const types=intents.filter(([,pattern])=>pattern.test(text)).map(([name])=>name)
  const clauses=text.split(/[，。！？,;；\n]/u)
  const resume=!!native || clauses.some(requestsResume)
  const asks=pattern=>clauses.some(c=>pattern.test(c) && !/(?:不要|不需要|无需|不用|禁止|不可|不允许|do not |without )[^，。！？]{0,8}(?:追加|插入|审批|结构化|调用|mcp|交互|对话)/.test(c))
  const steering=asks(/运行中追加|中途追加|steer\b/)
  const approval=asks(/(?:要求|需要|必须|支持)(?:逐次|每次|工具|交互)?审批/)
  const dialog=interactive || resume || steering || approval ||
    asks(/(?:长期|持续|多轮|长时间)(?:交互|对话|会话)|新建原生会话|interactive session/)
  const needsCommands=commands || clauses.some(c=>!noCommand.test(c) && shell.test(c))
  const required=[dialog?'interactive':'once','read']
  if (write) required.push('write')
  if (needsCommands) required.push('commands')
  if (resume) required.push('resume')
  if (steering) required.push('steering')
  if (approval) required.push('approval')
  if (asks(/(?:必须|要求|需要|请)(?:提供|支持|记录|输出)?结构化(?:事件|工具记录)/)) required.push('events')
  if (asks(/(?:必须|要求|需要|请)(?:通过|使用|调用|启用)\s*mcp\b/)) required.push('mcp')
  const preferred=types.some(t=>['排查','验证','审查','复核'].includes(t))?['toolEvents']:[]
  if (independent && !types.includes('复核')) types.unshift('复核')
  const title=resume?'续聊':dialog?'交互':types[0] || '一般任务'
  const notices=[]
  if (!independent && types.includes('复核'))
    notices.push('未关联原执行者，无法确认是否独立。可从原结果点「交给其他工具」。')
  if (!write && !onlyAnalysis.test(text) && types.some(t=>t==='开发'||t==='修改'))
    notices.push('当前只做分析。实际修改文件需要另行允许写入。')
  if (write && onlyAnalysis.test(text)) notices.push('描述中有只读要求，请核对是否要关闭本次修改权限。')
  return {title,types,required,preferred,independent,dialog,resume,notices}
}

const authoredBy=(authors,id)=>Array.isArray(authors)?authors.includes(id):authors===id
export function missingCapability(candidate,needs) {
  if (authoredBy(needs.independent,candidate.id)) return '独立复核须使用不同工具，不能只更换同名安装或选用变更的原执行者'
  const key=needs.required.find(k=>candidate.effective[k]!==true)
  return key?(candidate.effective[key]===false?'当前不支持':'暂时无法确认')+'「'+capabilityNames[key]+'」':''
}
function explain(candidate,policy,preference,needs,history) {
  const fixed=policy.mode==='fixed'
  const first=policy.mode==='prefer' && policy.preferred===candidate.key
  const global=preference===candidate.key
  const source=policy.history && history.find(h=>h.instance===candidate.key)
  const fit=needs.preferred.filter(k=>candidate.effective[k]===true)
  const why=[]
  if (fixed) why.push('项目已固定此安装')
  if (first) why.push('这是项目的优先工具')
  if (global) why.push('符合你的全局偏好')
  if (source) why.push('同项目的相似任务 #'+source.id+' 被你标为有帮助')
  if (fit.length) why.push('可记录'+fit.map(k=>capabilityNames[k]).join('、'))
  if (needs.independent) why.push('与上次执行工具不同，可独立复核')
  // Compare evidence in priority order. An exact tie is a user decision.
  return {why,sourceJob:source?.id || null,rank:[+first,+global,Number(!!source),fit.length]}
}
function compare(a,b) {
  for (let i=0;i<a.rank.length;i++) if (a.rank[i]!==b.rank[i]) return b.rank[i]-a.rank[i]
  return 0
}

// Pure decision procedure. A blocked manual choice is a result, never a
// reason to silently substitute another candidate.
export function decideHarness({candidates,needs,policy,preference,history=[],manual=null}) {
  const rows=candidates.map(c=>{
    const reason=permissionReason(policy,c.key) || c.issue ||
      (needs.resume?'只能从原会话恢复既有绑定':missingCapability(c,needs))
    if (reason) return {...c,reason,eligible:false,why:[]}
    return {...c,eligible:true,...explain(c,policy,preference,needs,history)}
  })
  const good=rows.filter(c=>c.eligible).sort(compare)
  const unavailable=rows.filter(c=>!c.eligible)
  const first=good[0]
  const best=first && (!good[1] || compare(first,good[1])!==0)?first:null
  const preferred=policy.preferred && rows.find(c=>c.key===policy.preferred)
  const fallback=!needs.resume && policy.mode==='prefer' && !preferred?.eligible
  const reason=preferred?.reason || '原安装不再可用'
  const differentiators=best?.why.filter(why=>!good.some(c=>c!==best && c.why.includes(why)))
  const basis=best?(good.length===1 && !best.sourceJob && preference!==best.key && policy.mode==='smart' && !needs.independent?
    '当前只有这个安装符合要求':differentiators.slice(0,2).join('，') || '当前安装符合要求'):
    good.length?'多个工具都符合要求，请选一个':'没有符合本次要求的工具'
  let summary=basis
  if (policy.mode==='fixed' && !best) summary='项目固定的工具不可用，'+reason
  if (policy.mode==='fixed' && preferred?.installed && preferred.key.endsWith(':command'))
    summary='项目固定了命令配置，无法核实账号与版本。请明确选择是否在本次使用。'
  if (fallback) summary='首选工具'+(preferred?'（'+harnessTitle(preferred)+'）':'')+'不可用，'+reason+'。'+basis
  const problems=unavailable.filter(t=>t.permitted && t.installed && !['detected','missing'].includes(t.state) && t.instance)
  const repair=!good.length && problems.length===1 && problems[0]
  const selected=manual || best?.key || (needs.resume?null:policy.mode==='fixed'?policy.preferred:repair?.key || null)
  if (repair && policy.mode==='smart') summary=harnessTitle(repair)+' 暂不可用，'+repair.reason
  const pick=rows.find(c=>c.key===selected)
  const blocked=!pick?.eligible
  if (manual) summary=blocked?'本次选择不可用，'+(pick?.reason || '原安装不再可用'):'本次由你选择，不改变项目偏好'
  const confirmations=[...needs.notices]
  if (fallback && !manual && best) confirmations.push('请核对替代工具和费用，确认后才会执行。')
  if (pick?.eligible && pick.account!=='signedIn') confirmations.push('请在原工具确认账号、模型服务及费用。')
  if (needs.resume || needs.dialog && !needs.creatingSession) {
    summary=needs.resume?'请从原会话继续，沿用原工具、环境和权限。':'此任务需要持续交互，请新建原生会话。'
  }
  return {needs,policy,preference,manual,recommended:best?.key || null,selected,
    summary,basis,fallback,blocked:blocked || needs.dialog && !needs.creatingSession,evidence:best?'supported':good.length?'tie':'none',
    confirmations,eligible:good.map(({rank,...row})=>row),unavailable}
}

// Project routing can use the project name. Within that same project it
// is not evidence that two tasks share a subject. Strip boilerplate before
// forming Han bigrams, otherwise even “排查移动端” yields three matches.
const phrasing=/麻烦你?|请(?:你|帮忙|问)?|帮我|帮忙|再次|一下|是否|什么|如何|怎么|为何|为什么|之前|上次|当前|这个|那个|的|排查|分析|解释|定位|诊断|错误|问题|原因|异常|失败|情况|检查|确认|测试|验证|结果|需要|相关|修改|修复|开发|功能|设计|实现|代码|文件|文档|项目|工作区|移动端|管理端|管理后台|服务端|客户端|网页端|手机端|前端|后端|\b(?:please|could|would|you|me|our|this|that|task|project|app|ios|android|mobile|client|server|debug|diagnose|analyze|explain|implement|review|failure|failed|error|issue|problem|why)\b/gu
function taskTopics(space,prompt) {
  let text=prompt.normalize('NFKC').toLowerCase()
  for (const part of [space.label,space.id]) {
    const name=part?.normalize('NFKC').toLowerCase().trim()
    if (!name || name.length<2) continue
    if (/\p{Script=Han}/u.test(name)) text=text.replaceAll(name,' ')
    else text=text.replace(/[\p{Script=Latin}\d_-]+/gu,token=>token===name?' ':token)
  }
  return topicalTerms(text.replace(phrasing,' '))
}

function historyFor(store,space,prompt,needs,candidates) {
  const topic=taskTopics(space,prompt)
  if (topic.size<2 || needs.independent) return []
  const directory=rootIdentity(space.root)
  if (!directory) return []
  const prior=store.many(`SELECT id,agent,prompt,plan FROM jobs WHERE space=? AND status='succeeded'
    AND feedback='useful' AND environment IS NULL AND origin NOT IN ('session.turn','mission.step')
    AND plan IS NOT NULL ORDER BY id DESC LIMIT 25`,space.id)
  const result=[],bindings=new Map()
  for (const j of prior) {
    const old=JSON.parse(j.plan)
    const key=old.tool?.instance
    if (!key || old.transfer || old.policy!==space.policy || old.personal!==space.personal ||
      old.vault!==store.config.vault || hashOf(old.refs ?? [])!==hashOf(space.refs ?? []) ||
      (old.output || 'auto')!==(space.output || 'auto') || old.local?.directory!==directory || old.space!==space.id || old.root!==space.root || old.mode!==space.mode ||
      overlap(topic,taskTopics(space,j.prompt))<2 || requirements(j.prompt).title!==needs.title) continue
    const candidate=candidates.find(c=>c.key===key && c.id===j.agent && !c.issue)
    if (!candidate) continue
    if (!bindings.has(key)) {
      // A disappearing install cannot provide historical evidence for an
      // unrelated candidate. Actual approval will check the live target.
      try { bindings.set(key,toolBinding(store,space,j.agent,key)) }
      catch { bindings.set(key,null) }
    }
    if (hashOf(bindings.get(key))===hashOf(old.tool)) result.push({id:j.id,instance:key})
  }
  return result
}

export function recommendHarness(store,space,prompt,options={}) {
  const policy=policyFor(store,space)
  if (!policy || policy.mode==='legacy') return
  const {manual,interactive,independent,commands,batch,creatingSession}=options
  const preference=globalPreference(store)
  const needs=requirements(prompt,{write:space.mode==='work',interactive,independent,commands})
  if (creatingSession) needs.creatingSession=true
  const tools=toolInstances(store)
  const candidates=tools.map(t=>describeHarness(store,space,t,policy,needs.dialog))
  const history=!batch && policy.history?historyFor(store,space,prompt,needs,candidates):[]
  const advice=decideHarness({candidates,needs,policy,preference,history,manual})
  const chosen=[...advice.eligible,...advice.unavailable].find(t=>t.key===advice.selected)
  const selected=chosen?.instance?tools.find(t=>t.instance===chosen.instance):null
  return {advice,selected}
}

// Recompute constraints even for CLI approval, direct RPC or previously
// queued work. Never accept the client's list of capabilities or reasons.
export function requireHarness(store,space,agent,instance,prompt,options={}) {
  if (store.demo || !ordinary(space)) return
  enforcePolicy(store,space,agent,instance)
  const policy=policyFor(store,space)
  const key=instance || installKey(store,agent)
  if (options.independent) {
    check(!authoredBy(options.independent,agent),'请为独立复核选择不同的工具。')
    check(instance,'请为交接选择检查通过的安装实例。')
  }
  if (!instance && policy.mode==='legacy') return
  const t=toolInstances(store).find(t=>instance?t.instance===instance:t.id===agent && t.source==='external')
  check(!knownIssue(t),knownIssue(t)+'，请先在 AI 工具中检查。')
  if (!instance && key!==commandKey(agent)) {
    // Never shed the identity checks through the advanced command entry.
    // An unchanged, unregistered legacy command still has its own approval.
    check(!!t && !store.get(factKey(key)),'该工具已有安装记录。请明确选择安装实例，不可改用默认命令。')
  }
  if (!instance && !options.interactive) {
    try { commandConfiguration(store,space,agent) }
    catch { check(false,'无法核对该工具的配置，请检查配置路径和访问权限。') }
  }
  const needs=requirements(prompt,{...options,write:space.mode==='work'})
  check(!(options.creatingSession && needs.resume),'请在原会话中续聊，不能将原生会话改为新建。')
  check(!needs.dialog || options.interactive,'请在原生会话中继续，不能作为单次任务分发。')
  if (t && (instance || options.independent || needs.required.some(k=>!['once','interactive','read','write'].includes(k)))) {
    const c=describeHarness(store,space,t,policy,!!options.interactive)
    check(!c.configurationIssue,c.configurationIssue)
    const missing=missingCapability(c,needs)
    check(!missing,missing+'，请重新选择工具。')
  }
}

// The durable record contains no prompt text, candidate credentials or other
// projects. Keep the first advice even when a later preview supersedes it.
export function choiceRecord(advice,agent,instance,mode,prior) {
  const picked=instance || (agent?commandKey(agent):null)
  const first={recommended:advice.recommended,basis:advice.basis,summary:advice.fallback&&!advice.manual?advice.summary:advice.basis,
    policy:advice.policy,preference:advice.preference,task:advice.needs.title}
  const current={...first,selected:picked,mode,summary:advice.summary,
    history:advice.eligible.find(v=>v.key===advice.recommended)?.sourceJob || null,
    required:advice.needs.required,unavailable:advice.unavailable.map(v=>({key:v.key,reason:v.reason}))}
  const changed=prior && (prior.selected!==picked || prior.mode!==mode)
  const reason=mode==='manual'?'用户本次指定':mode==='defer'?'留待选择':prior?.mode==='manual'?'用户恢复推荐':
    advice.fallback?'首选不可用，重新推荐':'按当前项目和任务重新推荐'
  const changes=changed?[...(prior.changes || []).slice(-31),{from:prior.selected,to:picked,reason}]:prior?.changes || []
  return {...current,original:prior?.original || first,changes}
}
