import { describe } from './protocol.mjs'
import { sessionClientVersion, hashOf, nativeId, sessionCapabilities } from './session-spec.mjs'
import { toolRequest } from './session-permissions.mjs'
import { expect, object, SessionError } from './session-wire.mjs'

// ACP titles are for display. Trust only a configured peer's structured
// request, with one stable tool call and input. Do not keep the full input.
function projectTool(u) {
  const args=object(u.rawInput)?u.rawInput:{}
  const input=Object.create(null)
  if (Object.keys(args).length<=32) {
    for (const [k,v] of Object.entries(args)) {
      if (/^(file_path|path|command|cmd|cwd)$/.test(k)) input[k]=typeof v==='string' && v.length<=2200?v:null
      else input[k.slice(0,64)]=true
    }
  }
  return {name:typeof u.title==='string'?u.title.slice(0,160):'',kind:u.kind,input,
    digest:hashOf(args),multiple:!!u.locations?.length && (!Array.isArray(u.locations) ||
      u.locations.some(l=>l?.path!==(input.file_path ?? input.path)))}
}
function changed(tool,u) {
  return (u.title!=null && u.title!==tool.name) || (u.kind!=null && u.kind!==tool.kind) ||
    (u.rawInput!=null && hashOf(u.rawInput)!==tool.digest) ||
    (u.locations!=null && (!Array.isArray(u.locations) ||
      u.locations.some(l=>l?.path!==(tool.input.file_path ?? tool.input.path))))
}

// Only advertise the ACP facilities implemented here. Never open a terminal,
// read a client file or accept a server-supplied MCP command.
export class AcpSession {
  tools=new Map()
  answer=''
  constructor(context) { Object.assign(this,context) }
  async verifyListed(id,cwd) {
    const cursors=new Set()
    let cursor
    for (let i=0;i<128;i++) {
      const page=await this.peer.call('session/list',{cwd,...(cursor?{cursor}:{})})
      expect(Array.isArray(page?.sessions),'ACP 历史列表格式不符，未恢复')
      const found=page.sessions.filter(s=>s?.sessionId===id)
      if (found.length) return expect(found.length===1 && found[0].cwd===cwd,'ACP 历史的目录或身份不符，未恢复')
      cursor=page.nextCursor
      if(!cursor) break
      expect(typeof cursor==='string' && cursor.length<=4096 && !cursors.has(cursor))
      cursors.add(cursor)
    }
    throw new SessionError('ACP 未列出原生会话，请核对原目录和历史。未新建替代会话')
  }
  async run(text) {
    const {peer,flow,events,target}=this
    const init=await peer.call('initialize',{protocolVersion:1,clientCapabilities:{},
      clientInfo:{name:'super-pokemon',version:sessionClientVersion}})
    expect(init?.protocolVersion===1 && object(init.agentCapabilities),'不兼容的 ACP 版本或能力声明')
    if (target.agent==='dsh' && !target.custom) expect(init.agentInfo?.name==='deepseek-harness-acp','DSH ACP 身份不符')
    const caps=sessionCapabilities('acp',init.agentCapabilities)
    expect(caps.sessionResume,'ACP 未声明 resume 或 load，无法安全续接。可改用单次任务')
    this.canClose=object(init.agentCapabilities.sessionCapabilities?.close)
    const prior=flow.state.nativeId
    const cwd=target.root
    if (prior) {
      if (caps.sessionList) await this.verifyListed(prior,cwd)
      const method=object(init.agentCapabilities.sessionCapabilities?.resume)?'session/resume':'session/load'
      // Updates replayed during load are not new messages or approvals.
      const result=await peer.call(method,{sessionId:prior,cwd,mcpServers:[]},
        {reason:'原生 ACP 会话已丢失、被占用或工作区不匹配。未新建替代会话'})
      expect(object(result) && (result.sessionId==null || result.sessionId===prior))
      this.session=prior
    } else {
      const result=await peer.call('session/new',{cwd,mcpServers:[]},{reason:'ACP 无法创建会话，请检查模型、凭据和工作目录'})
      this.session=result?.sessionId
    }
    flow.ready(this.session,caps)
    events.session()
    const guard=await this.guard()
    const result=await peer.call('session/prompt',{sessionId:this.session,prompt:[{type:'text',text}]},
      {guard,onWrite:()=>{
        flow.running()
        events.begin()
        this.active=true
      },timeout:this.timeout,reason:'ACP 处理失败，请检查目标端 provider、模型、登录和权限'})
    this.active=false
    const success=result?.stopReason==='end_turn'
    events.end(success)
    if (this.canClose) await peer.call('session/close',{sessionId:this.session},{timeout:5000})
    if (!success) return this.finish(null,new SessionError(result?.stopReason==='cancelled'?'本轮已取消':'ACP 未正常完成本轮'))
    if (Number.isSafeInteger(result.usage?.inputTokens) && Number.isSafeInteger(result.usage?.outputTokens))
      flow.observedUsage()
    events.usage(result.usage,'inputTokens','outputTokens','cachedReadTokens','cachedWriteTokens')
    events.answer=this.answer
    if (events.answer) events.message()
    events.complete()
    this.finish(events.answer)
  }
  event({method,params:p}) {
    if (!this.active || method!=='session/update' || p?.sessionId!==this.session) return
    const u=p.update
    if (!object(u)) return
    const {events,target}=this
    if (u.sessionUpdate==='agent_message_chunk' && u.content?.type==='text' && typeof u.content.text==='string') {
      if (this.messageId && u.messageId && u.messageId!==this.messageId) {
        this.flow.visible(this.answer)
        this.answer=''
      }
      this.messageId=u.messageId
      expect(this.answer.length+u.content.text.length<=512*1024,'ACP 可见回答过长')
      this.answer+=u.content.text
      events.delta(u.content.text)
    }
    if (u.sessionUpdate==='usage_update' && Number.isSafeInteger(u.used) && Number.isSafeInteger(u.size) &&
        u.used>=0 && u.size>0) {
      this.flow.observedUsage()
      events.event('usage_updated',{metadata:{contextTokens:u.used,contextWindow:u.size}})
    }
    if (!['tool_call','tool_call_update'].includes(u.sessionUpdate) || !nativeId(u.toolCallId)) return
    const previous=this.tools.get(u.toolCallId)
    if (previous && changed(previous,u)) {
      previous.changed=true
      if (previous.request!==undefined) {
        // A server cannot replace the approved parameters in place.
        this.flow.revoke(previous.request)
        throw new SessionError('ACP 工具请求已变化，原审批失效，已中止本轮')
      }
    }
    if (u.sessionUpdate==='tool_call' && !previous) {
      if (this.answer) {
        this.flow.visible(this.answer)
        this.answer=''
      }
      expect(this.tools.size<4096)
      const tool=projectTool(u)
      this.tools.set(u.toolCallId,tool)
      events.tool(u.toolCallId,true,describe(tool.name,tool.input,target.root))
    }
    if (['completed','failed'].includes(u.status)) {
      events.tool(u.toolCallId,false,null,u.status)
      const tool=this.tools.get(u.toolCallId)
      if (tool) {
        tool.ended=true
        if (tool.request!==undefined) this.flow.revoke(tool.request)
      }
    }
  }
  request(id,method,p) {
    if (method!=='session/request_permission' || !this.active || p.sessionId!==this.session ||
        this.flow.state.stage!=='running') return false
    const info=p.toolCall
    const key=info?.toolCallId
    let tool=this.tools.get(key)
    const cancel={outcome:{outcome:'cancelled'}}
    const options=Array.isArray(p.options)?p.options:[]
    if (!nativeId(key) || !options.length || options.length>32 || !options.every(o=>nativeId(o?.optionId)) ||
        new Set(options.map(o=>o.optionId)).size!==options.length || tool?.ended || tool?.request!==undefined) {
      this.peer.reply(id,cancel)
      return true
    }
    const once=kind=>options.filter(o=>o.kind===kind).length===1 && options.find(o=>o.kind===kind).optionId
    const yes=once('allow_once'), no=once('reject_once')
    if (!tool) {
      expect(this.tools.size<4096)
      tool=projectTool(info)
      this.tools.set(key,tool)
    }
    const conflict=tool.changed || tool.multiple || changed(tool,info) ||
      ['completed','failed'].includes(info.status)
    const detail=toolRequest(this.target,tool,{allow:!!yes && !!no && !conflict,reason:yes?'':'unsupported'})
    tool.request=id
    return this.flow.ask(id,detail,(decision,_answers,guard)=>{
      const optionId=decision==='allow'?yes:decision==='deny'?no:null
      this.peer.reply(id,optionId?{outcome:{outcome:'selected',optionId}}:cancel,guard)
    })
  }
  interrupt() {
    if (this.active) this.peer.notify('session/cancel',{sessionId:this.session})
  }
}
