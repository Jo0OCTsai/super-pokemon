// Standalone on either node. Read only bounded prefixes of known layouts.
// Never invoke a harness, load plugins or decode project directory names.
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import * as zlib from 'node:zlib'

const piName=/^\d{4}-\d\d-\d\dT[0-9.Z-]+_([a-zA-Z0-9][\w.-]{0,159})\.jsonl$/
const uuid=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/u

// Claude Code 2.1 puts queue events before the first turn and may put cwd
// AFTER message. Decode only complete lines, stop at the first main turn
// and never let a prompt, nested object or session ID leave this reader.
function claudeDirectory(fd,id) {
  const buf=Buffer.alloc(64*1024),decoder=new TextDecoder('utf-8',{fatal:true})
  let start=0,end=0
  for (let line=0;line<32;line++) {
    let next=buf.subarray(0,end).indexOf(10,start)
    while (next<0) {
      if (end===buf.length) return
      const n=readSync(fd,buf,end,Math.min(1024,buf.length-end),null)
      if (!n) {
        if (start>=end) return
        next=end // A complete final JSON value may lack a trailing newline.
        break
      }
      next=buf.subarray(0,end+n).indexOf(10,end)
      end+=n
    }
    const bytes=buf.subarray(start,next)
    start=next+1
    if (!bytes.length) continue
    const turn=JSON.parse(decoder.decode(bytes))
    if (turn?.type!=='user' && turn?.type!=='assistant') continue
    if (turn.isSidechain!==false || turn.sessionId!==id || typeof turn.cwd!=='string' ||
        !turn.cwd.startsWith('/') || turn.cwd.length>2048) return
    return turn.cwd
  }
}

function piLine(fd) {
  const buf=Buffer.alloc(4096)
  for (let i=0;i<buf.length;i++) {
    if (!readSync(fd,buf,i,1,null)) return
    if (buf[i]===10) return buf.subarray(0,i)
  }
}

// dsh v4 writes its header as one separate, checksummed Zstandard frame.
// Accept just the single-block layout used by the tested CLI and Desktop.
// RFC 8878 §3.1.1.2. Never decompress the following message frames.
function dshLine(fd) {
  const buf=Buffer.alloc(4096)
  if (readSync(fd,buf,0,9,null)!==9 || buf.subarray(0,6).toString('hex')!=='28b52ffd0458') return
  const block=buf.readUIntLE(6,3),size=(block>>>3)+4
  if (![1,5].includes(block&7) || size>buf.length-9 || readSync(fd,buf,9,size,null)!==size) return
  const bytes=zlib.zstdDecompressSync(buf.subarray(0,9+size),{maxOutputLength:4096})
  if (bytes.indexOf(10)===bytes.length-1) return bytes.subarray(0,-1)
}

function header(path,id,kind) {
  const st=lstatSync(path,{bigint:true})
  if (!st.isFile() || st.nlink!==1n || realpathSync.native(path)!==path) return
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const opened=fstatSync(fd,{bigint:true})
    if (st.dev!==opened.dev || st.ino!==opened.ino || opened.nlink!==1n || !opened.isFile()) return
    let cwd
    if (kind==='claude') {
      cwd=claudeDirectory(fd,id)
      if (!cwd) return
    } else {
      const dsh=kind==='dsh'
      const bytes=dsh?dshLine(fd):piLine(fd)
      if (!bytes) return
      const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
      if (value?.type!=='session' || value.id!==id || typeof value.cwd!=='string') return
      if (dsh) {
        if (value.version!==4 || value.delegationDepth!==0 || value.parentId!=null || value.parentSessionId!=null) return
      } else if (value.version!==3 || typeof value.timestamp!=='string' || !Number.isFinite(Date.parse(value.timestamp))) return
      cwd=value.cwd
    }
    return {cwd,key:createHash('sha256').update(JSON.stringify(id)).digest('hex'),at:Number(opened.mtimeMs)}
  } finally { closeSync(fd) }
}

function sessionId(kind,item) {
  if (kind==='dsh') return item.isDirectory() && uuid.test(item.name) && item.name
  if (!item.isFile()) return
  if (kind==='pi') return piName.exec(item.name)?.[1]
  if (item.name.endsWith('.jsonl')) {
    const id=item.name.slice(0,-6)
    if (uuid.test(id)) return id
  }
}

export function sessionHeaders(kind,root,flat,onItem,acceptId=()=>true) {
  const dsh=kind==='dsh'
  const project=kind==='claude'?/^-[a-zA-Z0-9_-]*$/u:/^--.*--$/u
  if (!['pi','dsh','claude'].includes(kind) || flat && kind!=='pi') throw new Error('scope')
  if (dsh && !zlib.zstdDecompressSync) throw new Error('runtime')
  const deferred=[],maxFiles=300
  let skipped=0,files=0,entries=0,truncated=false,overflow=false
  function read(file,id) {
    files++
    if (!acceptId(id)) {skipped++;return}
    let row
    try { row=header(file,id,kind) } catch { /* unavailable or malformed */ }
    if (row) onItem(row)
    else skipped++
  }
  function visit(folder,subdirs) {
    if (realpathSync.native(folder)!==folder || !lstatSync(folder).isDirectory()) throw new Error('scope')
    const dir=opendirSync(folder)
    try {
      let first=true
      for (let item; !truncated && (item=dir.readSync());) {
        if (++entries>5000 || files>=maxFiles) {truncated=true;break}
        if (subdirs) {
          if (item.isDirectory() && project.test(item.name)) {
            try { visit(join(folder,item.name),false) } catch { skipped++ }
          }
          continue
        }
        const id=sessionId(kind,item)
        if (!id) continue
        const file=dsh?join(folder,id,'session.v4.jsonl.zstd'):join(folder,item.name)
        // One busy Claude project must not consume the entire file budget
        // before we have tried the other project directories.
        if (kind==='claude' && !first) {
          if (deferred.length>=maxFiles) {overflow=true;break}
          deferred.push({file,id})
        } else {
          read(file,id)
          first=false
        }
      }
    } finally { dir.closeSync() }
  }
  visit(root,!flat)
  for (const {file,id} of deferred) {
    if (files>=maxFiles) {truncated=true;break}
    read(file,id)
  }
  return {skipped,truncated:truncated || overflow}
}
