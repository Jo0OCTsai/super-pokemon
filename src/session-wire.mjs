import { createHash } from 'node:crypto'
import { streamLimits, modelIssue } from './protocol.mjs'

// The four transports use LF framing, but only ACP speaks literal JSON-RPC.
// Never infer a protocol or a server request from agent text.
export const object = a => a && typeof a === 'object' && !Array.isArray(a)
export const validId = value => (typeof value === 'string' && value.length > 0 &&
  value.length <= 192 && !/[\p{Cc}\p{Bidi_Control}]/u.test(value)) || Number.isSafeInteger(value)
export class SessionError extends Error {}
export class SessionDeclined extends SessionError {
  constructor() { super('操作已拒绝，Agent 结束了本轮，可在原会话继续') }
}
export function expect(value, reason = '会话协议或响应格式不兼容，已停止本轮') {
  if (!value) throw new SessionError(reason)
  return value
}

export class SessionPeer {
  pending = new Map()
  received = new Map()
  number = 0
  bytes = 0
  lines = 0
  size = 0
  buffer = Buffer.allocUnsafe(streamLimits.frame)
  decoder = new TextDecoder('utf-8',{fatal:true})
  queue = []
  queued = 0
  blocked = false
  closed = false
  constructor(protocol,stdin,{onEvent,onRequest,onError}) {
    this.protocol = protocol
    this.stdin = stdin
    this.onRequest = onRequest
    this.onEvent = onEvent
    this.onError = onError
    this.drain = () => {
      this.blocked = false
      try {
        while (!this.blocked && this.queue.length) {
          const {data,alive} = this.queue.shift()
          this.queued -= data.length
          if (!alive || alive()) this.blocked = !stdin.write(data)
        }
      } catch { this.fail() }
    }
    stdin.on('drain',this.drain)
  }
  send(frame,guard,alive) {
    expect(!this.closed && !this.stdin.destroyed && !this.stdin.writableEnded,'会话输入管道已关闭')
    const data = Buffer.from(JSON.stringify(frame)+'\n')
    expect(data.length<=streamLimits.frame && this.queued+data.length<=streamLimits.frame*2 && this.queue.length<128,
      '会话输入过长或管道阻塞，已停止本轮')
    if (this.blocked) {
      // A prompt, steer or decision must not leave a backlog after
      // cancellation, revocation or a change in the authorized target.
      expect(!guard,'交互通道忙，未发送')
      this.queue.push({data,alive})
      this.queued += data.length
    } else {
      if (guard) expect(guard(),'请求已失效，未发送')
      this.blocked = !this.stdin.write(data)
    }
  }
  call(method,params = {},{timeout=15000,reason,guard,onWrite} = {}) {
    expect(this.pending.size<64 && (!onWrite || guard))
    const id = 'spm-'+(++this.number)
    const frame = this.protocol==='pi' ? {type:method,id,...params} :
      this.protocol==='claude' ? {type:'control_request',request_id:id,request:{subtype:method,...params}} :
      { ...(this.protocol==='acp'?{jsonrpc:'2.0'}:{}), id,method,params }
    return new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>{
        if (this.pending.delete(id)) reject(new SessionError('等待 '+method+' 回执超时，未重发'))
      },timeout)
      this.pending.set(id,{method,resolve,reject,timer,reason})
      try {
        this.send(frame,guard,()=>this.pending.has(id))
        onWrite?.()
      } catch (e) { this.pending.delete(id); clearTimeout(timer); reject(e) }
    })
  }
  notify(method,params) {
    this.send({...(this.protocol==='acp'?{jsonrpc:'2.0'}:{}),method,params})
  }
  reply(id,result,guard) {
    const frame = this.protocol==='pi' ? {type:'extension_ui_response',id,...result} :
      this.protocol==='claude' ? {type:'control_response',response:{subtype:'success',request_id:id,response:result}} :
      { ...(this.protocol==='acp'?{jsonrpc:'2.0'}:{}),id,result }
    this.send(frame,guard)
  }
  unsupported(id) {
    if (this.protocol==='pi') return this.reply(id,{cancelled:true})
    const frame = this.protocol==='claude' ?
      {type:'control_response',response:{subtype:'error',request_id:id,error:'Unsupported request'}} :
      {...(this.protocol==='acp'?{jsonrpc:'2.0'}:{}),id,error:{code:-32601,message:'Method not supported'}}
    this.send(frame)
  }
  response(id,ok,result,method,issue) {
    expect(validId(id))
    const pending = this.pending.get(id)
    if (!pending) return // Timeout, duplicate, or late reply.
    expect(typeof ok==='boolean' && (this.protocol!=='pi' || pending.method===method))
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (ok) pending.resolve(result)
    else {
      const error=new SessionError(pending.reason || pending.method+' 被拒绝，请检查版本、权限和登录状态')
      // A server error may quote private inputs. Retain only a known category.
      if (issue) error.issue=issue
      pending.reject(error)
    }
  }
  request(id,method,params) {
    expect(validId(id) && typeof method==='string' && object(params))
    // A retransmit is inert. Reuse with a different method or target is
    // ambiguous, so revoke all outstanding requests by closing the turn.
    const stamp=createHash('sha256').update(JSON.stringify([method,params])).digest('hex')
    if (this.received.has(id)) {
      expect(this.received.get(id)===stamp,'Agent 重用了请求标识且内容已变化，已停止本轮')
      return
    }
    expect(this.received.size<streamLimits.identities,'会话请求过多')
    this.received.set(id,stamp)
    if (!this.onRequest?.(id,method,params)) this.unsupported(id)
  }
  receive(frame) {
    expect(object(frame))
    if (this.protocol==='pi') {
      expect(typeof frame.type==='string')
      if (frame.type==='response') return this.response(frame.id,frame.success,frame.data,frame.command)
      if (frame.type==='extension_ui_request' && ['confirm','select','input','editor'].includes(frame.method))
        return this.request(frame.id,frame.method,frame)
    } else if (this.protocol==='claude') {
      expect(typeof frame.type==='string')
      if (frame.type==='control_response') {
        const a=frame.response
        expect(a?.subtype==='success' || a?.subtype==='error')
        return this.response(a.request_id,a.subtype==='success',a.response)
      }
      if (frame.type==='control_request') return this.request(frame.request_id,frame.request?.subtype,frame.request)
    } else {
      expect(frame.jsonrpc==='2.0' || (this.protocol==='codex' && !Object.hasOwn(frame,'jsonrpc')))
      if (Object.hasOwn(frame,'method')) {
        expect(typeof frame.method==='string' && !Object.hasOwn(frame,'result') && !Object.hasOwn(frame,'error'))
        if (Object.hasOwn(frame,'id')) return this.request(frame.id,frame.method,frame.params ?? {})
      } else {
        const ok=Object.hasOwn(frame,'result')
        expect(ok!==Object.hasOwn(frame,'error'))
        return this.response(frame.id,ok,frame.result,undefined,
          !ok && this.protocol==='codex'?modelIssue(frame.error?.message):undefined)
      }
    }
    this.onEvent?.(frame)
  }
  write(chunk) {
    if (this.closed) return
    this.bytes+=chunk.length
    expect(this.bytes<=streamLimits.bytes,'会话输出超过上限')
    for (let offset=0; offset<chunk.length;) {
      const lf=chunk.indexOf(10,offset)
      const end=lf<0?chunk.length:lf
      expect(this.size+end-offset<=streamLimits.frame,'单条会话消息超过 1 MiB')
      this.buffer.set(chunk.subarray(offset,end),this.size)
      this.size+=end-offset
      if (lf<0) return
      expect(++this.lines<=streamLimits.lines,'会话输出过多')
      let frame
      try { frame=JSON.parse(this.decoder.decode(this.buffer.subarray(0,this.size))) }
      catch { throw new SessionError('会话返回无效 UTF-8 或 JSON 帧') }
      this.size=0
      this.receive(frame)
      offset=end+1
    }
  }
  end() {
    expect(!this.size,'会话响应不完整')
  }
  fail(error=new SessionError('会话管道中断')) {
    if (this.closed) return
    this.dispose()
    this.onError?.(error)
  }
  dispose() {
    this.closed=true
    this.stdin.off('drain',this.drain)
    for (const {timer,reject} of this.pending.values()) {
      clearTimeout(timer)
      reject(new SessionError('Agent 已断开，未收到请求回执'))
    }
    this.pending.clear()
    this.queue.length=0
    this.received.clear()
    this.buffer=null
  }
}
