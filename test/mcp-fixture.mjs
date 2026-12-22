// Copied to the disposable Codex workspace. This test-only stdio server can
// read one adjacent sentinel. It accepts no file names or other tool inputs.
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'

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
    const text = readFileSync(new URL('./sample-read.md',import.meta.url),'utf8')
    response.result = {content:[{type:'text',text}],isError:false}
  } else response.error = {code:-32601,message:'Unavailable'}
  console.log(JSON.stringify(response))
}
