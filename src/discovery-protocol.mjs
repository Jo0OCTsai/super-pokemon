import { SessionPeer, object, expect } from './session-wire.mjs'
import { sessionCapabilities, sessionClientVersion, hashOf, nativeId } from './session-spec.mjs'
import { validDirectory } from './discovery-files.mjs'

export function recordTime(at) {
  return Number.isSafeInteger(at) && at>0 && at<=Date.now()+300000 ? at : null
}

// Only project a short-lived deduplication key, an absolute cwd and a time.
// Never propagate raw results, errors, notifications or server requests.
function projectPage(result,acp) {
  const rows=acp?result?.sessions:result?.data
  expect(Array.isArray(rows) && rows.length<=1000)
  const cursor=result.nextCursor
  expect(cursor==null || typeof cursor==='string' && cursor.length>0 && cursor.length<=4096)
  const records=[]
  for (const item of rows) {
    const id=acp?item?.sessionId:item?.id
    if (!nativeId(id) || !validDirectory(item.cwd)) continue
    if (!acp && (item.ephemeral!==false || item.parentThreadId!=null || item.attachedToThreadId!=null ||
      item.archived===true || !['cli','vscode','exec','mcp','appServer'].includes(item.source) ||
      item.environments!=null && (!Array.isArray(item.environments) || item.environments.some(e=>e?.environmentId!=='local')))) continue
    const at=acp ? (typeof item.updatedAt==='string' && item.updatedAt.length<=40 && /^\d{4}-\d\d-\d\dT/u.test(item.updatedAt)?Date.parse(item.updatedAt):null)
      : Number.isSafeInteger(item.updatedAt)?item.updatedAt*1000:null
    records.push({key:hashOf(id),cwd:item.cwd,at:recordTime(at)})
  }
  return {records,count:rows.length,cursor}
}

export async function listHistory(peer,{id,version,signal},onPage) {
  const acp=id==='dsh'
  expect(acp || id==='codex')
  const clientInfo={name:'super_pokemon',title:'Super Pokémon',version:sessionClientVersion}
  const hello=await peer.call('initialize',acp?{clientInfo,protocolVersion:1,clientCapabilities:{}}:{clientInfo})
  if (acp) {
    expect(hello?.protocolVersion===1 && hello.agentInfo?.name==='deepseek-harness-acp' &&
      object(hello.agentCapabilities) && sessionCapabilities('acp',hello.agentCapabilities).sessionList)
  } else {
    expect(typeof hello?.userAgent==='string' && hello.userAgent.includes('/'+version+' '))
    peer.notify('initialized',{})
  }
  const seen=new Set()
  let cursor,read=0
  for (let page=0;page<12;page++) {
    signal.throwIfAborted()
    const args=acp?{}:{limit:25,sortKey:'updated_at',sortDirection:'desc',archived:false,
      modelProviders:[],sourceKinds:['cli','vscode','appServer','exec'],useStateDbOnly:true}
    if (cursor) args.cursor=cursor
    const batch=projectPage(await peer.call(acp?'session/list':'thread/list',args),acp)
    signal.throwIfAborted()
    onPage(batch.records.slice(0,300-read),batch.count-batch.records.length)
    read+=batch.count
    cursor=batch.cursor
    if (!cursor || read>=300) return read>300 || !!cursor
    expect(!seen.has(cursor))
    seen.add(cursor)
  }
  return true
}

export function listDialog(options,onPage) {
  let peer,done=false,truncated=false
  return {
    start(stdin,_events,finish,stop) {
      peer=new SessionPeer(options.id==='codex'?'codex':'acp',stdin,{onError:stop})
      listHistory(peer,options,onPage).then(more=>{
        if (peer.closed) return
        done=true
        truncated=more
        finish()
      },stop)
    },
    write(chunk) { peer.write(chunk) },
    interrupt() { return false },
    dispose() { peer?.dispose() },
    end() { peer.end();expect(done);return truncated?'partial':'ok' },
  }
}
