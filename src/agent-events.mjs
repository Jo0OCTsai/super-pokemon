import { now, redact } from './common.mjs'

// Agent adapters report observations. Dispatch, release and job state are not
// part of this vocabulary. Derive display strings here from bounded fields.
const actions = {
  read:'读取文件', list:'列出目录', search:'搜索文件', edit:'修改文件', write:'写入文件',
  command:'执行命令', test:'运行测试', web:'网络搜索', fetch:'访问网页', mcp:'调用 MCP 工具',
  agent:'调用子 Agent', plan:'更新计划', other:'调用工具',
}
// Store only a fixed category for a reported test command. Its arguments,
// environment, filenames, process output and tool-provided title stay private.
export const testCommands=Object.freeze([
  'node --test','npm test','npm run test','pnpm test','pnpm run test','yarn test','yarn run test',
  'pytest','python -m pytest','python3 -m pytest','go test','cargo test','swift test','xcodebuild test',
  'mvn test','gradle test','./gradlew test','dotnet test',
])
const messages = {
  session_started:['Agent 会话已启动','info'], turn_started:['开始处理本轮任务','running'],
  message_delta:['正在生成回复','running'], message_completed:['收到 Agent 消息','completed'],
  agent_completed:['Agent 已返回结果，等待进程退出','info'],
}
const warnings = new Set([
  '事件标识过多，后续活动可能重复','工具事件缺少有效标识，已跳过','工具调用过多，已停止记录新工具',
  'Codex 返回警告，请核对运行环境','文件变更未确认成功','文件较多，仅展示本次前 64 项变更',
  'Agent 正在重试模型请求','单条事件超过 1 MiB，已跳过','跳过损坏或不完整的执行事件',
])
const errors = new Set([
  '请检查执行环境的登录状态或 API 凭据','请求受限，请检查模型额度或频率限制',
  '操作被拒绝，请检查执行权限','Agent 报告请求超时','Agent 报告异常','收到冲突的最终回答',
])
const count = n => Number.isSafeInteger(n) && n >= 0

// Unknown arguments, arbitrary tool names, search patterns and URLs stay out.
export function reference(value, root) {
  if (typeof value !== 'string' || !value || value.length > 2200) return ''
  let path = root && value.startsWith(root + '/') ? value.slice(root.length+1) : value
  path = path.replace(/^\.\//,'')
  if (!/^[\p{L}\p{M}\p{N}._ /()-]{1,120}$/u.test(path) || path !== path.trim() ||
      path.split('/').some(part=>!part || part === '.' || part === '..') ||
      /(?:^|\/)(?:\.env|\.ssh|\.aws|\.git|\.npmrc|\.netrc|id_rsa|id_ed25519)|\.(?:pem|key|p12)$|(?:secret|password|credential|cookie|token|api[_-]?key)|[\w-]{32}/i.test(path) ||
      redact(path) !== path) return ''
  return path
}

export function agentActivity(input) {
  const {type, timestamp, toolCallId, durationMs, metadata:m} = input ?? {}
  if (typeof type !== 'string') return
  const row = {type,timestamp:count(timestamp) && timestamp <= 8640000000000000 ? timestamp : now()}
  if (Object.hasOwn(messages,type)) {
    const [summary,status] = messages[type]
    return {...row,summary,status}
  }
  const failed = input.status === 'failed'
  switch (type) {
    case 'warning':
      return {...row,status:'warning',summary:warnings.has(input.summary) ? input.summary : 'Agent 返回警告'}
    case 'error':
      return {...row,status:'failed',summary:errors.has(input.summary) ? input.summary : 'Agent 报告异常'}
    case 'turn_completed':
      return {...row,status:failed?'failed':'completed',summary:failed?'本轮未完成':'本轮处理结束'}
    case 'step_started':
    case 'step_completed': {
      if (!count(m?.step)) return
      const start = type === 'step_started'
      return {...row,status:start?'running':'completed',metadata:{step:m.step},
        summary:start?'开始步骤 '+m.step:'步骤 '+m.step+' 结束'}
    }
    case 'usage_updated': {
      const metadata = {}
      for (const key of ['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','contextTokens','contextWindow']) {
        if (count(m?.[key])) metadata[key] = m[key]
      }
      if (Object.keys(metadata).length) return {...row,status:'info',summary:'用量更新',metadata}
      return
    }
    case 'tool_started':
    case 'tool_completed':
    case 'file_changed': {
      if (typeof toolCallId === 'string' && /^t[1-9]\d{0,4}$/.test(toolCallId)) row.toolCallId = toolCallId
      const action = typeof m?.action === 'string' && Object.hasOwn(actions,m.action) ? m.action : 'other'
      const path = ['read','list','search','edit','write'].includes(action) ? reference(m?.path) : ''
      const testCommand = action==='test' && testCommands.includes(m?.testCommand)?m.testCommand:''
      const metadata = {action,...(path ? {path} : {}),...(testCommand?{testCommand}:{})}
      if (type === 'file_changed') {
        const changes = {add:'新增',delete:'删除',update:'修改'}
        if (typeof m?.change === 'string' && Object.hasOwn(changes,m.change)) metadata.change = m.change
        return {...row,status:'completed',summary:(changes[metadata.change] || '已变更')+' '+(path || '文件'),metadata}
      }
      if (!row.toolCallId) return
      const start = type === 'tool_started'
      if (!start) row.durationMs = count(durationMs) && durationMs <= 86400000 ? durationMs : null
      const status = start ? 'running' : failed ? 'failed' : input.status === 'completed' ? 'completed' : 'warning'
      return {...row,status,summary:actions[action]+(testCommand?' · '+testCommand:path?' '+path:''),metadata}
    }
  }
}
