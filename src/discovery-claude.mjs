// Runs as a separate, offline process with a verified, optional SDK. No
// transcript, session ID, title, branch or prompt may cross this pipe.
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

try {
  const {listSessions}=await import(pathToFileURL(process.argv[2]))
  const list=await listSessions({limit:301,includeWorktrees:false,includeProgrammatic:false})
  const rows=list.slice(0,300).filter(s=>!s.archived && typeof s.cwd==='string' && s.cwd.length<=2048 &&
    typeof s.sessionId==='string' && s.sessionId.length>0 && s.sessionId.length<=160).map(s=>({
    cwd:s.cwd,at:Number.isSafeInteger(s.lastModified)?s.lastModified:null,
    key:createHash('sha256').update(s.sessionId).digest('hex'),
  }))
  process.stdout.write(JSON.stringify({rows,skipped:Math.min(list.length,300)-rows.length,truncated:list.length>300}))
} catch { process.exitCode=1 }
