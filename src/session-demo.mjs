import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { check, now } from './common.mjs'
import { sessionCapabilities } from './session-spec.mjs'
import { Interaction } from './session-interaction.mjs'
import { questionDetail, requestDetail } from './session-permissions.mjs'
import { SessionError } from './session-wire.mjs'
import { ExecutionTimeout } from './process.mjs'

// Only seedDemo's temporary store can reach this simulation. It uses the same
// outbox, expiration, approval projections and scheduler as a live session.
export async function demoSession(store,session,target,text,hooks,emit,signal,deadline) {
  check(store.demo===true,'仅限临时演示库')
  const flow=new Interaction(session,target,hooks,deadline)
  const caps=sessionCapabilities(target.protocol,{sessionCapabilities:{resume:{},list:{}}})
  const extras=[]
  const adapter={append:async c=>{
    extras.push(c.text)
    flow.visible('收到补充要求，我会在这一轮里一起检查。')
  }}
  const wait=async ms=>{
    const until=now()+ms
    do {
      await delay(100,undefined,{signal})
      if (now()>=deadline) throw new ExecutionTimeout()
      if (!store.one('SELECT offline FROM managed_sessions WHERE id=?',session.sessionId)?.offline)
        await flow.tick(adapter)
    } while (now()<until)
  }
  try {
    if (session.nativeId && /演示恢复异常/.test(text)) {
      await wait(500)
      throw new SessionError('演示 · 暂时无法核实原生会话，未重发消息。请核对目标后恢复。')
    }
    flow.ready(session.nativeId ?? randomUUID(),caps)
    emit({type:'session_started'})
    flow.running()
    emit({type:'turn_started'})
    flow.visible(session.position===1?'正在查看认证入口和现有测试。可以现在追加要求。':'我会沿用前面的上下文，继续核对异常和边界条件。')
    for (const [n,path] of ['src/auth.ts','test/login.test.ts'].entries()) {
      const tool={toolCallId:'t'+(n+1),metadata:{action:'read',path}}
      emit({type:'tool_started',...tool})
      await wait(1200)
      emit({type:'tool_completed',status:'completed',...tool})
    }
    let decision
    const ask=/提问|问我|补充信息/.test(text) && target.protocol!=='acp'
    if (ask || (caps.approvals && (session.position===1 || /审批|请求|授权/.test(text)))) {
      const detail=ask?questionDetail([{question:'希望优先检查哪种登录方式？',options:['邮箱','GitHub OAuth']}]):
        requestDetail(target,{type:'file',paths:['src/auth.ts']})
      flow.ask(1,detail,(choice,answers)=>{decision=choice==='answer'?answers[0]:choice})
      while (!decision) await wait(100)
    }
    if (decision==='allow') {
      const tool={toolCallId:'t3',metadata:{action:'edit',path:'src/auth.ts'}}
      emit({type:'tool_started',...tool})
      await wait(900)
      emit({type:'tool_completed',status:'completed',...tool})
      emit({type:'file_changed',...tool})
    }
    flow.delta('演示 · '+(decision==='deny'?'已跳过修改。':'已完成检查。'))
    await wait(410)
    flow.delta('正在整理测试建议…')
    await wait(440)
    emit({type:'message_completed'})
    emit({type:'turn_completed'})
    emit({type:'agent_completed'})
    const first=store.one(`SELECT m.body FROM session_messages m JOIN session_turns t ON t.id=m.turn
      WHERE t.session=? AND m.ref='prompt' ORDER BY t.position LIMIT 1`,session.sessionId)
    return '演示 · '+(ask?'已收到答复，继续检查登录流程。':decision==='allow'?'已模拟更新认证入口和验证测试。':
      decision==='deny'?'已跳过修改，仅给出检查建议。':'已完成检查。')+
      (session.position>1?'\n\n仍沿用第一轮需求「'+first.body.slice(0,80)+'」。':'')+
      (extras.length?'\n\n已纳入补充要求「'+extras.join('、').slice(0,160)+'」。':'')+
      '\n\n建议覆盖凭据无效和回调超时两条路径。\n\n```js\nassert.equal(response.status, 401)\n```\n\n本次仅演示交互，没有连接模型或改动项目。'
  } finally { flow.end() }
}
