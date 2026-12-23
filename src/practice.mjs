import { join } from 'node:path'
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { atomicWrite, check, clean, redact } from './common.mjs'
import { temporaryDemo } from './demo.mjs'
import { excerpt, saveSpace } from './spaces.mjs'

const folder = '周末漫游'
const plan = '下周计划.md'
const original = '# 下周计划\n\n待安排'
const documents = [
  { name:'产品需求.md', lines:['# 周末漫游 · 产品需求','让徒步者在山里也能查看收藏的路线。',
    '收藏路线已上线。','无网络时应能打开已下载的地图。','信号恢复后，应能从中断处继续下载。'] },
  { name:'开发计划.md', lines:['# 本周进度','已完成 · 收藏和取消收藏路线。',
    '进行中 · 地图已能下载，离线打开仍是空白。','待开发 · 中断后只能从头下载，尚未支持断点续传。'] },
]
const findings = [
  { title:'离线查看地图', detail:'地图可以下载，但断网后打开仍是空白。', lines:[4,3],
    work:'修复离线地图空白', test:'断网打开已下载的地图，路线仍清晰可见' },
  { title:'下载中断后继续', detail:'恢复信号后还得从头下载。', lines:[5,4],
    work:'支持地图断点续传', test:'下载一半时断网，恢复后从原进度继续' },
]
function task(text) {
  const value = clean(text,301)
  check(value && value.length<=300 && redact(value)===value,'请用 1 至 300 字描述练习目标，不要填写账号或密钥。')
  return value
}
function propose(prompt) {
  check(/计划|下周|下个?(?:星期|礼拜)|安排|排期|验收|优先|周[一二三四五]|清单|续传|地图|plan|next week/i.test(prompt) &&
    !/下个?月|下季度|明年|next month/i.test(prompt),
    '这个离线示例只会整理下周计划。试试「请列出下周计划，写清验收方法」。')
  // Both “先安排续传” and “把续传排在前面” are suggested in the UI.
  // Keep the priority and its subject in the same clause.
  const priority = prompt.split(/[，,。；;！!\n]/)
    .filter(part=>/先|提前|第一|前面|最前/.test(part) && !/不(?:要|用)?优?先/.test(part))
    .map(part=>part.match(/续传|中断|恢复|离线/)?.[0]).find(Boolean)
  const list = [...findings]
  if (priority && priority!=='离线') list.reverse()
  const only = /只(?:做|写|安排|保留|列|处理|计划|排)?[^，。]{0,10}?(续传|中断|离线)/.exec(prompt)
  const items = only ? [findings[/续传|中断/.test(only[1]) ? 1 : 0]] : list
  const verify = /验收|检查|验证|测试/.test(prompt) && !/不.{0,4}(验收|检查|验证|测试)/.test(prompt)
  return ['# 下周计划','',...items.flatMap((item,index)=>[
    '- '+(index?'周三至周四':'周一至周二')+' · '+item.work,
    ...(verify?['  验收 · '+item.test]:[]),
  ]),'- 周五 · 复查结果，记录遗留问题'].join('\n')
}

// No live Store, daemon, adapter, project path or model is accepted here.
// Each action consumes a revision so a late click cannot approve a new plan.
export function startPractice() {
  const demo = temporaryDemo(true)
  const root = join(demo.store.home,folder)
  const target = join(root,plan)
  let closed = false
  function close() {
    closed = true
    demo.close()
  }
  try {
    mkdirSync(root,{mode:0o700})
    const identity = lstatSync(root,{bigint:true})
    const refs = documents.map(doc=>doc.name)
    for (const doc of documents) writeFileSync(join(root,doc.name),doc.lines.join('\n')+'\n',{flag:'wx',mode:0o600})
    writeFileSync(target,original+'\n',{flag:'wx',mode:0o600})
    saveSpace(demo.store,{id:'walk',label:folder,root,refs,policy:'hybrid'})
    const state = { simulated:true, folder, files:refs, plan, phase:'ask', revision:randomUUID(), rejected:false }
    const invalid = '示例文件已变化，请退出后重新练习。'
    function read(name,expected) {
      const current = lstatSync(root,{bigint:true,throwIfNoEntry:false})
      check(current?.isDirectory() && current.dev===identity.dev && current.ino===identity.ino &&
        realpathSync(root)===root,invalid)
      const file = lstatSync(join(root,name),{throwIfNoEntry:false})
      check(file?.isFile() && file.nlink===1 && file.size===Buffer.byteLength(expected+'\n'),invalid)
      const body = excerpt(root,name)
      check(body===expected,invalid)
      return body
    }
    function source(index) {
      const doc = documents[index]
      return read(doc.name,doc.lines.join('\n')).split('\n')
    }
    const verifySources=()=>documents.forEach((_,i)=>source(i))
    function next({ action, revision, prompt, file, item }) {
      check(!closed && revision===state.revision,'练习已更新，请查看当前步骤。')
      const phase = state.phase
      if (action==='ask' && phase==='ask') {
        const text = task(prompt)
        check(/待办|进度|进展|剩下|剩余|没.{0,4}(?:完成|做|干完|收尾|开发|实现|处理|解决|上线)|(?:未|待)(?:完成|做|开发|解决|实现|处理|上线)|还(?:有|需|差|欠)|遗漏|要做什么|to[- ]?do|unfinished|pending|what.*left/i.test(text),
          '这个示例可以找出未完成的工作。试试「这个项目还有哪些待办？」')
        verifySources()
        state.question = text
        state.findings = findings.map(({title,detail,lines})=>({title,detail,lines}))
        state.phase = 'findings'
      } else if (action==='source' && phase==='findings') {
        check(Number.isInteger(file) && documents[file] && Number.isInteger(item) && findings[item],'请选择示例中的文件依据。')
        state.source = { file, item, lines:source(file), highlight:findings[item].lines[file] }
      } else if (action==='plan' && (phase==='findings' || phase==='denied')) {
        check(state.source,'先点一处文件依据，核对原文。')
        const text = task(prompt)
        const proposed = propose(text)
        verifySources()
        state.before = read(plan,original)
        state.request = text
        state.after = proposed
        state.phase = 'permission'
      } else if (action==='deny' && phase==='permission') {
        read(plan,original)
        state.rejected = true
        state.phase = 'denied'
      } else if (action==='allow' && phase==='permission') {
        verifySources()
        read(plan,state.before)
        atomicWrite(target,state.after+'\n')
        state.after = read(plan,state.after)
        state.phase = 'review'
      } else if (action==='confirm' && phase==='review') {
        read(plan,state.after)
        close()
        state.phase = 'complete'
      } else throw new Error('当前步骤不能执行这项操作。')
      state.revision = randomUUID()
      return structuredClone(state)
    }
    return { view:structuredClone(state), next, close }
  } catch (error) {
    close()
    throw error
  }
}
