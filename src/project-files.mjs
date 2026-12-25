import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { line, redact, registeredRoot } from './common.mjs'

// Marker checks never open the files, run Git, or follow a link to a manifest.
const types = new Map([
  ['.git','Git'], ['package.json','Node.js'], ['go.mod','Go'], ['pyproject.toml','Python'],
  ['Cargo.toml','Rust'], ['pom.xml','Maven'], ['Package.swift','Swift'], ['build.gradle','Gradle'],
  ['build.gradle.kts','Gradle'], ['composer.json','PHP'], ['pubspec.yaml','Dart'], ['Gemfile','Ruby'],
  ['CMakeLists.txt','CMake'], ['mix.exs','Elixir'], ['deno.json','Deno'], ['requirements.txt','Python'],
])
export const markerNames=Object.freeze([...types.keys()])
export function markerInfo(markers,gitFile=false) {
  const stacks=[...new Set(markers.filter(m=>m!=='.git').map(m=>types.get(m)))]
  const type=stacks.join(' / ') || (markers.length?'Git':'普通文件夹')
  return {markers,type,gitFile}
}
export function projectMarkers(root) {
  const markers=[]
  let gitFile=false
  for (const name of types.keys()) {
    try {
      const file=lstatSync(join(root,name),{throwIfNoEntry:false})
      if (file?.isFile() || name==='.git' && file?.isDirectory()) {
        markers.push(name)
        if (name==='.git') gitFile=file.isFile()
      }
    } catch { /* A missing or protected marker does not exclude an ordinary folder. */ }
  }
  return markerInfo(markers,gitFile)
}

const plain = text => typeof text==='string' && redact(text)===text &&
  !/[<>`{}\[\]]|:\/\/|已隐藏|\uFFFD/u.test(text) ? line(text,300) : ''

// Without explicit tags, prefer words occurring in the project's own
// description. A language, build marker or directory alone has no role.
let words
const common=new Set(('这个 这是 一个 通过 负责 用于 提供 支持 可以 实现 项目 软件 模块 工具 应用 系统 进行 以及 相关 主要 客户 业务 工作 文件 服务 '+
  'this that for the and with project using from about simple install service application tool package').split(' '))
function suggestedWords(summary) {
  words??=new Intl.Segmenter('zh-CN',{granularity:'word'})
  return Array.from(words.segment(summary)).filter(t=>t.isWordLike && !common.has(t.segment.toLowerCase())).map(t=>t.segment)
}

function prose(text='') {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u,'')
    .split(/^\s*(?:```|~~~)/mu,1)[0].split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
}
const roleLabel=/^(?:项目职责|职责|项目简介|项目用途|用途|project (?:description|purpose))\s*[:：]/iu
const keywordLabel=/^(?:项目关键词|关键词|标签|(?:project )?keywords?)\s*[:：]/iu
const setupLine=/^(?:安装|使用方法|快速开始|运行|npm |yarn |pnpm |curl |git |pip |go |make |sudo |install|usage|getting started)/iu

// These suggestions are produced only after the user selected this root.
// In instruction files require explicit project-level labels. Never treat
// the agent's role or its commands as a description of the product.
export function projectProfile(info, docs, manifest) {
  const lines=info.refs.filter(r=>r.startsWith('README')).flatMap(r=>prose(docs[r]))
  const explicitProject=['AGENTS.md','CLAUDE.md','docs/architecture.md'].flatMap(r=>prose(docs[r]))
    .filter(s=>/^(?:项目|project )/iu.test(s))
  const descriptions=[...lines,...explicitProject]
  const role=descriptions.find(s=>roleLabel.test(s))
  const title=lines.find(s=>/^#\s+/u.test(s))
  const lead=lines.find(s=>/^[\p{L}\p{N}]/u.test(s) &&
    !keywordLabel.test(s) && !roleLabel.test(s) && !setupLine.test(s) && plain(s))
  let pkg
  try { pkg=JSON.parse(manifest) } catch { /* absent, oversized or invalid */ }
  const description=plain(pkg?.description)
  const summary=plain(role?.replace(/^[^:：]+[:：]\s*/u,'')) || description || plain(lead) ||
    (title?.slice(2).length>info.label.length+5?plain(title.slice(2)):'')
  const tags=descriptions.find(s=>keywordLabel.test(s))
  const explicit=tags?.replace(/^[^:：]+[:：]\s*/u,'').split(/[\s,，、]+/u) ?? []
  const generic=/^(?:demo|test|project|app|api|node|node\.js|javascript|typescript|python|web|前端|后端|项目|开发|应用|测试)$/i
  const terms=[...explicit,...(Array.isArray(pkg?.keywords)?pkg.keywords:[])]
  const tagsFrom=items=>[...new Set(items.map(plain).filter(t=>/^[\p{L}][\p{L}\p{N}._-]{1,31}$/u.test(t) && !generic.test(t)))].slice(0,4)
  let keywords=tagsFrom(terms)
  if (!keywords.length && summary) keywords=tagsFrom(suggestedWords(summary))
  const basis=[...info.refs,...info.markers]
  return {...info,summary,keywords:keywords.join('，'),basis}
}

// The starter uses only registered descriptions and fixed top-level markers.
// It never enumerates directories, runs Git, opens source files or calls AI.
export function taskIdeas(space) {
  const info=space.kind==='local' && registeredRoot(space.root)?projectMarkers(space.root):null
  const docs=space.policy==='hybrid'?space.refs:[]
  const readme=docs.find(name=>/^README\b/i.test(name))
  const marker=info?.markers.find(name=>name!=='.git')
  const software=marker || info?.markers.length || docs.some(r=>/AGENTS|CLAUDE|CONTRIBUTING|architecture/.test(r)) ||
    /代码|源码|构建|研发|开发|程序|应用|客户端|前端|移动端|后端|服务端/.test(space.summary)
  const suggestions=!software?[
    ['概括资料','总结现有资料的主要内容，指出每份资料的用途。'],
    ['整理待办','根据现有资料整理未完成事项，区分明确约定和仍需确认的安排。'],
    ['找出缺口','找出资料中相互矛盾或缺失的信息，列出需要核实的问题。'],
  ]:readme?[
    ['了解项目','对照 '+readme+' 和源码，梳理主要功能、代码结构和关键入口。'],
    ['启动与测试','核对启动方式和测试方法，标出文档与实际配置不一致的地方。'],
    ['模块依赖','选取一条核心功能路径，梳理主要模块、依赖关系和相关测试。'],
  ]:[
    ['从源码入手','根据'+(marker?marker+' 和':'构建清单和')+'源码梳理项目用途，列出仍需核实的事项。'],
    ['定位入口','找出主要运行入口、核心模块和一个可以跟读的调用链。'],
    ['查找测试','找出一项能用已有测试验证的行为，以及尚未覆盖的边界。'],
  ]
  return suggestions.map(([title,text])=>({title,prompt:text+' 只读分析，附可核对的文件路径和行号，不确定的地方请标明。不要修改文件或调用外部服务。'}))
}
