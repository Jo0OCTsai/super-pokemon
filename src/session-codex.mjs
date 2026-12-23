import { sessionClientVersion, sessionCapabilities, nativeId, hashOf } from './session-spec.mjs'
import { requestDetail, questionDetail } from './session-permissions.mjs'
import { expect, object, SessionError, SessionDeclined } from './session-wire.mjs'
import { modelIssue } from './protocol.mjs'

const input = text => [{type:'text',text,text_elements:[]}]
const items = {
  agentMessage:'agent_message',commandExecution:'command_execution',fileChange:'file_change',
  webSearch:'web_search',mcpToolCall:'mcp_tool_call',collabAgentToolCall:'collab_tool_call',dynamicToolCall:'tool_call',
}
const missing = '原 Codex 线程不可用，请检查历史、工作目录和模型提供方。未新建替代线程'

function changesOf(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length>12) return {}
  const paths=[],changes=[]
  for (const c of rows) {
    const kind=c?.kind
    if (!['add','delete','update'].includes(kind?.type) ||
      Object.keys(kind).some(k=>k!=='type' && !(kind.type==='update' && k==='move_path'))) return {}
    paths.push(c.path)
    changes.push(kind.type)
    if (kind.move_path!=null) {
      paths.push(kind.move_path)
      changes.push('move')
    }
  }
  return {paths,changes,stamp:hashOf(rows)}
}

export class CodexSession {
  constructor(context) {
    Object.assign(this,context)
    this.changes=new Map()
    this.callbacks=new Map()
    this.completed=new Set()
    this.deferred=[]
  }
  async run(text) {
    const {peer,flow,target,events}=this
    const init=await peer.call('initialize',{clientInfo:{name:'super_pokemon',title:'Super Pokémon',version:sessionClientVersion}})
    expect(typeof init?.userAgent==='string' && init.userAgent.includes('/'+target.version+' '),'Codex App Server 版本不匹配')
    peer.notify('initialized',{})
    // Recheck in the peer that will actually resume the thread. Do this
    // before asking for any thread information or sending user input.
    await this.checkAccount?.(peer)
    const prior=flow.state.nativeId
    if (prior) {
      const {thread}=await peer.call('thread/read',{threadId:prior,includeTurns:false},{reason:missing})
      expect(thread?.id===prior && thread.cwd===target.root && !thread.ephemeral &&
        ['notLoaded','idle'].includes(thread.status?.type),missing)
    }
    const work=target.mode==='work'
    const settings={cwd:target.root,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:work?'workspace-write':'read-only'}
    const result=prior ?
      await peer.call('thread/resume',{threadId:prior,excludeTurns:true,...settings},{reason:missing}) :
      await peer.call('thread/start',{...settings,ephemeral:false})
    const {thread,sandbox}=result
    if (target.tool) {
      expect(result.modelProvider==='openai' && (!target.tool.model || result.model===target.tool.model),
        '会话的模型或服务商与接入时不同，未发送本轮消息')
    }
    expect(thread && !thread.ephemeral && thread.cwd===target.root && result.cwd===target.root &&
      !['active','systemError'].includes(thread.status?.type) && result.approvalPolicy===settings.approvalPolicy &&
      result.approvalsReviewer==='user' && sandbox?.type===(work?'workspaceWrite':'readOnly') &&
      sandbox.networkAccess===false && (!work || (Array.isArray(sandbox.writableRoots) &&
        sandbox.writableRoots.every(path=>path===target.root))),'Codex 返回的目录、沙箱或审批策略不匹配')
    this.thread=thread.id
    flow.ready(this.thread,sessionCapabilities('codex'))
    events.session()
    const guard=await this.guard()
    this.starting=true
    const {turn}=await peer.call('turn/start',{threadId:this.thread,input:input(text),
      clientUserMessageId:flow.state.turnId,approvalPolicy:'on-request',approvalsReviewer:'user'},{guard})
    expect(nativeId(turn?.id) && turn.status==='inProgress','Codex 未确认启动本轮')
    this.turn=turn.id
    events.begin()
    flow.running(this.turn)
    this.starting=false
    for (const fn of this.deferred) fn()
    this.deferred=[]
  }
  defer(fn) {
    expect(this.deferred.length<128,'Codex 未及时确认轮次')
    this.deferred.push(fn)
    return true
  }
  event(frame) {
    const {method,params:p}=frame
    if (!this.thread || p?.threadId!==this.thread || this.finished) return
    if (this.starting) return this.defer(()=>this.event(frame))
    const {events,flow}=this
    if (method==='serverRequest/resolved') return flow.revoke(p.requestId)
    if (!this.turn || (p.turnId ?? p.turn?.id)!==this.turn) return
    if (method==='thread/tokenUsage/updated') events.usage(p.tokenUsage?.last,'inputTokens','outputTokens','cachedInputTokens')
    if (method==='item/agentMessage/delta') events.delta(p.delta)
    if (method==='item/started' || method==='item/completed') {
      const item=p.item
      if (!object(item) || !Object.hasOwn(items,item.type) || !nativeId(item.id)) return
      const start=method==='item/started'
      if (item.type==='fileChange' && start) {
        expect(this.changes.size<256)
        const changes=changesOf(item.changes)
        expect(!this.changes.has(item.id) || this.changes.get(item.id).stamp===changes.stamp,
          'Codex 文件变更已替换，原审批失效')
        this.changes.set(item.id,changes)
      }
      if (!start) {
        expect(this.completed.size<8192)
        this.completed.add(item.id)
        for (const callback of this.callbacks.get(item.id) || []) flow.revoke(callback)
      }
      const projected={id:item.id,type:items[item.type],status:item.status,exit_code:item.exitCode,
        command:item.command,text:item.text,phase:item.phase,
        changes:item.changes?.map(c=>({path:c.path,kind:c.kind?.type}))}
      if (!start && item.type==='agentMessage' && item.phase==='commentary' && !events.seen.has('item.completed:'+item.id))
        flow.visible(item.text)
      events.codex({type:start?'item.started':'item.completed',item:projected})
    }
    if (method==='turn/completed') {
      this.finished=true
      if (p.turn.status!=='completed' || p.turn.error || events.failure) {
        if (p.turn.status==='failed') this.onIssue?.(modelIssue(p.turn.error?.message) || 'unknown')
        events.end(false)
        if (p.turn.status==='interrupted' && flow.state.requests.some(a=>a.detail.onDeny==='interrupt' &&
          a.decision==='deny' && ['written','resolved'].includes(a.delivery))) return this.finish(null,new SessionDeclined())
        return this.finish(null,new SessionError(p.turn.status==='interrupted'?'本轮已中断':'Codex 未完成本轮，请核对模型、权限和上下文'))
      }
      events.codex({type:'turn.completed'})
      this.finish(events.answer)
    }
  }
  request(id,method,p) {
    if (p.threadId!==this.thread || !this.thread || this.finished) return false
    if (this.starting) return this.defer(()=>{ if (!this.request(id,method,p)) this.peer.unsupported(id) })
    if (this.flow.state.stage!=='running' || p.turnId!==this.turn || !nativeId(p.itemId)) return false
    const {target,flow,peer}=this
    if (this.completed.has(p.itemId)) return false
    const ids=this.callbacks.get(p.itemId) ?? []
    ids.push(id)
    this.callbacks.set(p.itemId,ids)
    if (method==='item/tool/requestUserInput') {
      const questions=p.questions
      try {
        expect(Array.isArray(questions) && questions.every(q=>nativeId(q?.id)) &&
          new Set(questions.map(q=>q.id)).size===questions.length)
        const detail=questionDetail(questions)
        return flow.ask(id,detail,(decision,answers,guard)=>{
          const entries=decision==='answer'?questions.map((q,i)=>[q.id,{answers:[answers[i]]}]):[]
          peer.reply(id,{answers:Object.fromEntries(entries)},guard)
        },Number.isSafeInteger(p.autoResolutionMs)?Math.max(0,p.autoResolutionMs):undefined)
      } catch { peer.reply(id,{answers:{}}); return true }
    }
    const allow=p.availableDecisions==null || (Array.isArray(p.availableDecisions) && p.availableDecisions.includes('accept'))
    const restricted=p.additionalPermissions!=null || (p.environmentId!=null && p.environmentId!=='local') ||
      p.grantRoot!=null || p.networkApprovalContext!=null
    let detail
    if (method==='item/commandExecution/requestApproval') {
      detail=requestDetail(target,{type:p.networkApprovalContext?'network':'command',command:p.command,cwd:p.cwd,
        kind:p.kind,network:p.networkApprovalContext?.protocol,
        restricted:restricted || (p.kind!=null && p.kind!=='command'),allow})
    } else if (method==='item/fileChange/requestApproval') {
      const {paths,changes}=this.changes.get(p.itemId) ?? {}
      detail=p.grantRoot!=null ?
        requestDetail(target,{type:'directory',paths:[p.grantRoot],reason:'grantRoot',allow:false}) :
        requestDetail(target,{type:'file',paths,changes,restricted,allow})
    } else if (method==='item/permissions/requestApproval') {
      const fs=p.permissions?.fileSystem
      const net=p.permissions?.network?.enabled
      const paths=[fs?.read,fs?.write,fs?.entries].filter(Array.isArray).flat()
        .map(e=>typeof e==='string'?e:e?.path?.type==='path'?e.path.path:null)
      detail=requestDetail(target,{type:fs && !net?'directory':net && !fs?'network':'permissions',paths,allow:false})
      return flow.ask(id,detail,(_decision,_answers,guard)=>peer.reply(id,{permissions:{},scope:'turn'},guard),
        undefined,p.startedAtMs)
    } else return false
    const decline=!Array.isArray(p.availableDecisions) || p.availableDecisions.includes('decline')
    if (!decline) {
      detail.onDeny='interrupt'
      detail.scope+=' · 拒绝会停止本轮'
    }
    return flow.ask(id,detail,(decision,_answers,guard)=>{
      const value=decision==='allow'?'accept':decision==='cancel' || !decline?'cancel':'decline'
      peer.reply(id,{decision:value},guard)
    },undefined,p.startedAtMs)
  }
  async append(cmd,guard) {
    const result=await this.peer.call('turn/steer',{threadId:this.thread,expectedTurnId:this.turn,
      clientUserMessageId:cmd.id,input:input(cmd.text)},{guard})
    expect(result?.turnId===this.turn)
  }
  interrupt() {
    if (this.turn && !this.finished) return this.peer.call('turn/interrupt',{threadId:this.thread,turnId:this.turn})
  }
}
