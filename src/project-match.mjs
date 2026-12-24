// Scores explain local hints. A platform is useful only if a registered
// project describes that role. A symptom alone cannot pick a platform.
export function terms(text) {
  const words = new Set()
  const normalized = String(text).normalize('NFKC').toLowerCase().replace(/(\p{Script=Han}+)/gu, ' $1 ')
  for (const s of normalized.match(/[\p{L}\p{N}_-]+/gu) ?? []) {
    if (/^\p{Script=Han}/u.test(s)) {
      for (let i = 0; i < s.length - 1; i++) words.add(s.slice(i, i + 2))
    } else if (s.length > 1) words.add(s)
  }
  return words
}
export function overlap(a, b) {
  let score = 0
  for (const t of a) if (b.has(t)) score++
  return score
}

const platforms=[
  ['移动端', /移动端|移动应用|手机(?:端|应用)?|安卓|苹果手机|\b(?:ios|android|mobile|iphone|ipad|app)\b/i,
    /闪退|滑动|下滑|上滑|划动|横屏|竖屏|触屏|手势|双击返回|锁屏|推送|切到前台/],
  ['管理端', /管理(?:端|台|后台|控制台)|运营(?:端|平台|后台)|后台管理|控制台|\b(?:admin|dashboard|backoffice|console)\b/i,
    /表格|筛选框|批量操作|勾选|列宽|下拉框/],
  ['服务端', /后端|服务端|微服务|网关|\b(?:backend|server|gateway)\b/i,
    /数据库|堆栈|队列|慢查询|事务|回调|超时重试|接口|幂等/],
  ['网页端', /浏览器|网页端?|前端|\b(?:web|browser|chrome|frontend)\b/i,
    /刷新页面|地址栏|跨域|白屏|鼠标|样式表/],
]
const generic=new Set(('这个 那个 一下 什么 怎么 检查 分析 处理 问题 情况 功能 页面 项目 需要 是否 任务 用户 相关 代码 文件 有哪 哪些 '+
  '确认 方法 原因 逻辑 失败 异常 错误 不能 当前 帮我 看看 排查 结果 验证 代码 支持 主要 模块 更新 测试 修改 默认 现在 有什 还有 '+
  'when where with the for this that and how fix check test').split(' '))
export function topicalTerms(text) {
  return new Set([...terms(text)].filter(word=>!generic.has(word)))
}
const norm=s=>s.normalize('NFKC').toLowerCase().trim()
const platformText=s=>norm(s).replace(/[_-]/g,' ')
const phrase=(s,words,word)=>word.length>=2 && (/\p{Script=Han}|\s/u.test(word)?s.includes(word):words.has(word))
const unique=values=>[...new Set(values.filter(Boolean))]
const named=(s,word)=>{
  const i=s.indexOf(word)
  if (i<0) return false
  return /(?:^|\s)#$/u.test(s.slice(0,i)) || /(?:指定|选择|只看|只查|只在|项目|仓库|工作区|请在|就在)\s*[「“"]?$/u.test(s.slice(0,i)) ||
    /^[」”"]?\s*(?:项目|仓库|工作区)/u.test(s.slice(i+word.length))
}

// No bodies leave this function, including approved notes and past tasks.
export function matchProjects(text,projects,{batch=false,here,history,knowledge,agents}) {
  const lower=norm(text), query=terms(text), topicQuery=topicalTerms(text)
  const hints=platforms.map(([label,role,symptom])=>({label,role,
    strong:role.test(platformText(text)),weak:symptom.test(text)})).filter(h=>h.strong || h.weak)
  const rows=projects.map(s=>{
    const identities=unique([s.label,...batch?[]:[s.id]]).map(norm)
    const keywords=unique(s.keywords.split(/[\s,，、;；]+/u)).map(norm)
    const name=identities.find(id=>phrase(lower,query,id))
    const hits=keywords.filter(word=>phrase(lower,query,word))
    const match=name || hits[0]
    const pinned=name && named(lower,name)
    const profile=platformText([s.label,s.keywords,s.summary].join(' '))
    const roles=hints.filter(h=>h.role.test(profile))
    const strong=roles.filter(h=>h.strong)
    const symptom=roles.some(h=>h.weak)
    const topic=overlap(topicQuery,terms(s.summary))
    const factors=[]
    if (match) factors.push(['命中关键词「'+match+'」',12])
    if (pinned) factors.push(['明确指定项目',48])
    if (hits.length>1) factors.push(['另有匹配词「'+hits[1]+'」',4])
    if (strong.length) factors.push([strong.map(h=>h.label).join('、')+'场景',16])
    else if (symptom) factors.push([roles[0].label+'操作线索',1])
    if (here===s.id) factors.push(['当前会话目录',7])
    if (topic) factors.push(['概况匹配',Math.min(topic,4)])
    const prior=!batch && history(s.id).map(row=>({...row, points:overlap(topicQuery,terms(row.prompt))}))
      .sort((a,b)=>b.points-a.points)[0]
    // One distinctive, registered keyword is supporting context only.
    // A single shared word must not transfer the previous tool preference.
    const learned=prior?.points>=2
    if (learned) factors.push(['已认可的相似任务 #'+prior.id,5])
    else if (prior?.points && hits.some(h=>topicQuery.has(h) && terms(prior.prompt).has(h)))
      factors.push(['已认可任务 #'+prior.id+' 有相同主题',1])
    if (!batch) {
      const id=knowledge(s.id,topicQuery)
      if (id) factors.push(['已确认的项目知识 #'+id,4])
    }
    const fromHistory=learned && agents.includes(prior.agent)
    const score=factors.reduce((n,[,points])=>n+points,0)
    return {pinned,name,hits,strong,symptom,topic,match,space:s.id,score,
      agent:fromHistory ? prior.agent : s.agent,agentSource:fromHistory?'history':'workspace',
      reason:factors.map(([why,points])=>why+' +'+points).join(' · ')}
  }).sort((a,b)=>b.score-a.score)
  const scored=rows.map(({space,score,reason,agent,agentSource})=>({space,score,reason,agent,agentSource}))
  const [best,second]=rows
  const margin=best?best.score-(second?.score || 0):null
  const empty={kind:'rules',space:null,agent:null,score:best?.score??null,margin}
  const ask=(code,reason)=>({route:{...empty,code,reason},scored})
  if (!best) return ask('empty','先添加工作区')
  if (best.score<2) return ask('weak','匹配分不足，请指定工作区')
  const namedProjects=rows.filter(r=>r.name)
  const platformMatches=rows.filter(r=>r.strong.length)
  const conflict=()=>ask('conflict','线索指向不同项目，这次想先查哪一个？')
  if (!best.pinned && hints.some(h=>h.strong && !platformMatches.some(r=>r.strong.includes(h))) &&
      !best.name) return ask('conflict','项目资料没有对应的运行端，请先确认项目。')
  if (!best.pinned && (namedProjects.length>1 || platformMatches.some(r=>
    r!==best && !r.strong.every(h=>best.strong.includes(h))))) return conflict()
  if (!margin) return ask('tie','最高分并列，请指定工作区')
  if (best.pinned && second?.pinned) return conflict()
  if (!best.pinned && second?.score) {
    // Strong, specific platform context can resolve a generic business word.
    // Equally plausible peers, mixed targets and symptoms cannot do so.
    const competitor=rows.slice(1).find(r=>r.symptom && !best.symptom && !r.strong.length)
    const shared=best.hits.some(word=>second.hits.includes(word))
    const multiple=/(?:同时|联动|两边|分别|对比|同步修改|一起改|前后端|跨项目)/u.test(text)
    if (competitor && !best.name && !best.strong.length && best.match) return conflict()
    if ((second.match || second.strong.length) && (multiple ||
        (best.strong.length && second.strong.length && !shared && best.match && second.match) ||
        (!best.name && !best.strong.length && !shared && second.match && best.match))) return conflict()
    if (margin<2 && !best.name && (shared || !best.match || second.match)) return conflict()
  }
  return {route:{kind:'rules',code:'match',...scored[0],margin},scored}
}
