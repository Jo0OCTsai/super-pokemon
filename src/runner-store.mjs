import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { agentIds, privateDir, check, now, validBin } from './common.mjs'
import { agentActivity } from './agent-events.mjs'
import { mappedResources } from './scheduler.mjs'
import { destination, uuid, runnerName, cliVersion } from './targets.mjs'
import { count, digest, fingerprint, limits, record, requireRunner, RunnerError, validateReport } from './runner-contract.mjs'

const schema = `
  CREATE TABLE meta (node TEXT NOT NULL, instance TEXT NOT NULL);
  CREATE TABLE registry.meta (node TEXT NOT NULL, instance TEXT NOT NULL);
  CREATE TABLE registry.claims (
    id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, ticket TEXT NOT NULL, binding TEXT NOT NULL,
    claimed INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0, state TEXT
  );
  CREATE INDEX registry.reserved ON claims(id) WHERE closed=0;
  CREATE TABLE runs (
    id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, ticket TEXT NOT NULL, request TEXT NOT NULL,
    report TEXT NOT NULL, resources TEXT NOT NULL, phase TEXT NOT NULL, registered INTEGER NOT NULL,
    heartbeat INTEGER NOT NULL, started INTEGER, supervisor INTEGER, pid INTEGER, cancel INTEGER,
    first INTEGER NOT NULL DEFAULT 1, high INTEGER NOT NULL DEFAULT 0, ack INTEGER NOT NULL DEFAULT 0,
    proof TEXT, answer TEXT, finished INTEGER, expired INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX reserved ON runs(phase) WHERE finished IS NULL;
  CREATE INDEX cleanup ON runs(finished) WHERE finished IS NOT NULL AND expired=0;
  CREATE TABLE activities (
    id TEXT NOT NULL REFERENCES runs(id), seq INTEGER NOT NULL, event TEXT NOT NULL,
    PRIMARY KEY(id,seq)
  ) WITHOUT ROWID;
  PRAGMA user_version=1;
  PRAGMA registry.user_version=1;
`
const stat = path => lstatSync(path,{throwIfNoEntry:false})
export function runnerDirectory(directory,init=false) {
  check(isAbsolute(directory),'请为 Runner 数据目录指定独立的绝对路径')
  const path = resolve(directory)
  check(init || stat(path),'Runner 数据目录不存在，请检查原数据目录')
  const home = privateDir(path)
  if (init) check(!stat(join(home,'state.sqlite')),'不能在控制机数据目录中初始化 Runner')
  return home
}
function privateFile(path) {
  const file = stat(path)
  check(file?.isFile() && file.uid===process.getuid() && !(file.mode & 0o077) && file.nlink===1,
    'Runner 文件丢失或权限异常，请检查原数据目录')
  return file
}
export function readPolicy(home) {
  const path = join(home,'policy.json')
  requireRunner(privateFile(path).size <= 256*1024,'policy')
  let policy
  try { policy = JSON.parse(readFileSync(path,'utf8')) }
  catch { throw new Error('Runner 策略文件不可读或 JSON 格式无效') }
  // An explicit null must not silently turn a container rule into a host
  // grant or remove its shared resource through the UI's default values.
  const keys = (item,allowed)=>record(item) && Object.keys(item).every(k=>allowed.includes(k) && item[k]!==null)
  requireRunner(keys(policy,['node','instance','limit','targets','agents']) && runnerName(policy.node) &&
    uuid(policy.instance) && Number.isInteger(policy.limit) && policy.limit>=1 && policy.limit<=limits.parallel &&
    Array.isArray(policy.targets) && policy.targets.length<=256,'policy')
  const {agents={}} = policy
  requireRunner(record(agents),'policy')
  for (const [id,agent] of Object.entries(agents)) {
    requireRunner(/^[a-z][a-z0-9_-]{0,24}$/.test(id) && !Object.hasOwn(Object.prototype,id) &&
      keys(agent,['bin','args','versionFlag']) && validBin(agent.bin) && Array.isArray(agent.args) &&
      agent.args.every(v=>typeof v==='string' && !v.includes('\0')) &&
      ['--version','--help'].includes(agent.versionFlag ?? '--version'),'policy')
  }
  const grants = new Set()
  for (const r of policy.targets) {
    requireRunner(keys(r,['root','container','containerId','agent','version','mode','output','resource','uid']) &&
      (agentIds.includes(r.agent) || Object.hasOwn(agents,r.agent)) && cliVersion(r.version) &&
      ['plan','work'].includes(r.mode) && ['auto','text'].includes(r.output) &&
      (r.uid===undefined || count(r.uid)) && (!r.container || (r.uid>0 && r.containerId)),'policy')
    const {root,container,containerId} = destination(r)
    const grant = digest([root,container,containerId,r.agent,r.version,r.mode,r.output])
    requireRunner(r.root===root && !grants.has(grant),'policy')
    grants.add(grant)
  }
  return policy
}

// A second, non-expiring identity register prevents a restored or truncated
// activity database from silently accepting an old execution as new. A
// partial commit across WAL files is a disagreement, never permission.
function open(home,init=false) {
  const path = join(home,'runner.sqlite'), ledger = join(home,'registry.sqlite')
  for (const file of [path,ledger]) {
    if (init) writeFileSync(file,'',{flag:'wx',mode:0o600})
    else privateFile(file)
  }
  const db = new DatabaseSync(path,{timeout:3000})
  try {
    db.prepare('ATTACH DATABASE ? AS registry').run(ledger)
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA registry.journal_mode=WAL;'+
      'PRAGMA synchronous=FULL; PRAGMA registry.synchronous=FULL')
    return db
  } catch (e) { db.close(); throw e }
}

export function initRunner(directory,node) {
  check(runnerName(node),'节点名应为小写英文字母开头，最多 64 位')
  const home = runnerDirectory(directory,true)
  const path = join(home,'policy.json')
  check(!stat(path) && !stat(join(home,'runner.sqlite')) && !stat(join(home,'registry.sqlite')),
    'Runner 已初始化或数据不完整，拒绝覆盖')
  const policy = {node,instance:randomUUID(),limit:1,targets:[]}
  const db = open(home,true)
  try {
    db.exec('BEGIN IMMEDIATE;'+schema)
    for (const name of ['meta','registry.meta']) db.prepare('INSERT INTO '+name+' VALUES(?,?)').run(node,policy.instance)
    db.exec('COMMIT')
    writeFileSync(path,JSON.stringify(policy,null,2)+'\n',{flag:'wx',mode:0o600})
    return {...policy,policy:path}
  } finally { db.close() }
}

const nested = (a,b) => a===b || a.startsWith(b+'/') || b.startsWith(a+'/')
const sameTree = (a,b) => (a.containerId || '')===(b.containerId || '') && nested(a.root,b.root)
export function conflicts(a,b) {
  return sameTree(a.target,b.target) || a.resources.intersection(b.resources).size>0
}
export function phaseOf(row) {
  if (row.finished || row.phase==='unknown') return row.phase
  return now()-row.heartbeat>15000 ? 'stale' : row.phase
}

// Compare the two files on every read that can admit, cancel or settle an
// execution. A mixed backup can have the correct ID but an older phase,
// cursor, cancellation, or answer. The heartbeat alone conveys no authority.
function stateOf(row) {
  return digest([row.resources,row.registered,row.phase,row.supervisor,row.started,row.pid,
    row.first,row.high,row.ack,row.cancel,row.finished,row.proof,row.answer,row.expired])
}

export class RunnerStore {
  constructor(directory) {
    this.home = runnerDirectory(directory)
    this.policy = readPolicy(this.home)
    this.resources = mappedResources(this.policy.targets.filter(t=>t.resource),sameTree)
    this.db = open(this.home)
    try {
      this.checkIdentity()
      this.files = ['runner.sqlite','registry.sqlite'].map(name=>{
        const path = join(this.home,name)
        const {dev,ino} = privateFile(path)
        return {path,dev,ino}
      })
    } catch (e) { this.close(); throw e }
  }
  close() { this.db.close() }
  one(sql,...args) { return this.db.prepare(sql).get(...args) }
  all(sql,...args) { return this.db.prepare(sql).all(...args) }
  run(sql,...args) { return this.db.prepare(sql).run(...args) }
  checkIdentity() {
    for (const schema of ['main','registry']) {
      const rows = this.all('SELECT node,instance FROM '+schema+'.meta LIMIT 2')
      requireRunner(this.one('PRAGMA '+schema+'.user_version').user_version===1 && rows.length===1 &&
        rows[0].node===this.policy.node && rows[0].instance===this.policy.instance,'identity')
    }
  }
  tx(fn) {
    for (const {path,dev,ino} of this.files) {
      const disk = privateFile(path)
      requireRunner(disk.ino===ino && disk.dev===dev,'inconsistent')
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.checkIdentity()
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw e
    }
  }
  used() { return this.one('SELECT count(*) n FROM runs WHERE finished IS NULL').n }
  available(target,resource) {
    const total = this.one('SELECT count(*) n FROM registry.claims').n
    requireRunner(total<limits.runs,'storage')
    const used = this.used()
    // Compare both sets of open reservations without decoding the entire
    // history for every probe. Each requested ID is checked independently.
    requireRunner(total===this.one('SELECT count(*) n FROM runs').n &&
      used===this.one('SELECT count(*) n FROM registry.claims WHERE closed=0').n,'inconsistent')
    requireRunner(used<this.policy.limit,'capacity')
    const candidate = {target,resources:this.resources(target,[resource])}
    for (const {id,fingerprint} of this.all('SELECT id,fingerprint FROM runs WHERE finished IS NULL')) {
      const row = this.lookup(id,fingerprint)
      const actual = JSON.parse(row.request).target
      // Older rows contain only the names. A newer admission also pins
      // every mapped path, so a renamed resource cannot unlock its mounts.
      const saved = JSON.parse(row.resources)
      const {names,mounts} = Array.isArray(saved) ? {names:saved,mounts:[]} : saved
      for (const prior of [actual,...mounts]) {
        const resources = this.resources(prior,names)
        requireRunner(!conflicts(candidate,{target:prior,resources}),'capacity')
      }
    }
    return candidate
  }
  checkpoint(id) {
    requireRunner(this.db.isTransaction,'storage')
    const row = this.one('SELECT * FROM runs WHERE id=?',id)
    requireRunner(this.run('UPDATE registry.claims SET state=?,closed=? WHERE id=?',
      stateOf(row),Number(row.finished!=null),id).changes,'inconsistent')
  }
  lookup(id,fp,ticket) {
    requireRunner(uuid(id))
    const row = this.one('SELECT * FROM runs WHERE id=?',id)
    const claim = this.one('SELECT * FROM registry.claims WHERE id=?',id)
    if (!row && !claim) return null
    requireRunner(row && claim && uuid(row.ticket) && row.ticket===claim.ticket && row.fingerprint===claim.fingerprint &&
      claim.state===stateOf(row) && claim.closed===Number(row.finished!=null) &&
      (row.phase==='registered' ? !claim.claimed : claim.claimed || row.phase==='verified'),'inconsistent')
    // Malformed persisted JSON also means this ID may already be in use.
    // A generic preflight refusal would let a restored controller forget it.
    try {
      const request = JSON.parse(row.request)
      const report = validateReport(JSON.parse(row.report),request.target)
      requireRunner(request.runId===id && digest(report)===claim.binding && fingerprint(this.policy,request)===row.fingerprint)
    } catch { throw new RunnerError('inconsistent') }
    requireRunner(row.fingerprint===fp && (ticket===undefined || row.ticket===ticket),'conflict')
    return row
  }
  register(request,fp,ticket,report,resource,cancel=false) {
    return this.tx(()=>{
      const id = request.runId
      requireRunner(uuid(ticket) && fingerprint(this.policy,request)===fp && !this.lookup(id,fp),'conflict')
      const {resources} = this.available(request.target,resource)
      const mounts = this.policy.targets.filter(t=>resources.has(t.resource))
        .map(({root,containerId=''})=>({root,containerId}))
      const stamp = now()
      this.run('INSERT INTO registry.claims(id,fingerprint,ticket,binding) VALUES(?,?,?,?)',id,fp,ticket,digest(report))
      this.run(`INSERT INTO runs(id,fingerprint,ticket,request,report,resources,phase,registered,heartbeat,cancel)
        VALUES(?,?,?,?,?,?,'registered',?,?,?)`,id,fp,ticket,JSON.stringify(request),JSON.stringify(report),
        JSON.stringify({names:[...resources],mounts}),stamp,stamp,cancel?stamp:null)
      this.checkpoint(id)
      return stamp
    })
  }
  // No service restart ever scans registrations to launch work. Exactly one
  // detached supervisor can consume the admission, even if it crashes next.
  take(id,fp,ticket) {
    requireRunner(uuid(ticket),'conflict')
    return this.tx(()=>{
      const row = this.lookup(id,fp,ticket)
      requireRunner(row?.phase==='registered','conflict')
      requireRunner(this.run('UPDATE registry.claims SET claimed=1 WHERE id=? AND claimed=0',id).changes,'conflict')
      this.run("UPDATE runs SET phase='starting',supervisor=?,heartbeat=? WHERE id=?",process.pid,now(),id)
      this.checkpoint(id)
      return row
    })
  }
  // The acknowledgement only advances to the controller's last *committed*
  // cursor. An expired prefix is explicit. A hole within the retained suffix
  // is a consistency problem, not permission to skip forward.
  page({runId:id,fingerprint:fp,ticket,after,cancel}) {
    requireRunner(uuid(ticket) && count(after) && typeof cancel==='boolean')
    // A valid stop request must reach the supervisor even when a damaged
    // activity window prevents us from returning (or acknowledging) a page.
    if (cancel) this.tx(()=>{
      const row = requireRunner(this.lookup(id,fp,ticket),'missing')
      requireRunner(after<=row.high,'inconsistent')
      if (row.cancel==null) {
        this.run('UPDATE runs SET cancel=? WHERE id=?',now(),id)
        this.checkpoint(id)
      }
    })
    return this.tx(()=>{
      const row = this.lookup(id,fp,ticket)
      requireRunner(row,'missing')
      requireRunner(after<=row.high,'inconsistent')
      const {first,high} = row
      const present = this.one('SELECT min(seq) lo,max(seq) hi,count(*) n FROM activities WHERE id=?',id)
      requireRunner(present.n===high-first+1 && (!present.n || (present.lo===first && present.hi===high)),'inconsistent')
      const events = this.all('SELECT seq,event FROM activities WHERE id=? AND seq>? ORDER BY seq LIMIT ?',id,after,limits.page)
        .map(({seq,event})=>({seq,event:requireRunner(agentActivity(JSON.parse(event)),'inconsistent')}))
      const ack = Math.max(row.ack,after)
      if (ack!==row.ack) {
        this.run('UPDATE runs SET ack=? WHERE id=?',ack,id)
        this.checkpoint(id)
      }
      const page = {type:'page',runId:id,fingerprint:fp,ticket,phase:phaseOf(row),after,high:row.high,first,
        ack,cancelAck:row.cancel,events,proof:null,answer:null}
      if (row.phase==='stopped' && (events.at(-1)?.seq ?? Math.max(after,first-1))===row.high) {
        page.proof = JSON.parse(row.proof)
        if (row.expired && page.proof.outcome==='succeeded') page.proof = {...page.proof,outcome:'failed',issue:'expired'}
        page.answer = row.answer
      }
      return page
    })
  }
  prune(cutoff=now()-limits.days*86400000) {
    if (!this.db.isTransaction) return this.tx(()=>this.prune(cutoff))
    const old = this.all(`SELECT id,fingerprint FROM runs WHERE finished IS NOT NULL AND expired=0 AND
      (finished<? OR id IN (SELECT id FROM runs WHERE finished IS NOT NULL AND expired=0 ORDER BY finished DESC,rowid DESC LIMIT -1 OFFSET ?))`,
      cutoff,limits.closed)
    for (const {id,fingerprint} of old) {
      this.lookup(id,fingerprint)
      this.run('DELETE FROM activities WHERE id=?',id)
      this.run("UPDATE runs SET answer=NULL,resources='[]',first=high+1,expired=1 WHERE id=?",id)
      this.checkpoint(id)
    }
  }
  verify(id) {
    return this.tx(()=>{
      const row = this.one('SELECT * FROM runs WHERE id=?',id)
      requireRunner(row && ['unknown','stale'].includes(phaseOf(row)),'conflict')
      this.lookup(id,row.fingerprint,row.ticket)
      this.run("UPDATE runs SET phase='verified',finished=? WHERE id=?",now(),id)
      this.checkpoint(id)
      this.prune()
    })
  }
}
