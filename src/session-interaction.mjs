import { randomUUID } from 'node:crypto'
import { clean, now, redact } from './common.mjs'
import { cleanAnswer } from './protocol.mjs'
import { allowDecision, approvalBinding, requestKey } from './session-permissions.mjs'
import { hashOf, nativeId } from './session-spec.mjs'
import { expect, object, SessionError } from './session-wire.mjs'
import { uuid } from './targets.mjs'

export const interactionLimit = 160*1024
export const requestTTL = 5*60*1000
export const sessionText = value => {
  const body=clean(value,12001)
  expect(body && body.isWellFormed() && body.length<=12000 && body===redact(body),'请输入 1 至 12000 字的消息，请勿包含凭据')
  return body
}
export function sessionAnswer(value) {
  const text=typeof value==='string'?cleanAnswer(value):''
  return text.length>48000 ? text.slice(0,45000)+'\n…中间内容已截断…\n'+text.slice(-2700) : text
}

export function validCommand(command,s) {
  const c=command
  if (!object(c) || !uuid(c.id) || c.sessionId!==s.sessionId || c.turnId!==s.turnId ||
      c.runId!==s.runId || c.nativeId!==s.nativeId || c.nativeTurn!==s.nativeTurn || s.stage!=='running') return false
  if (['steer','follow_up'].includes(c.kind)) {
    return !!s.caps?.[c.kind==='steer'?'steering':'followUp'] && c.text===sessionText(c.text) && !c.requestId
  }
  const request=s.requests.find(a=>a.id===c.requestId)
  return c.kind==='decision' && request?.status==='pending' && request.expiresAt>now() &&
    c.scope===hashOf(request.detail) && request.detail.options.includes(c.decision)
}

// One instance lives exactly as long as the supervised process. No raw
// transport frame or tool response is ever part of the persisted projection.
export class Interaction {
  pending = new Map()
  draft = ''
  previewAt = 0
  guardAt = 0
  constructor({sessionId,turnId,runId,nativeId=null},target,hooks,deadline) {
    this.target=target
    this.hooks=hooks
    this.deadline=deadline
    this.state={sessionId,turnId,runId,nativeId,nativeTurn:null,caps:null,
      stage:'opening',revision:0,messages:[],requests:[],receipts:[]}
  }
  save() {
    const s=this.state
    s.revision++
    expect(Buffer.byteLength(JSON.stringify(s))<=interactionLimit,'本轮交互记录过多，已停止处理')
    this.hooks.save(s)
  }
  ready(id,caps) {
    const s=this.state
    expect(s.stage==='opening' && nativeId(id) && (!s.nativeId || s.nativeId===id) && caps.sessionResume,
      '无法核对原生会话或不支持恢复，未提交消息')
    s.nativeId=id
    s.caps=caps
    s.stage='ready'
    this.save()
  }
  running(id=this.state.turnId) {
    const s=this.state
    expect(s.stage==='ready' && nativeId(id))
    s.nativeTurn=id
    s.stage='running'
    this.save()
  }
  observedUsage() {
    if (this.state.stage==='running' && !this.state.caps.usage) {
      this.state.caps.usage=true
      this.save()
    }
  }
  // Never persist a raw delta. Hold an unfinished ASCII token back (a key
  // may arrive over many frames) and scrub the whole prefix before publishing
  // it. One replaceable, short preview, at most three writes per second.
  delta(text) {
    if (this.state.stage!=='running' || this.draft.length>=8192) return
    this.draft+=text.slice(0,8192-this.draft.length)
    this.dirty=true
  }
  flushPreview() {
    if (!this.dirty || now()<this.previewAt) return
    this.previewAt=now()+350
    this.dirty=false
    const prefix=this.draft.replace(/[^\s\u3000-\u9fff]+$/u,'')
    const preview=sessionAnswer(prefix)
    if (preview && preview!==this.state.preview) {
      this.state.preview=preview
      this.save()
    }
  }
  clearPreview() {
    this.draft=''
    this.dirty=false
    if (this.state.preview) {
      delete this.state.preview
      this.save()
    }
  }
  visible(text) {
    this.clearPreview()
    const body=sessionAnswer(text)
    if (!body || this.state.messages.length>=32 || this.state.stage!=='running') return
    const messages=this.state.messages
    const next={body:body.slice(0,8000),createdAt:now()}
    if (Buffer.byteLength(JSON.stringify([...messages,next]))>48000) return
    messages.push(next)
    this.save()
  }
  ask(id,detail,respond,ttl=requestTTL,startedAt) {
    const s=this.state
    expect(s.stage==='running' && s.requests.length<32 && !this.pending.has(id))
    const received=now()
    expect(startedAt==null || (Number.isSafeInteger(startedAt) && startedAt>0),'审批时间戳无效')
    // Native callbacks may have waited in a queue. Never restart a five
    // minute lease on delivery or extend it because a clock runs ahead.
    const stamp=Math.min(startedAt ?? received,received)
    const request={id:randomUUID(),nativeRequestId:requestKey(id),detail,createdAt:stamp,
      expiresAt:Math.max(stamp,Math.min(stamp+requestTTL,stamp+ttl,this.deadline)),status:'pending',
      decision:null,decidedAt:null,delivery:'pending'}
    const binding=approvalBinding(this.target,detail)
    if (detail.type==='input') s.caps.userInput=true
    s.requests.push(request)
    this.pending.set(id,{request,respond,binding})
    this.save()
    return true
  }
  revoke(id) {
    const row=this.pending.get(id)
    if (!row) return
    this.pending.delete(id)
    const {request}=row
    if (request.status==='pending') {
      request.status='revoked'
      request.delivery='withdrawn'
    } else if (request.delivery==='written') request.delivery='resolved'
    this.save()
  }
  withdraw(status='revoked') {
    for (const {request} of this.pending.values()) {
      if (request.status==='pending') {
        request.status=status
        request.delivery='withdrawn'
      }
    }
    this.pending.clear()
  }
  end() {
    if (this.state.stage==='ended') return
    this.withdraw()
    delete this.state.preview
    this.state.stage='ended'
    this.save()
  }
  interrupt() {
    if (this.state.stage==='ended' || this.state.stage==='interrupting') return
    this.state.stage='interrupting'
    delete this.state.preview
    for (const {request,respond} of this.pending.values()) {
      if (request.status==='pending') respond('cancel')
    }
    this.withdraw('cancelled')
    this.save()
  }
  checkPending(row) {
    if (row.binding) expect(row.binding===approvalBinding(this.target,row.request.detail),
      '待审批文件或上级目录已变化，原请求失效，已停止本轮')
  }
  async tick(adapter) {
    const s=this.state
    if (s.stage!=='running') return
    // Expiry must progress even while the peer is slow to ack a steer.
    for (const [id,{request,respond}] of this.pending) {
      if (request.status!=='pending' || request.expiresAt>now()) continue
      this.pending.delete(id)
      request.status='expired'
      request.delivery='withdrawn'
      this.save()
      respond('deny')
    }
    this.flushPreview()
    if (this.busy) return
    this.busy=true
    try {
      const cmd=this.hooks.take(s)
      if (!cmd && this.guardAt<=now() && s.requests.some(a=>a.status==='pending')) {
        this.guardAt=now()+(this.target.container?3000:1200)
        await this.hooks.beforeCommand?.()
        if (s.stage==='running') {
          this.hooks.guard()
          for (const row of this.pending.values()) if (row.request.status==='pending') this.checkPending(row)
        }
      }
      if (!cmd) return
      let status='rejected',attempted=false
      try {
        if (this.hooks.beforeCommand) await this.hooks.beforeCommand()
        if (validCommand(cmd,s)) {
          if (cmd.kind==='decision') {
            const row=[...this.pending.values()].find(r=>r.request.id===cmd.requestId)
            const a=row?.request
            if (a && cmd.decision==='allow') this.checkPending(row)
            if (a && allowDecision(this.target,a.detail,cmd.decision,cmd.answers)) {
              this.hooks.guard(cmd)
              expect(a.expiresAt>now() && a.status==='pending' && s.stage==='running','请求已失效')
              // Mark the attempt before any write. Neither a pipe error nor
              // losing the later receipt permits a second grant.
              a.status='decided'
              a.decision=cmd.decision
              a.decidedAt=now()
              a.delivery='unknown'
              this.save()
              attempted=true
              row.respond(cmd.decision,cmd.answers,()=>{
                this.hooks.guard(cmd)
                if (cmd.decision==='allow') this.checkPending(row)
                return a.expiresAt>now() && s.stage==='running'
              })
              status=a.delivery='written'
            }
          } else {
            this.hooks.guard(cmd)
            await adapter.append(cmd,()=>{
              if (!validCommand(cmd,s)) return false
              this.hooks.guard(cmd)
              return true
            })
            status='accepted'
          }
        }
      } catch (error) {
        if (cmd.kind==='decision' && !attempted)
          throw error instanceof SessionError?error:new SessionError('范围或状态已变化，未发送决定，已停止本轮')
        status='unknown'
        if (cmd.kind==='decision') throw new SessionError('审批送达未确认，已停止本轮，不会重发')
      } finally {
        if (s.stage!=='ended') {
          expect(s.receipts.length<128)
          s.receipts.push({id:cmd.id,status,fingerprint:hashOf(cmd)})
          this.save()
        }
      }
    } finally { this.busy=false }
  }
}
