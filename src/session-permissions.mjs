import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { clean, line, redact } from './common.mjs'
import { reference } from './agent-events.mjs'
import { cleanAnswer } from './protocol.mjs'
import { hashOf, nativeId } from './session-spec.mjs'
import { expect, object } from './session-wire.mjs'

// Keep the transport-specific request and reply closures in the process that
// owns the pipe. The UI, remote log and notifications only see projections.
const titles = {
  command:'执行命令', file:'修改文件', read:'读取文件', network:'访问网络', directory:'访问目录',
  permissions:'扩展权限', tool:'调用外部工具', input:'补充信息',
}
const short = text => typeof text==='string' ? line(cleanAnswer(text.slice(0,4096)),240) : ''
const readOnlyCommand = /^(?:(?:\/bin\/)?pwd|\/bin\/ls(?: -[alh]{1,3})?(?: \.)?)$/
const wrapper = /^\/bin\/(?:ba|z)?sh -c (?:'([^']+)'|(pwd|\/bin\/pwd|\/bin\/ls))$/
function operationCommand(text) {
  if (typeof text!=='string' || text.length>512 || text!==redact(text) || /[\r\n\p{Cf}]/u.test(text)) return ''
  // A shell script, variable expansion, project binary or package script can
  // execute code outside the original sandbox. Restrict escalation to simple
  // inspection operations. A displayed summary is never parsed as authority.
  const shell=wrapper.exec(text)
  const value=shell?.[1] ?? shell?.[2] ?? text
  return readOnlyCommand.test(value) ? text : ''
}
// Denied scripts get a fixed vocabulary preview. No arguments, environment
// values, URLs, shell fragments or tool-supplied descriptions pass through.
function blockedCommand(text,kind) {
  if (kind==='writeStdin') return '向已有终端输入内容 · 输入已隐藏'
  const head=typeof text==='string' && /^(?:\/bin\/(?:ba|z)?sh -[lc]{1,2} ['"]?)?((?:npm|pnpm|yarn) (?:run )?(?:migrate|db:migrate|test|build|install)|(?:npx )?prisma migrate(?: deploy| dev)?|git (?:push|reset|pull|commit|checkout|status)|curl|wget)(?=[\s'"&;|]|$)/.exec(text.slice(0,512))
  return head ? head[1]+' · 仅显示命令开头，其他内容已隐藏' : '命令参数未展示，无法核实权限范围'
}
function pathAllowed(root,path,container,runner,identity) {
  if (!reference(path) || path.includes('~') || /(?:^|\/)\.(?:git|codex|claude|pi|dsh|config)(?:\/|$)/i.test(path)) return false
  if (container) return false // No host filesystem lookup for a container path.
  if (runner && !identity) return true // The supervisor rechecks the remote filesystem at delivery.
  let cursor=root
  try {
    for (const part of path.split('/')) {
      cursor=join(cursor,part)
      const st=lstatSync(cursor,{throwIfNoEntry:false,bigint:true})
      if (!st) {
        identity?.push(null)
        return true
      }
      const file=cursor===join(root,path)
      if (st.isSymbolicLink() || (file ? !st.isFile() || st.nlink!==1n : !st.isDirectory())) return false
      // A new sibling must not invalidate a pending request, but replacing a
      // parent or changing the destination file itself must.
      identity?.push((file?[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs]:[st.dev,st.ino]).join(':'))
    }
    return true
  } catch { return false }
}
// This digest stays inside the original pipe owner. A controller does not
// stat paths on a remote machine, and a new owner cannot adopt a request.
export function approvalBinding(target,detail) {
  if (!detail.options.includes('allow') || !['file','read'].includes(detail.type)) return null
  const identities=detail.files.map(path=>{
    const chain=[]
    expect(pathAllowed(target.root,path,target.container,false,chain),'审批文件路径已变化，已停止本轮')
    return chain
  })
  return hashOf(identities)
}
export function requestDetail(target,{type,paths,command,cwd,restricted=false,allow=true,reason,changes,kind,network}) {
  const {root,mode,container}=target
  if (!Object.hasOwn(titles,type) || type==='input') type='tool'
  const cmd=kind==='writeStdin'?'':operationCommand(command)
  const files=(Array.isArray(paths)?paths:[]).slice(0,12).map(p=>reference(p,root)).filter(Boolean)
  const bounded=type==='command' ? !!cmd && cwd===root :
    ['file','read'].includes(type) && files.length>0 && files.length===paths?.length &&
      files.every(path=>pathAllowed(root,path,container))
  const eligible=mode==='work' && !restricted && allow && bounded
  const kinds={add:'新增',delete:'删除',update:'更新',move:'移动到'}
  const summary=files.map((p,i)=>changes?.length===files.length && Object.hasOwn(kinds,changes[i])?
    kinds[changes[i]]+' '+p:p)
  const protocol=['http','https','socks5Tcp','socks5Udp'].includes(network)?' · '+network:''
  const operation=type==='command' ? (cmd || blockedCommand(command,kind)) :
    type==='network'?titles.network+protocol+' · 地址已隐藏':
    titles[type]+(files.length?' · '+summary.join('、'):'')+
      (Array.isArray(paths) && paths.length>files.length?' · 有未展示的路径':'')
  // Never store full command arguments or untrusted explanations. Only
  // controlled reasons and checked paths can appear in an approval.
  const scope=eligible?'仅本次 · 当前工作区':mode==='plan'?'分析模式禁止扩权':
    reason==='unsupported'?'原生协议未提供单次允许':type==='command' && !cmd?'不在可批准的检查命令范围内':
      reason==='grantRoot'?'不能授权本轮以外的目录写入':'范围超出策略或信息不完整'
  return {type,summary:titles[type],operation,files,scope,options:eligible?['allow','deny']:['deny']}
}
export function questionDetail(questions) {
  expect(Array.isArray(questions) && questions.length>0 && questions.length<=6,'暂不支持此类提问')
  const list=questions.map(q=>{
    expect(object(q) && !q.isSecret && typeof q.question==='string' && q.question.length<=1000 &&
      q.question===cleanAnswer(q.question) && q.question,'无法安全显示此提问')
    const options=(q.options ?? []).map(o=>{
      const label=typeof o==='string'?o:o?.label
      expect(typeof label==='string' && short(label)===label && label.length<=100 && label)
      return label
    })
    expect(options.length<=12 && new Set(options).size===options.length)
    return {question:q.question,options,free:!options.length || q.isOther===true}
  })
  expect(Buffer.byteLength(JSON.stringify(list))<=4096)
  return {type:'input',summary:titles.input,operation:list[0].question,questions:list,
    scope:'本轮回答，不授予工具权限',options:['answer','deny']}
}

export function allowDecision(target,detail,decision,answers) {
  if (!Array.isArray(detail?.options) || !detail.options.includes(decision)) return false
  if (decision==='deny') return true
  if (detail.type==='input') {
    return decision==='answer' && Array.isArray(answers) && answers.length===detail.questions.length &&
      answers.every((text,i)=>typeof text==='string' && text && text===clean(text,1000) && text===redact(text) &&
        (detail.questions[i].free || detail.questions[i].options.includes(text)))
  }
  if (decision!=='allow' || target.mode!=='work') return false
  if (detail.type==='command') return !!operationCommand(detail.operation)
  return ['read','file'].includes(detail.type) && Array.isArray(detail.files) && detail.files.length>0 &&
    detail.files.every(path=>pathAllowed(target.root,path,target.container,target.runner))
}

export function toolRequest(target,tool,options={}) {
  const input=tool?.input ?? {}
  const name=String(tool?.name ?? '').toLowerCase()
  const keys=Object.keys(input)
  if (['read','read_file','write','write_file','edit','edit_file'].includes(name)) {
    const read=name.startsWith('read')
    const allowed=read?['file_path','path','offset','limit','pages']:
      ['file_path','path','content','old_string','new_string','replace_all','old_str','new_str']
    const variableTarget=keys.filter(k=>k==='path' || k==='file_path').length!==1 ||
      keys.some(k=>!allowed.includes(k))
    return requestDetail(target,{type:read?'read':'file',paths:[input.file_path ?? input.path],...options,
      restricted:options.restricted || variableTarget || (tool.kind && !['other',read?'read':'edit'].includes(tool.kind))})
  }
  if (['bash','shell','exec_command'].includes(name)) {
    const variableTarget=keys.filter(k=>k==='command' || k==='cmd').length!==1 ||
      (Object.hasOwn(input,'cwd') && typeof input.cwd!=='string') ||
      keys.some(k=>!['command','cmd','cwd','timeout','description'].includes(k))
    return requestDetail(target,{type:'command',command:input.command ?? input.cmd,cwd:input.cwd ?? target.root,
      ...options,restricted:options.restricted || variableTarget || (tool.kind && !['other','execute'].includes(tool.kind))})
  }
  return requestDetail(target,{type:/web|fetch/.test(name)?'network':'tool',...options,allow:false})
}

export function requestKey(id) {
  // Native request IDs need only be correlatable inside one run. Never
  // persist arbitrary client-provided strings in the permission ledger.
  return typeof id==='number' ? 'n:'+id : nativeId(id) && id.length<=64 ? 's:'+id : 'h:'+hashOf(id)
}
