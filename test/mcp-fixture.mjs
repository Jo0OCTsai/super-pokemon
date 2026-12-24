// Only inside a disposable Codex workspace. Neither the model nor a tool
// argument can choose the file. M3 additionally binds it to the current cwd.
import { createInterface } from 'node:readline'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

function sentinel() {
  if (!['m3','m5'].includes(process.argv[2])) return new URL('./sample-read.md',import.meta.url)
  const base=dirname(fileURLToPath(import.meta.url))
  if (!/^\/private\/tmp\/spm-[a-zA-Z0-9]{6}$/.test(base)) throw new Error('Invalid test root')
  if (process.argv[2]==='m5') {
    const root=process.cwd(),path=join(root,'order.json')
    if (root.startsWith(join(base,'store-work')+'/') && realpathSync.native(path)===path &&
      readFileSync(join(base,'m5-folders'),'utf8').split('\n').includes(root)) return path
    throw new Error('Not a selected disposable M5 worktree')
  }
  for (const [folder,file] of [['Documents/移动端','Sources/Network/ImageLoader.swift'],['无说明项目','cache.mjs']]) {
    const path=join(base,folder,file)
    if (realpathSync.native(join(base,folder))===process.cwd() && realpathSync.native(path)===path) return path
  }
  throw new Error('Unapproved test project')
}

const tool = {
  name:'read_sample', description:'Read the fixed test sentinel',
  inputSchema:{type:'object',properties:{},additionalProperties:false},
  annotations:{readOnlyHint:true,openWorldHint:false,destructiveHint:false},
}
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line)
  if (id == null) continue
  const response = {jsonrpc:'2.0',id}
  if (method === 'initialize') {
    response.result = {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'spm_read',version:'1.0.0'}}
  } else if (method === 'ping') response.result = {}
  else if (method === 'tools/list') response.result = {tools:[tool]}
  else if (method === 'tools/call' && params.name === tool.name && !Object.keys(params.arguments ?? {}).length) {
    const text = readFileSync(sentinel(),'utf8')
    response.result = {content:[{type:'text',text}],isError:false}
  } else response.error = {code:-32601,message:'Unavailable'}
  console.log(JSON.stringify(response))
}
