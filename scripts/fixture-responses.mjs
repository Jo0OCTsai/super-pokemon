// Fixed SSE replies for disposable loopback tests only.
export function respond(res,call,text,id) {
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const stream=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
  const response={id:'resp_spm'+id,object:'response',status:'in_progress',output:[],model:'gpt-5'}
  const item=call?{id:'fc_fixture',type:'function_call',call_id:'call_read',status:'completed',...call}:
    {id:'msg_spm'+id,type:'message',role:'assistant',content:[{type:'output_text',text,annotations:[]}],status:'completed'}
  stream('response.created',{response})
  stream('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',...(call?{arguments:''}:{content:[]})}})
  if (call) stream('response.function_call_arguments.delta',{output_index:0,item_id:item.id,delta:call.arguments})
  else stream('response.output_text.delta',{output_index:0,item_id:item.id,content_index:0,delta:text})
  stream('response.output_item.done',{item,output_index:0})
  stream('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:11,output_tokens:6,total_tokens:17}}})
  res.end()
}

export const shield=`(version 1)(allow default)
(deny network-inbound network-outbound)
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.akd"))
(deny file-read* file-write* (regex #"^/Users/[^/]+/(Library/(Keychains|Application Support)|[.](claude|dsh|codex|pi|zcode|qoder|ssh|aws|config))(/|$)"))
(allow network-inbound network-outbound (local ip "localhost:*")(remote ip "localhost:*"))`

export function chat(req,res,body,answer,tool) {
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  if (req.url.endsWith('/messages')) {
    const stream=(type,data={})=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
    const message={id:'msg_spm',role:'assistant',type:'message',model:JSON.parse(body).model,content:[],stop_reason:null,
      stop_sequence:null,usage:{input_tokens:11,output_tokens:1,cache_creation_input_tokens:0,cache_read_input_tokens:0}}
    stream('message_start',{message})
    const content_block=tool?{type:'tool_use',id:'toolu_fixture',name:tool.name,input:{}}:{type:'text',text:''}
    const delta=tool?{type:'input_json_delta',partial_json:tool.arguments}:{type:'text_delta',text:answer}
    stream('content_block_start',{index:0,content_block})
    stream('content_block_delta',{index:0,delta})
    stream('content_block_stop',{index:0})
    stream('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:6}})
    stream('message_stop')
    return res.end()
  }
  const base={id:'chatcmpl_spm',object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'spm-test'}
  const content=tool?{tool_calls:[{index:0,id:'call_fixture',type:'function',function:tool}]}:{content:answer}
  for (const choice of [{delta:{role:'assistant',...content},finish_reason:null},{delta:{},finish_reason:tool?'tool_calls':'stop'}])
    res.write('data: '+JSON.stringify({...base,choices:[{index:0,...choice}]})+'\n\n')
  res.end('data: [DONE]\n\n')
}
