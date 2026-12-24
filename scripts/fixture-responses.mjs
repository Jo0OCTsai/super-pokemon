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
