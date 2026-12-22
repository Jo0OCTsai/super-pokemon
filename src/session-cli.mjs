import { randomUUID } from 'node:crypto'
import { claudeId, nativeUUID, sessionCapabilities } from './session-spec.mjs'
import { toolRequest, questionDetail } from './session-permissions.mjs'
import { expect, object, SessionError } from './session-wire.mjs'

export class PiSession {
  constructor(context) { Object.assign(this,context) }
  async run(text) {
    const {peer,flow,events}=this
    const state=await peer.call('get_state')
    expect(nativeUUID(state?.sessionId) && typeof state.sessionFile==='string' &&
      state.isStreaming===false && !state.isCompacting && !state.pendingMessageCount,'Pi 会话文件或运行状态不可靠')
    expect(flow.state.nativeId ? state.sessionId===flow.state.nativeId && state.messageCount>0 : state.messageCount===0,
      'Pi 未加载指定的历史，未提交消息')
    flow.ready(state.sessionId,sessionCapabilities('pi'))
    events.session()
    const guard=await this.guard()
    // Older Pi replies after settlement. Never use a command ACK as the
    // answer or block the event stream on this request.
    const data=await peer.call('prompt',{message:text},{guard,timeout:this.timeout,onWrite:()=>{
      this.active=true
      flow.running()
    }})
    expect(!data?.disposition || data.disposition==='started','Pi 未启动模型轮次')
    this.accepted=true
    this.complete()
  }
  complete() {
    if (!this.accepted || !this.settled || !this.active) return
    this.active=false
    this.finish(this.events.answer,this.events.failure?new SessionError(this.events.failure):null)
  }
  event(e) {
    if (!this.active) return
    if (e.type==='message_end' && e.message?.role==='assistant' && e.message.stopReason==='toolUse') {
      const chunks=Array.isArray(e.message.content)?e.message.content:[]
      this.flow.visible(chunks.filter(b=>b.type==='text').map(b=>b.text).join('\n'))
    }
    this.events.pi(e)
    if (e.type==='agent_settled') {
      this.settled=true
      this.complete()
    }
  }
  request(id,method,p) {
    // An extension dialog cannot authorize an operation. Confirmations are
    // cancelled, even when the text claims it is an approval.
    if (!this.active || !['input','select','editor'].includes(method)) return false
    try {
      const detail=questionDetail([{question:p.title,options:method==='select'?p.options:[]}])
      return this.flow.ask(id,detail,(decision,answers,guard)=>{
        this.peer.reply(id,decision==='answer'?{value:answers[0]}:{cancelled:true},guard)
      },Number.isSafeInteger(p.timeout)?Math.max(0,p.timeout):undefined)
    } catch { return false }
  }
  async append(cmd,guard) {
    expect(this.active && !this.settled)
    await this.peer.call(cmd.kind,{message:cmd.text},{guard})
  }
  interrupt() { if (this.active) return this.peer.call('abort') }
}

export class ClaudeSession {
  constructor(context) { Object.assign(this,context) }
  async run(text) {
    const {peer,flow,events}=this
    this.id=claudeId(flow.state)
    const init=await peer.call('initialize',{},{reason:'Claude 无法初始化，请检查版本和原会话'})
    expect(nativeUUID(this.id) && object(init) && (this.target.mode==='work' ? ['manual','default'].includes(init.current_permission_mode) : init.current_permission_mode==='plan'),
      'Claude Code 未确认指定权限模式')
    flow.ready(this.id,sessionCapabilities('claude'))
    const guard=await this.guard()
    peer.send({type:'user',session_id:this.id,uuid:randomUUID(),parent_tool_use_id:null,message:{role:'user',content:text}},guard)
    flow.running()
    events.begin()
    this.active=true
  }
  event(e) {
    if (e.type==='control_cancel_request') return this.flow.revoke(e.request_id)
    if (!this.active || e.parent_tool_use_id) return
    if (e.session_id!=null) expect(e.session_id===this.id,'Claude 返回了不同会话，已停止')
    if (e.type==='system' && e.subtype==='init') {
      expect(e.session_id===this.id && e.cwd===this.target.root,'Claude 会话目录或标识不匹配')
      this.verified=true
    }
    if (e.type==='assistant' && Array.isArray(e.message?.content)) {
      const text=e.message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')
      if (text && !this.events.seen.has('uuid:'+e.uuid)) this.lastMessage=text
      if (e.message.content.some(b=>b.type==='tool_use') && this.lastMessage) {
        this.flow.visible(this.lastMessage)
        this.lastMessage=''
      }
    }
    this.events.claude(e)
    if (e.type==='result') {
      this.active=false
      expect(this.verified && e.session_id===this.id,'Claude 未确认原生会话')
      this.finish(this.events.answer,this.events.failure?new SessionError(this.events.failure):null)
    }
  }
  request(id,method,p) {
    if (method!=='can_use_tool' || !this.active || !this.verified || !object(p.input) ||
        this.flow.state.stage!=='running') return false
    const deny={behavior:'deny',message:'The user or workspace policy denied this operation.'}
    if (p.tool_name==='AskUserQuestion') {
      try {
        const {questions}=p.input
        expect(Array.isArray(questions) && questions.every(q=>q && !q.multiSelect) &&
          new Set(questions.map(q=>q.question)).size===questions.length)
        const detail=questionDetail(questions.map(q=>({...q,isOther:true})))
        return this.flow.ask(id,detail,(decision,answers,guard)=>{
          if (decision!=='answer') return this.peer.reply(id,deny,guard)
          const values=Object.fromEntries(questions.map((q,i)=>[q.question,answers[i]]))
          this.peer.reply(id,{behavior:'allow',updatedInput:{questions,answers:values}},guard)
        })
      } catch { this.peer.reply(id,deny); return true }
    }
    const detail=toolRequest(this.target,{name:p.tool_name,input:p.input},
      {allow:['Read','Edit','Write'].includes(p.tool_name) && !p.agent_id && !p.blocked_path})
    // The precise input is retained only by this in-memory closure.
    return this.flow.ask(id,detail,(decision,_answers,guard)=>{
      this.peer.reply(id,decision==='allow'?{behavior:'allow',updatedInput:p.input}:deny,guard)
    })
  }
  interrupt() { if (this.active) return this.peer.call('interrupt') }
}
