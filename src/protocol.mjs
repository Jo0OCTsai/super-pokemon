import { TextDecoder } from 'node:util'
import { agentActivity, reference, testCommands } from './agent-events.mjs'
import { clean, now, redact } from './common.mjs'

// stdout is untrusted. A transport report, run identity, clock, or approval
// can never come from a frame. Split on LF bytes only (not U+2028/U+2029).
export const streamLimits = Object.freeze({
  frame:1024 * 1024, bytes:256 * 1024 * 1024, lines:500000, identities:8192, tools:4096,
})

const object = value => value && typeof value === 'object' && !Array.isArray(value)
const identity = id => typeof id === 'string' && id.length > 0 && id.length <= 256
const count = n => Number.isSafeInteger(n) && n >= 0
const toolNames = {
  read:'read', read_file:'read', ls:'list', list_directory:'list', glob:'search', grep:'search',
  find:'search', search:'search', search_files:'search', edit:'edit', multiedit:'edit', edit_file:'edit',
  apply_patch:'edit', write:'write', write_file:'write', bash:'command', shell:'command', exec_command:'command',
  websearch:'web', web_search:'web', webfetch:'fetch', agent:'agent', task:'agent', todowrite:'plan',
}

// Only classify simple, unambiguous commands. Never echo an argv or a body.
function commandAction(command) {
  if (typeof command !== 'string' || command.length > 512) return { action:'command' }
  const shell = /^(?:\/[\w/.-]+\/)?(?:ba|z)?sh -l?c (['"])([^'"]+)\1$/.exec(command)
  const text = shell?.[2] ?? command
  if (!/[;&|<>\x00-\x1f$()'"\x60\\]/.test(text)) {
    if (/^(?:rg|grep|find|git grep) /.test(text)) return { action:'search' }
    if (/^ls(?: |$)/.test(text)) return { action:'list' }
    const testCommand=testCommands.find(label=>text===label || text.startsWith(label+' '))
    if (testCommand) return { action:'test', testCommand }
    const file = /^cat (?:-- )?([^ -]\S*)$/.exec(text)?.[1]
    if (file) return { action:'read', file }
  }
  return { action:'command' }
}
export function describe(name, input, root) {
  const key = typeof name === 'string' && name.length <= 80 ? name.toLowerCase() : ''
  let action = Object.hasOwn(toolNames,key) ? toolNames[key] : key.startsWith('mcp__') ? 'mcp' : 'other'
  let file,testCommand
  if (action === 'command') ({ action, file, testCommand } = commandAction(input?.command))
  else if (['read','edit','write','list','search'].includes(action)) file = input?.file_path ?? input?.path
  const path = reference(file,root)
  return { action, ...(path ? {path} : {}), ...(testCommand ? {testCommand} : {}) }
}
const booleanStatus = error => error === true ? 'failed' : error === false ? 'completed' : 'warning'
const toolStatus = status => status === 'completed' ? 'completed' :
  ['failed','error','declined','interrupted'].includes(status) ? 'failed' : 'warning'
const codexTools = {command_execution:'command',web_search:'web',mcp_tool_call:'mcp',collab_tool_call:'agent',tool_call:'other'}

// Only stable categories cross the diagnostic boundary. A generic 429
// alone can mean a temporary rate limit and is not proof of exhausted funds.
export function modelIssue(message) {
  const text=typeof message==='string'?message.slice(-8192):''
  if (/insufficient[_ ]quota|exceeded your current quota|usage limit (?:has been )?reached|hit your usage limit|credit balance is too low|out of credits/i.test(text)) return 'quota'
  if (/forbidden|permission denied|access denied|\b403\b/i.test(text)) return 'permission'
  if (/unauthorized|invalid_api_key|\b401\b/i.test(text)) return 'authFailed'
  if (/ENOTFOUND|ECONN(?:RESET|REFUSED)|network is unreachable|error sending request|dns error|connection refused|failed to connect/i.test(text)) return 'network'
}
function diagnostic(message) {
  const text = typeof message === 'string' ? message.slice(0,1024) : ''
  if (/unauthorized|authentication|login|api[_ -]?key|401\b/i.test(text)) return '请检查执行环境的登录状态或 API 凭据'
  if (/rate.limit|quota|429\b/i.test(text)) return '请求受限，请检查模型额度或频率限制'
  if (/permission|denied|forbidden/i.test(text)) return '操作被拒绝，请检查执行权限'
  if (/timeout|timed out/i.test(text)) return 'Agent 报告请求超时'
  return 'Agent 报告异常'
}

// Only visible assistant text belongs in answers or interactive previews.
// Scrub it before the existing head/tail truncation and note extraction.
export function cleanAnswer(text) {
  const plain = clean(text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]/g,''),text.length)
  return redact(plain.replace(/<(think|thinking|reasoning|analysis)\b[^>]{0,512}>[\s\S]*?(?:<\/\1\s*>|$)/gi,''))
    .replace(/^[ \t]*(?:export[ \t]+)?[A-Z_][A-Z0-9_]{2,}=[^\n]*/gm,'[环境变量已隐藏]')
    .replace(/(^|[\s"'(])\/(?:Users|home)\/[^/\s"']+\//gm,'$1~/')
    .trim()
}

export class Projection {
  constructor(root,emit,preview) {
    this.preview = preview
    this.root = root
    this.emit = emit
    this.seen = new Set()
    this.calls = new Map()
    this.warnings = new Set()
    this.answer = ''
    this.failure = ''
    this.finished = false
    this.turn = false
    this.partial = false
  }
  event(type, fields) {
    const row = agentActivity({type,...fields})
    if (row) this.emit(row)
  }
  warn(summary) {
    if (!this.warnings.has(summary)) {
      this.warnings.add(summary)
      this.event('warning',{summary})
    }
  }
  fail(message) {
    if (!this.failure) this.event('error',{summary:message})
    this.failure = message
  }
  duplicate(key) {
    if (this.seen.has(key)) return true
    if (this.seen.size >= streamLimits.identities) {
      this.warn('事件标识过多，后续活动可能重复')
      // Retain a sliding window of recent IDs, without per-token evictions.
      for (const id of this.seen) {
        this.seen.delete(id)
        if (this.seen.size <= streamLimits.identities/2) break
      }
    }
    this.seen.add(key)
    return false
  }
  session() {
    if (!this.started) this.event('session_started')
    this.started = true
  }
  begin() {
    if (this.turn) return
    this.turn = true
    this.finished = false
    this.answer = ''
    this.partial = false
    this.event('turn_started')
  }
  end(ok = true) {
    if (this.turn) this.event('turn_completed',{status:ok ? 'completed' : 'failed'})
    this.turn = false
  }
  complete() {
    if (!this.finished && this.answer && !this.failure) this.event('agent_completed')
    this.finished = true
  }
  delta(text) {
    if (typeof text !== 'string' || !text) return
    this.preview?.delta(text)
    if (this.partial) return
    this.partial = true
    this.event('message_delta')
  }
  message() {
    this.preview?.clearPreview()
    this.partial = false
    this.event('message_completed')
  }
  usage(source, input, output, cached, written) {
    if (!object(source)) return
    const metadata = {}
    for (const [key,field] of [['inputTokens',input],['outputTokens',output],['cacheReadTokens',cached],['cacheWriteTokens',written]]) {
      if (count(source[field])) metadata[key] = source[field]
    }
    if (Object.keys(metadata).length) this.event('usage_updated',{metadata})
  }
  tool(id, start, description, status, durationMs) {
    if (!identity(id)) return this.warn('工具事件缺少有效标识，已跳过')
    let call = this.calls.get(id)
    if (!call) {
      if (this.calls.size >= streamLimits.tools) return this.warn('工具调用过多，已停止记录新工具')
      call = { toolCallId:'t'+(this.calls.size+1), metadata:description ?? {action:'other'} }
      this.calls.set(id,call)
    }
    if (call.ended || (start && call.started != null)) return
    const {toolCallId,metadata} = call
    if (start) {
      call.started = now()
      this.event('tool_started',{toolCallId,metadata,timestamp:call.started})
      return
    }
    call.ended = true
    const duration = Number.isFinite(durationMs) && durationMs >= 0 && durationMs <= 86400000
      ? Math.round(durationMs) : call.started != null ? Math.max(0,now()-call.started) : null
    this.event('tool_completed',{status,toolCallId,metadata,durationMs:duration})
    if (status === 'completed' && ['write','edit'].includes(metadata.action) && metadata.path) {
      this.event('file_changed',{toolCallId,metadata})
    }
  }
  codex(e) {
    if (this.finished && !['turn.failed','error'].includes(e.type)) return
    if (e.type === 'thread.started') return this.session()
    if (e.type === 'turn.started') return this.begin()
    if (e.type === 'turn.failed' || e.type === 'error') {
      this.end(false)
      return this.fail(diagnostic(e.error?.message ?? e.message))
    }
    if (e.type === 'turn.completed') {
      if (this.finished) return
      this.usage(e.usage,'input_tokens','output_tokens','cached_input_tokens','cache_write_input_tokens')
      this.end()
      return this.complete()
    }
    const item = e.item
    const start = e.type === 'item.started'
    if ((!start && e.type !== 'item.completed') || !object(item) || !identity(item.id)) return
    if (start && this.seen.has('item.completed:'+item.id)) return
    if (this.duplicate(e.type+':'+item.id)) return
    // Older Codex versions omit phase even on progress messages. A later
    // tool or new message invalidates that fallback until new text arrives.
    const tool = typeof item.type === 'string' && Object.hasOwn(codexTools,item.type)
    if (!this.explicitAnswer && (tool || item.type === 'file_change' || item.type === 'agent_message')) this.answer = ''
    if (item.type === 'agent_message' && !start && typeof item.text === 'string') {
      this.message()
      if (item.phase === 'final_answer') {
        if (this.explicitAnswer && this.answer !== item.text) return this.fail('收到冲突的最终回答')
        this.explicitAnswer = true
        this.answer = item.text
      } else if (item.phase == null && !this.explicitAnswer) this.answer = item.text
    } else if (item.type === 'error' && !start) {
      if (item.severity === 'warning') this.warn('Codex 返回警告，请核对运行环境')
      else this.event('error',{summary:diagnostic(item.message)})
    } else if (item.type === 'file_change') {
      if (start) return this.tool(item.id,true,{action:'edit'})
      const call = this.calls.get(item.id)
      if (call) this.tool(item.id,false,null,toolStatus(item.status))
      if (item.status !== 'completed' || !Array.isArray(item.changes)) return this.warn('文件变更未确认成功')
      for (const change of item.changes.slice(0,64)) {
        if (!object(change) || typeof change.path !== 'string' || !change.path) continue
        const path = reference(change.path,this.root)
        this.event('file_changed',{toolCallId:call?.toolCallId,metadata:{action:'edit',path,change:change.kind}})
      }
      if (item.changes.length > 64) this.warn('文件较多，仅展示本次前 64 项变更')
    } else if (tool) {
      const detail = item.type === 'command_execution' ? describe('shell',item,this.root) : {action:codexTools[item.type]}
      const status = Number.isInteger(item.exit_code) && item.exit_code !== 0 ? 'failed' :
        item.status == null && (item.type === 'web_search' || item.exit_code === 0) ? 'completed' : toolStatus(item.status)
      this.tool(item.id,start,detail,status)
    }
  }
  claude(e) {
    if (e.type !== 'stream_event' && identity(e.uuid) && this.duplicate('uuid:'+e.uuid)) return
    if (this.finished && e.type !== 'result') return
    if (e.type === 'system') {
      if (e.subtype === 'init') this.session()
      if (e.subtype === 'api_retry') this.warn('Agent 正在重试模型请求')
      return
    }
    if (e.type === 'stream_event' && !e.parent_tool_use_id) {
      const event = e.event
      if (event?.type === 'message_start') this.begin()
      if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') this.delta(event.delta.text)
      return
    }
    const blocks = e.message?.content
    if ((e.type === 'assistant' || e.type === 'user') && Array.isArray(blocks)) {
      for (const b of blocks.slice(0,256)) {
        if (e.type === 'assistant' && b?.type === 'tool_use') this.tool(b.id,true,describe(b.name,b.input,this.root))
        if (e.type === 'user' && b?.type === 'tool_result') this.tool(b.tool_use_id,false,null,booleanStatus(b.is_error ?? false))
        if (e.type === 'assistant' && !e.parent_tool_use_id && b?.type === 'text' && typeof b.text === 'string') this.message()
      }
    } else if (e.type === 'result' && !e.parent_tool_use_id) {
      const ok = e.subtype === 'success' && e.is_error === false
      if (this.finished) {
        if (!ok || e.result !== this.answer) this.fail('收到冲突的最终回答')
        return
      }
      this.usage(e.usage,'input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens')
      this.end(ok)
      if (!ok) return this.fail(diagnostic(e.result))
      this.answer = typeof e.result === 'string' ? e.result : ''
      this.complete()
    }
  }
  piMessage(message) {
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) return
    if (message.stopReason != null && !['stop','toolUse'].includes(message.stopReason)) {
      this.piFailure = diagnostic(message.errorMessage)
      this.answer = ''
      return
    }
    this.piFailure = ''
    if (message.stopReason === 'toolUse' || message.content.some(b=>b?.type === 'toolCall')) {
      this.answer = ''
      return
    }
    this.answer = message.content.filter(b=>b?.type === 'text' && typeof b.text === 'string').map(b=>b.text).join('\n')
  }
  pi(e) {
    // agent_end may precede retries, compaction or a follow-up turn.
    if (this.finished) {
      if (e.type === 'agent_settled' && e.aborted) this.fail('Agent 报告异常')
      return
    }
    if (e.type === 'session') return this.session()
    if (e.type === 'turn_start') {
      if (!this.turn) this.piMessageSeen = false
      return this.begin()
    }
    if (e.type === 'message_update' && e.assistantMessageEvent?.type === 'text_delta') return this.delta(e.assistantMessageEvent.delta)
    if (e.type === 'message_end' && e.message?.role === 'assistant') {
      if (this.piMessageSeen) return
      this.piMessageSeen = true
      this.piMessage(e.message)
      if (this.answer) this.message()
      this.usage(e.message.usage,'input','output','cacheRead','cacheWrite')
    } else if (e.type === 'tool_execution_start' || e.type === 'tool_execution_end') {
      this.tool(e.toolCallId,e.type === 'tool_execution_start',describe(e.toolName,e.args,this.root),booleanStatus(e.isError),e.durationMs)
    } else if (e.type === 'turn_end') {
      if (!this.piMessageSeen) this.piMessage(e.message)
      this.end(!this.piFailure)
    } else if (e.type === 'agent_end') {
      if (e.willRetry) this.answer = ''
      // Never skip past a trailing tool result to adopt an earlier message.
      else if (!this.piMessageSeen && Array.isArray(e.messages)) this.piMessage(e.messages.at(-1))
    } else if (e.type === 'agent_settled') {
      if (e.aborted || this.piFailure) return this.fail(this.piFailure || 'Agent 报告异常')
      this.complete()
    } else if (e.type === 'auto_retry_start') {
      this.answer = ''
      this.warn('Agent 正在重试模型请求')
    } else if (e.type === 'auto_retry_end' && e.success === false) this.fail(diagnostic(e.finalError))
  }
  dsh(e) {
    if (this.finished && !['error','final'].includes(e.type)) return
    if (e.type === 'session') return this.session()
    if (e.type === 'status') {
      if (!['turn_start','step_start','step_end','turn_end'].includes(e.phase)) return
      if (count(e.turn) && this.duplicate([e.phase,e.turn,count(e.step) ? e.step : ''].join(':'))) return
      if (e.phase === 'turn_start') {
        this.turnSucceeded = false
        this.begin()
      }
      if (e.phase === 'step_start' && count(e.step)) this.event('step_started',{metadata:{step:e.step}})
      if (e.phase === 'step_end') {
        if (count(e.step)) this.event('step_completed',{metadata:{step:e.step}})
        this.usage(e.usage,'inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens')
      }
      if (e.phase === 'turn_end') {
        this.turnSucceeded = e.reason?.kind === 'completed'
        this.end(this.turnSucceeded)
        if (!this.turnSucceeded) this.fail(diagnostic(e.reason?.message))
      }
    } else if (e.type === 'text' && typeof e.text === 'string') this.message()
    else if (e.type === 'tool_call') this.tool(e.callId,true,describe(e.tool,e.input,this.root))
    else if (e.type === 'tool_result') this.tool(e.callId,false,null,toolStatus(e.status))
    else if (e.type === 'error') this.fail(diagnostic(e.message))
    else if (e.type === 'final' && typeof e.text === 'string') {
      // 0.2.1-rc.3 commits the outcome on turn_end. Newer protocols
      // may also include a reason on final. Never ignore a negative reason.
      if (e.truncated || (e.reason != null ? e.reason?.kind !== 'completed' : !this.turnSucceeded))
        return this.fail(diagnostic(e.reason?.message))
      if (this.finished && e.text !== this.answer) return this.fail('收到冲突的最终回答')
      this.answer = e.text
      this.complete()
    }
  }
}

export function createStream(protocol, {root, onEvent = () => {},onIssue} = {}) {
  if (!['codex','claude','pi','dsh'].includes(protocol)) throw new Error('不支持的执行输出协议')
  const state = new Projection(root,onEvent)
  const decoder = new TextDecoder('utf-8',{fatal:true})
  const buffer = Buffer.allocUnsafe(streamLimits.frame)
  let size = 0, total = 0, lines = 0, skip = false, invalidTail = false
  function damaged(summary) {
    invalidTail = true
    // A skipped Codex item might have replaced an earlier unphased message.
    // Never return such an intermediate answer as the final deliverable.
    if (protocol === 'codex' && !state.finished) state.answer = ''
    state.warn(summary)
  }
  function record() {
    if (++lines > streamLimits.lines) throw new Error('执行事件行数超过安全上限')
    if (skip) {
      skip = false
      return damaged('单条事件超过 1 MiB，已跳过')
    }
    if (!size) return
    let row
    try {
      const value = decoder.decode(buffer.subarray(0,size)).trim()
      if (!value) return
      row = JSON.parse(value)
    } catch {
      return damaged('跳过损坏或不完整的执行事件')
    } finally { size = 0 }
    if (!object(row) || typeof row.type !== 'string' || row.type.length > 64) return
    if (!state.finished) invalidTail = false
    if (onIssue && protocol==='codex' && ['error','turn.failed'].includes(row.type)) {
      const issue=modelIssue(row.error?.message ?? row.message)
      if (issue) onIssue(issue)
    }
    state[protocol](row)
  }
  return {
    write(chunk) {
      total += chunk.length
      if (total > streamLimits.bytes) throw new Error('执行事件流超过 256 MiB 安全上限')
      let start = 0
      while (start < chunk.length) {
        const lf = chunk.indexOf(10,start)
        const end = lf < 0 ? chunk.length : lf
        if (size + end-start > buffer.length) { skip = true; size = 0 }
        if (!skip) {
          buffer.set(chunk.subarray(start,end),size)
          size += end-start
        }
        if (lf < 0) break
        record()
        start = end+1
      }
    },
    end() {
      if (size || skip) record()
      const error = state.failure || state.piFailure
      if (error) throw new Error(error)
      if (invalidTail || !state.finished || !state.answer.trim())
        throw new Error('未收到完整的 Agent 最终回答，请核对目标版本和输出格式。可将工作区设为文本模式后手动重试。')
      return cleanAnswer(state.answer)
    },
  }
}
