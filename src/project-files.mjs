import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { line, redact } from './common.mjs'

// Marker checks never open the files, run Git, or follow a link to a manifest.
const types = new Map([
  ['.git','Git'], ['package.json','Node.js'], ['go.mod','Go'], ['pyproject.toml','Python'],
  ['Cargo.toml','Rust'], ['pom.xml','Maven'], ['Package.swift','Swift'], ['build.gradle','Gradle'],
  ['build.gradle.kts','Gradle'], ['composer.json','PHP'], ['pubspec.yaml','Dart'], ['Gemfile','Ruby'],
  ['CMakeLists.txt','CMake'], ['mix.exs','Elixir'], ['deno.json','Deno'], ['requirements.txt','Python'],
])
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
  const stacks=[...new Set(markers.filter(m=>m!=='.git').map(m=>types.get(m)))]
  const type=stacks.join(' / ') || (markers.length?'Git':'普通文件夹')
  return {markers,type,gitFile}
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
