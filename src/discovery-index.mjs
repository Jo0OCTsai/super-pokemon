// Only metadata from known, ordinary SQLite tables. This module is also used
// on the selected execution node, so it depends exclusively on Node builtins.
import { lstatSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'

function expect(value) {
  if (!value) throw new Error('index')
}

function indexFile(path) {
  const st=lstatSync(path,{throwIfNoEntry:false,bigint:true})
  if (!st) return null
  expect(st.isFile() && st.nlink===1n && realpathSync.native(path)===path)
  return {id:st.dev+':'+st.ino,size:st.size,mtime:st.mtimeNs}
}

function columns(db,name) {
  const entry=db.prepare('SELECT type FROM pragma_table_list WHERE schema=? AND name=?').get('main',name)
  if (!entry) return null
  expect(entry.type==='table')
  const fields=db.prepare('SELECT name,hidden FROM pragma_table_xinfo(?)').all(name)
  expect(fields.every(c=>!c.hidden))
  return new Set(fields.map(c=>c.name))
}

function projectQuery(db,kind) {
  const zcode=kind==='zcode'
  const table=zcode?'session':'threads',path=zcode?'directory':'cwd',time=zcode?'time_updated':'updated_at'
  const fields=columns(db,table)
  expect(fields && ['id',path,time].every(key=>fields.has(key)))
  const filters=["typeof(id)='text' AND length(CAST(id AS BLOB)) BETWEEN 1 AND 160",
    "typeof("+path+")='text' AND length(CAST("+path+" AS BLOB)) BETWEEN 2 AND 8192"]
  let workspace='NULL'
  if (zcode) {
    for (const name of ['parent_id','time_deleted','time_archived']) if (fields.has(name)) filters.push(name+' IS NULL')
    if (fields.has('task_type')) filters.push("task_type IN ('interactive','fork','workflow_parent')")
    if (fields.has('workspace_id')) {
      filters.push("workspace_id IS NULL OR (typeof(workspace_id)='text' AND length(CAST(workspace_id AS BLOB))<=16384)")
      workspace="CASE WHEN trim(workspace_id) LIKE 'remote:%' THEN trim(workspace_id) END"
    }
    const purge=columns(db,'session_purge')
    if (purge) {
      expect(purge.has('session_id'))
      filters.push('NOT EXISTS(SELECT 1 FROM session_purge WHERE session_id=session.id)')
    }
  } else {
    expect(kind==='codex' && fields.has('archived') && fields.has('source'))
    filters.push("archived=0 AND source IN ('cli','exec','vscode','appServer')")
    for (const name of ['attached_thread_parent_id','parent_thread_id','agent_role']) if (fields.has(name)) filters.push(name+' IS NULL')
    if (fields.has('environment_id')) filters.push("environment_id IS NULL OR environment_id='local'")
  }
  return 'SELECT id,'+path+' AS cwd,CASE WHEN typeof('+time+")='integer' THEN "+time+' END AS at,'+workspace+
    ' AS remote FROM '+table+' WHERE ('+filters.join(') AND (')+') ORDER BY '+time+' DESC,id DESC LIMIT 301'
}

export function indexRows(kind,path) {
  const DatabaseSync=process.getBuiltinModule?.('node:sqlite')?.DatabaseSync
  if (!DatabaseSync) throw new Error('runtime')
  const identity=indexFile(path)
  if (!identity) throw new Error('absent')
  expect(!indexFile(path+'-journal'))
  const wal=indexFile(path+'-wal'),shm=indexFile(path+'-shm')
  // Opening even an empty WAL with mode=ro can touch the shared-memory
  // timestamp. With pending frames, use SQLite's normal reader locks so
  // uncheckpointed rows remain visible and writers know about the reader.
  expect(!!wal===!!shm)
  const live=!!wal?.size
  const file=pathToFileURL(path).href+(live?'?mode=ro':'?mode=ro&immutable=1')
  const db=new DatabaseSync(file,{readOnly:true,allowExtension:false,timeout:500})
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN')
    const rows=db.prepare(projectQuery(db,kind)).all()
    const after=indexFile(path),nextWal=indexFile(path+'-wal')
    expect(after?.id===identity.id && nextWal?.id===wal?.id && indexFile(path+'-shm')?.id===shm?.id)
    if (!live) expect(!nextWal?.size && after.size===identity.size && after.mtime===identity.mtime && !indexFile(path+'-journal'))
    return {truncated:rows.length>300,rows:rows.slice(0,300).map(({id,cwd,at,remote})=>({
      key:createHash('sha256').update(id).digest('hex'),cwd,at:kind==='codex'?at*1000:at,remote,
    }))}
  } finally {db.close()}
}

if (parentPort && workerData?.kind==='zcode') {
  try {
    const {rows,truncated}=indexRows('zcode',workerData.root)
    for (const row of rows) parentPort.postMessage({row})
    parentPort.postMessage({truncated,done:true})
  } catch (error) {parentPort.postMessage({issue:error.message==='absent'?'absent':'index',done:true})}
}
