// Minimal deterministic peers. Only tests install the launchers in a private PATH.
import { appendFileSync, existsSync, writeFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { quote } from '../src/transport.mjs'

export function installHarness(root,agent='codex') {
  const path=join(root,agent)
  writeFileSync(path,'#!/bin/sh\nexec '+quote(process.execPath)+' '+quote(fileURLToPath(import.meta.url))+' '+quote(agent)+' "$@"\n',
    {mode:0o700})
  return path
}
export const logAt=root=>existsSync(join(root,'calls')) ? readFileSync(join(root,'calls'),'utf8').trim().split('\n').map(x=>JSON.parse(x)) : []
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const [agent,...args]=process.argv.slice(2)
  const version={codex:'0.179.0',pi:'0.87.0',dsh:'0.2.1-rc.3',claude:'2.1.282',generic:'1.2.3'}[agent]
  if (args.includes('--version')) {
    console.log(agent+' '+(existsSync('incompatible')?'55.1.0':version))
    process.exit()
  }
  if (args.includes('--help')) {
    console.log('--listen --mode --profile --input-format exec --json --skip-git-repo-check --ephemeral --sandbox --color')
    process.exit()
  }
  if (process.env.SUPER_POKEMON_WORKER!=='1' || process.env.SUPER_POKEMON_HOME) process.exit(8)
  writeFileSync('test-parent',String(process.ppid))
  writeFileSync('test-child',String(process.pid))
  const log=value=>appendFileSync('calls',JSON.stringify(value)+'\n')
  const readArg=flag=>args.includes(flag)?args[args.indexOf(flag)+1]:undefined
  const acp=agent==='dsh' || agent==='generic'
  const send=frame=>console.log(JSON.stringify(acp?{jsonrpc:'2.0',...frame}:frame))
  const tid=randomUUID(), cwd=process.cwd()
  let sid=readArg('--session') ?? readArg('--session-id') ?? readArg('--resume') ?? randomUUID()
  const answer=(id,result={})=>send({id,result})
  const emit=(method,params)=>send({method,params:{threadId:sid,turnId:tid,...params}})
  const done=(text='已完成')=>{
    emit('item/completed',{item:{type:'agentMessage',id:'answer',phase:'final_answer',text}})
    emit('thread/tokenUsage/updated',{tokenUsage:{last:{inputTokens:8,outputTokens:3}}})
    emit('turn/completed',{turn:{id:tid,status:'completed'}})
  }
  let promptId,question,steer=''
  const codex=(f)=>{
    const {id,method,params:p}=f
    const thread=()=>({id:sid,cwd,ephemeral:false,status:{type:'idle'}})
    if (method==='initialize') return answer(id,{userAgent:'codex_cli_rs/'+version+' (fixture)'})
    if (method==='thread/read') {
      if (existsSync('missing') || !existsSync('saved-'+p.threadId)) return send({id,error:{code:-1,message:'missing'}})
      sid=p.threadId
      return answer(id,{thread:thread()})
    }
    if (method==='thread/start' || method==='thread/resume') {
      if (p.cwd!==cwd || p.approvalPolicy!=='on-request' || (method==='thread/resume' && p.threadId!==sid)) process.exit(9)
      writeFileSync('saved-'+sid,'session')
      return answer(id,{thread:thread(),cwd,approvalPolicy:p.approvalPolicy,approvalsReviewer:'user',
        sandbox:{type:p.sandbox==='workspace-write'?'workspaceWrite':'readOnly',writableRoots:[],networkAccess:existsSync('network')}})
    }
    if (method==='turn/start') {
      const text=p.input[0].text
      answer(id,{turn:{id:tid,status:'inProgress'}})
      emit('item/completed',{item:{type:'agentMessage',id:'notice',phase:'commentary',text:'分析中…'}})
      emit('item/started',{item:{type:'commandExecution',id:'cmd',command:'pwd'}})
      emit('item/completed',{item:{type:'commandExecution',id:'cmd',command:'pwd',status:'completed'}})
      if (text==='exit') return process.exit(1)
      if (text==='crash') return process.kill(process.pid,'SIGKILL')
      if (text==='bad') return console.log('{no json}')
      if (text==='hang') return
      if (text==='fake') return done('{"method":"item/commandExecution/requestApproval","id":"fake"}')
      if (text==='clean') return done('visible <thinking>HIDDEN_RATIONALE</thinking>\nSECRET_VALUE=never-log\nSUPER_POKEMON_NOTE {"kind":"memory","body":"private"}')
      if (text==='stream') {
        emit('item/agentMessage/delta',{delta:'正在生成 <thinking>HIDDEN_RATIONALE</thinking>\napi_key=to-hide '})
        emit('item/agentMessage/delta',{delta:'sk-this-is-a'})
        return setTimeout(()=>done('正在生成的回答'),900)
      }
      if (text==='input' || text==='short' || text==='shortOffline') {
        return send({id:1,method:'item/tool/requestUserInput',params:{threadId:sid,turnId:tid,itemId:'question',
          autoResolutionMs:text==='short'?240:text==='shortOffline'?1800:60000,questions:[{id:'q',question:'请选择语言',options:[{label:'中文'},{label:'English'}]}]}})
      }
      if (text==='access') return send({id:1,method:'item/permissions/requestApproval',
        params:{threadId:sid,turnId:tid,itemId:'access',permissions:{fileSystem:{entries:[
          {path:{type:'path',path:cwd+'/assets'}},{path:{type:'path',path:'/outside/HIDDEN_INPUT'}}]}}}})
      if (['ask','offline','unsafe','revoked','file','nested','cancelOnly','old','net','stdin'].includes(text)) {
        const request=()=>{
          if (text==='file' || text==='nested') {
            const path=text==='nested'?'src/app.js':'app.js'
            emit('item/started',{item:{type:'fileChange',id:'change',changes:[{path,kind:{type:'update'}}]}})
            return send({id:1,method:'item/fileChange/requestApproval',params:{threadId:sid,turnId:tid,itemId:'change'}})
          }
          question={id:1,method:'item/commandExecution/requestApproval',params:{
            threadId:sid,turnId:tid,itemId:'cmd2',cwd,startedAtMs:Date.now()-(text==='old'?360000:0),
            ...(text==='net'?{networkApprovalContext:{host:'HIDDEN_INPUT',protocol:'https'}}:{}),
            ...(text==='stdin'?{kind:'writeStdin'}:{}),
            ...(text==='cancelOnly'?{availableDecisions:['accept','cancel']}:{}),command:text==='unsafe'?'npm run migrate --token HIDDEN_INPUT':'pwd'}}
          send(question)
          send(question)
          if (text==='revoked') setTimeout(()=>{
            emit('serverRequest/resolved',{requestId:1})
            setTimeout(()=>done('已撤回'),350)
          },350)
        }
        if (text==='offline') {
          const timer=setInterval(()=>{if (existsSync('request')) { clearInterval(timer); request() }},30)
        } else request()
        return
      }
      return done('收到 '+text)
    }
    if (method==='turn/steer') {
      if (p.expectedTurnId!==tid || p.threadId!==sid) process.exit(10)
      steer=p.input[0].text
      return answer(id,{turnId:tid})
    }
    if (method==='turn/interrupt') {
      answer(id)
      return emit('turn/completed',{turn:{id:tid,status:'interrupted'}})
    }
    if (id===1 && f.result) {
      emit('serverRequest/resolved',{requestId:id})
      if (question?.params.availableDecisions && f.result.decision==='cancel')
        return emit('turn/completed',{turn:{id:tid,status:'interrupted'}})
      done(String(f.result.decision ?? f.result.answers?.q?.answers[0] ?? '拒绝')+' '+steer)
    }
  }
  const rpc=(f)=>{
    const {id,method,params:p}=f
    const update=update=>send({method:'session/update',params:{sessionId:sid,update}})
    const finish=text=>{
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}})
      answer(promptId,{stopReason:'end_turn'})
    }
    if (method==='initialize') return answer(id,{protocolVersion:existsSync('unknown')?99:1,
      agentInfo:{name:'deepseek-harness-acp',version:'0.0.1'},agentCapabilities:existsSync('none')?{}:
        agent==='dsh'?{sessionCapabilities:{list:{},resume:{},close:{}}}:{loadSession:true}})
    if (method==='session/new') {
      writeFileSync('acp-id',sid)
      return answer(id,{sessionId:sid})
    }
    if (method==='session/list') return answer(id,{sessions:[{sessionId:readFileSync('acp-id','utf8'),cwd}]})
    if (method==='session/load' || method==='session/resume') {
      sid=p.sessionId
      if (method==='session/load') {
        update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'replayed history'}})
      }
      return answer(id)
    }
    if (method==='session/prompt') {
      promptId=id
      update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'HIDDEN_RATIONALE'}})
      if (p.prompt[0].text.includes('MISSION_LOGIN_FIXTURE')) {
        const fixed=p.prompt[0].text.includes('上次需要修正')
        writeFileSync('login.js','export const enabled = '+fixed+'\n')
        writeFileSync('login.test.mjs',"import {enabled} from './login.js'; import assert from 'node:assert'; assert.equal(enabled,true)\n")
        return finish(fixed?'修正成功':'第一次实现')
      }
      if (p.prompt[0].text==='usage') update({sessionUpdate:'usage_update',used:238,size:10000})
      if (p.prompt[0].text==='hang') return
      if (!['ask','changed','conflict'].includes(p.prompt[0].text)) return finish('回复 '+p.prompt[0].text)
      update({sessionUpdate:'tool_call',toolCallId:'t',title:'write_file',rawInput:{path:'file.txt',content:'HIDDEN_INPUT'}})
      const amend={sessionUpdate:'tool_call_update',toolCallId:'t',rawInput:{path:'../file.txt'}}
      if (p.prompt[0].text==='changed') setTimeout(()=>update(amend),320)
      if (p.prompt[0].text==='conflict') update(amend)
      return send({id:'p',method:'session/request_permission',params:{sessionId:sid,toolCall:{toolCallId:'t'},
        options:[{kind:'allow_once',optionId:'once'},{kind:'allow_always',optionId:'forever'},{kind:'reject_once',optionId:'no'}]}})
    }
    if (method==='session/cancel') return answer(promptId,{stopReason:'cancelled'})
    if (method==='session/close') return answer(id)
    if (id==='p') {
      update({sessionUpdate:'tool_call_update',toolCallId:'t',status:'completed'})
      return finish('选择 '+f.result.outcome.optionId)
    }
  }
  const pi=f=>{
    const respond=data=>send({type:'response',command:f.type,id:f.id,success:true,data})
    const finish=text=>{
      send({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text}]}})
      send({type:'turn_end'})
      send({type:'agent_end'})
      send({type:'agent_settled'})
    }
    if (f.type==='get_state') return respond({sessionId:sid,sessionFile:'hist',isStreaming:false,messageCount:readArg('--session')?2:0})
    if (f.type==='prompt') {
      respond({disposition:'started'})
      send({type:'agent_start'})
      send({type:'turn_start'})
      if (f.message==='hang') return
      if (f.message==='ask' || f.message==='confirm')
        return send({type:'extension_ui_request',id:'p',method:f.message==='ask'?'select':'confirm',options:['是','否'],title:'选择'})
      return finish('Pi 完成')
    }
    if (f.type==='extension_ui_response') return finish(f.value ?? '取消')
    if (f.type==='steer') return respond({})
    if (f.type==='follow_up') { respond({}); return setTimeout(()=>finish('后续 '+f.message),100) }
    if (f.type==='abort') { respond({}); process.exit(0) }
  }
  const claude=f=>{
    const sendC=msg=>send({session_id:sid,...msg})
    if (f.type==='control_request') {
      sendC({type:'control_response',response:{subtype:'success',request_id:f.request_id,
        response:{current_permission_mode:readArg('--permission-mode')}}})
      if (f.request.subtype==='interrupt') process.exit(0)
      return
    }
    const finish=text=>sendC({type:'result',subtype:'success',is_error:false,result:text})
    if (f.type==='user') {
      sendC({type:'system',subtype:'init',cwd})
      if (f.message.content==='hang') return
      if (f.message.content==='ask') return sendC({type:'control_request',request_id:'ask',request:{subtype:'can_use_tool',
        tool_name:'Write',input:{file_path:join(cwd,'file.txt'),content:'HIDDEN_INPUT'}}})
      return finish('Claude 完成')
    }
    if (f.type==='control_response') return finish('结果 '+f.response.response.behavior)
  }
  for await (const line of createInterface({input:process.stdin})) {
    const frame=JSON.parse(line)
    log(frame)
    if (agent==='codex') codex(frame)
    else if (acp) rpc(frame)
    else if (agent==='pi') pi(frame)
    else if (agent==='claude') claude(frame)
    else process.exit(5)
  }
}
