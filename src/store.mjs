import { missionSchema } from './mission-schema.mjs'
import { progressSchema } from './progress-schema.mjs'
import { randomUUID } from 'node:crypto'
import { environmentSchema } from './environment-schema.mjs'
import { sessionSchema } from './session-schema.mjs'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { location } from './targets.mjs'
import { join } from 'node:path'
import { lstatSync } from 'node:fs'
import { bound, check, defaultHome, configAt, privateDir, mode600, now, line, clean, redact, agentIds } from './common.mjs'

const schema = [
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS spaces (' +
  'id TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL, root TEXT NOT NULL, target TEXT NOT NULL, ' +
  'agent TEXT NOT NULL, policy TEXT NOT NULL, mode TEXT NOT NULL, personal INTEGER NOT NULL, ' +
  'summary TEXT NOT NULL, refs TEXT NOT NULL, keywords TEXT NOT NULL, touched INTEGER NOT NULL, ' +
  'UNIQUE(kind, target, root))',
  'CREATE TABLE IF NOT EXISTS events (' +
  'id INTEGER PRIMARY KEY, source TEXT NOT NULL, key TEXT NOT NULL, kind TEXT NOT NULL, ' +
  'title TEXT NOT NULL, body TEXT NOT NULL, space TEXT, job INTEGER, created INTEGER NOT NULL, ' +
  'seen INTEGER NOT NULL, UNIQUE(source,key))',
  'CREATE TABLE IF NOT EXISTS sessions (' +
  'id TEXT PRIMARY KEY, seq INTEGER NOT NULL, phase TEXT NOT NULL, space TEXT, touched INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS jobs (' +
  'id INTEGER PRIMARY KEY, space TEXT REFERENCES spaces(id), agent TEXT, prompt TEXT NOT NULL, ' +
  'origin TEXT NOT NULL, event INTEGER UNIQUE REFERENCES events(id), status TEXT NOT NULL, reason TEXT NOT NULL, ' +
  'created INTEGER NOT NULL, updated INTEGER NOT NULL, started INTEGER, stop INTEGER NOT NULL DEFAULT 0, ' +
  'result TEXT NOT NULL DEFAULT \'\', error TEXT NOT NULL DEFAULT \'\', inputs TEXT NOT NULL DEFAULT \'[]\', ' +
  'feedback TEXT, parent INTEGER REFERENCES jobs(id), plan TEXT)',
  'CREATE UNIQUE INDEX IF NOT EXISTS single_writer ON jobs(space) WHERE status=\'running\'',
  'CREATE INDEX IF NOT EXISTS queue ON jobs(status, id)',
  'CREATE INDEX IF NOT EXISTS history ON jobs(space, id)',
  'CREATE TABLE IF NOT EXISTS notes (' +
  'id INTEGER PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, origin TEXT NOT NULL, ' +
  'job INTEGER REFERENCES jobs(id), status TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, ' +
  'hits INTEGER NOT NULL DEFAULT 0, useful INTEGER NOT NULL DEFAULT 0)',
  'CREATE UNIQUE INDEX IF NOT EXISTS unique_note ON notes(scope,kind,body) WHERE status IN (\'pending\',\'saved\')',
  'CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY, owner TEXT, heartbeat INTEGER NOT NULL, state TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS dirty (space TEXT PRIMARY KEY REFERENCES spaces(id), revision INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS plans (' +
  'id INTEGER PRIMARY KEY, goal TEXT NOT NULL, planner TEXT NOT NULL, catalog TEXT NOT NULL, status TEXT NOT NULL, ' +
  "error TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL, stop INTEGER NOT NULL DEFAULT 0)",
  'CREATE TABLE IF NOT EXISTS plan_items (' +
  'plan INTEGER REFERENCES plans(id), position INTEGER NOT NULL, job INTEGER UNIQUE REFERENCES jobs(id), ' +
  'after_job INTEGER REFERENCES jobs(id), why TEXT NOT NULL, PRIMARY KEY(plan,position))',
].join(';\n')

// Some v2 stores predate routing and execution records.
const trackingSchema = `
  CREATE TABLE IF NOT EXISTS job_routes (
    job INTEGER PRIMARY KEY REFERENCES jobs(id),
    recommendation TEXT NOT NULL, initial_space TEXT, initial_agent TEXT,
    prompt_edited INTEGER NOT NULL DEFAULT 0, reviews INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS job_evidence (
    job INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, recorded INTEGER NOT NULL, claims TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS note_sources (
    note INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, evidence TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS draft_requests (
    request TEXT PRIMARY KEY, job INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS execution_records (
    kind TEXT NOT NULL, ref INTEGER NOT NULL, queued INTEGER, started INTEGER, finished INTEGER,
    timeout_seconds INTEGER, issue TEXT, PRIMARY KEY(kind,ref)
  );
  CREATE INDEX IF NOT EXISTS recent_executions ON execution_records(finished DESC)
    WHERE finished IS NOT NULL;
`

// The notification inbox and dsh session cursors have unrelated retention and
// trust boundaries. Only this daemon produces events for execution attempts.
const activitySchema = `
  CREATE TABLE execution_runs (
    id INTEGER PRIMARY KEY, run_id TEXT UNIQUE NOT NULL, job INTEGER NOT NULL REFERENCES jobs(id),
    agent TEXT NOT NULL, protocol TEXT NOT NULL, started INTEGER NOT NULL, finished INTEGER,
    status TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, simulated INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX job_runs ON execution_runs(job,id DESC);
  CREATE UNIQUE INDEX active_run ON execution_runs(job) WHERE finished IS NULL;
  CREATE INDEX closed_runs ON execution_runs(finished,id) WHERE finished IS NOT NULL;
  CREATE TABLE execution_events (
    run_id TEXT NOT NULL REFERENCES execution_runs(run_id) ON DELETE CASCADE, seq INTEGER NOT NULL,
    timestamp INTEGER NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL,
    tool_call_id TEXT, duration_ms INTEGER, metadata TEXT, PRIMARY KEY(run_id,seq)
  ) WITHOUT ROWID;
  CREATE INDEX tool_events ON execution_events(run_id,tool_call_id,type) WHERE tool_call_id IS NOT NULL;
  ALTER TABLE spaces ADD COLUMN output TEXT NOT NULL DEFAULT 'auto' CHECK(output IN ('auto','text'));
  PRAGMA user_version=4;
`

// Keep the delivery receipt with the job even after the activity window
// expires. A cursor and its projected events always commit together.
const runnerSchema = `
  ALTER TABLE spaces ADD COLUMN runner TEXT NOT NULL DEFAULT '';
  ALTER TABLE spaces ADD COLUMN runnerId TEXT NOT NULL DEFAULT '';
  ALTER TABLE spaces ADD COLUMN agentVersion TEXT NOT NULL DEFAULT '';
  ALTER TABLE execution_events ADD COLUMN remote_seq INTEGER;
  CREATE UNIQUE INDEX remote_events ON execution_events(run_id,remote_seq) WHERE remote_seq IS NOT NULL;
  CREATE TABLE runner_checks (
    space TEXT PRIMARY KEY REFERENCES spaces(id), instance TEXT NOT NULL, checked INTEGER NOT NULL,
    status TEXT NOT NULL, detail TEXT NOT NULL, report TEXT, retry INTEGER, confirmed INTEGER
  );
  CREATE INDEX runner_capacity ON runner_checks(instance,checked DESC);
  CREATE TABLE runner_keys (
    job INTEGER PRIMARY KEY REFERENCES jobs(id), run_id TEXT UNIQUE NOT NULL,
    lookup TEXT, seal TEXT
  );
  CREATE TABLE runner_runs (
    job INTEGER PRIMARY KEY REFERENCES jobs(id), run_id TEXT UNIQUE NOT NULL,
    ssh TEXT NOT NULL, node TEXT NOT NULL, instance TEXT NOT NULL, fingerprint TEXT NOT NULL,
    ticket TEXT NOT NULL, approval TEXT NOT NULL, report TEXT NOT NULL, phase TEXT NOT NULL, link TEXT NOT NULL,
    confirmed INTEGER, reason TEXT NOT NULL DEFAULT '', cancel_ack INTEGER, proof TEXT,
    cursor INTEGER NOT NULL DEFAULT 0, high INTEGER NOT NULL DEFAULT 0,
    acked INTEGER NOT NULL DEFAULT 0, gaps INTEGER NOT NULL DEFAULT 0,
    CHECK(0<=acked AND acked<=cursor AND cursor<=high)
  );
  CREATE INDEX runner_sync ON runner_runs(job)
    WHERE link NOT IN ('closed','verified') OR (link='closed' AND acked<cursor);
  DROP TRIGGER IF EXISTS require_dispatch_release;
  CREATE TRIGGER require_runner_plan BEFORE UPDATE OF status ON jobs
    WHEN NEW.status='running' AND OLD.status='queued'
      AND EXISTS (SELECT 1 FROM spaces WHERE id=NEW.space AND runner<>'')
      AND json_extract(NEW.plan,'$.transport') IS NOT 'runner'
    BEGIN SELECT RAISE(ABORT,'Runner 授权已变更，请升级客户端并复核'); END;
  PRAGMA user_version=5;
`

const busy = error => (error?.errcode & 255) === 5

// Only retry transactions that record an already-observed result. Never
// retry an execution, a delivery, or a transaction with filesystem effects.
export async function recordResult(write, closing) {
  for (let attempt=0; ; attempt++) {
    try { return write() }
    catch (error) {
      // Let other clients and the daemon's cancellation polling make progress.
      // A permanently locked database must not prevent daemon shutdown.
      if (!busy(error) || (closing() && attempt >= 2)) throw error
      await delay(100)
    }
  }
}

function databasePath(home, name) {
  const path = join(home, name)
  const info = lstatSync(path, { throwIfNoEntry:false })
  check(!info || info.isFile(), '数据库和锁必须为普通文件')
  return path
}

// A v2 daemon already holding an open connection would not re-check
// user_version. Serialize the migration with it using the same OS-backed lock.
export function acquire(store) {
  const lock = new DatabaseSync(databasePath(store.home, 'daemon.lock'))
  try { lock.exec('BEGIN EXCLUSIVE') }
  catch (error) {
    lock.close()
    if (busy(error)) return null
    throw error
  }
  return () => lock.close()
}

const upgrade = `
  DROP TRIGGER IF EXISTS require_dispatch_release;
  CREATE TABLE spaces_v3 (
    id TEXT PRIMARY KEY, label TEXT NOT NULL, root TEXT NOT NULL,
    ssh TEXT NOT NULL, container TEXT NOT NULL, containerId TEXT NOT NULL DEFAULT '',
    resource TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL, policy TEXT NOT NULL,
    mode TEXT NOT NULL, personal INTEGER NOT NULL, summary TEXT NOT NULL, refs TEXT NOT NULL,
    keywords TEXT NOT NULL, touched INTEGER NOT NULL, UNIQUE(ssh,container,root)
  );
  INSERT INTO spaces_v3(id,label,root,ssh,container,agent,policy,mode,personal,summary,refs,keywords,touched)
    SELECT id,label,root,CASE WHEN kind='ssh' THEN target ELSE '' END,
      CASE WHEN kind='docker' THEN target ELSE '' END,agent,policy,mode,personal,summary,refs,keywords,touched
    FROM spaces;
  DROP TABLE spaces;
  ALTER TABLE spaces_v3 RENAME TO spaces;
  DROP INDEX IF EXISTS single_writer;
  CREATE UNIQUE INDEX single_writer ON jobs(space) WHERE status IN ('running','unverified');
  CREATE TABLE job_dispatch (
    job INTEGER PRIMARY KEY REFERENCES jobs(id), dispatched INTEGER, cancel_requested INTEGER,
    disconnected INTEGER, connection TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT 'unknown',
    released INTEGER, basis TEXT, reason TEXT, container_id TEXT
  );
  -- In v2 a running job with stop=1 was last updated by its cancel request.
  INSERT INTO job_dispatch(job,connection,cancel_requested)
    SELECT id,'unknown',CASE WHEN stop=1 THEN updated END FROM jobs WHERE status='running';
  PRAGMA user_version=3;
`

// An old process can have opened v2 before the upgrade but acquire the
// daemon lock afterwards. Its startup UPDATE must not release a reservation.
const dispatchGuard = `
  CREATE TRIGGER IF NOT EXISTS require_dispatch_release
  BEFORE UPDATE OF status ON jobs
  WHEN OLD.status IN ('running','unverified') AND NEW.status<>OLD.status
    AND NOT (OLD.status='running' AND NEW.status='unverified')
    AND NOT (OLD.status='unverified' AND NEW.status='running' AND EXISTS (
      SELECT 1 FROM runner_runs WHERE job=OLD.id AND link='online' AND phase IN ('registered','starting','running')
    ))
    AND NOT EXISTS (
      SELECT 1 FROM job_dispatch WHERE job=OLD.id AND (
        (released IS NOT NULL AND (basis='verified' OR
          (basis='runner_exit' AND EXISTS (SELECT 1 FROM runner_runs WHERE job=OLD.id AND proof IS NOT NULL)) OR
          (OLD.status='running' AND NOT EXISTS (SELECT 1 FROM runner_runs WHERE job=OLD.id)))) OR
        (OLD.status='running' AND NEW.status IN ('proposed','queued') AND connection='preparing' AND dispatched IS NULL
          AND NOT EXISTS (SELECT 1 FROM runner_runs WHERE job=OLD.id))
      )
    )
  BEGIN SELECT RAISE(ABORT,'缺少解除占用的依据，请升级客户端并核实现场'); END;
`

function enableWal(store) {
  // During concurrent first opens SQLite may return BUSY immediately on
  // upgrading its read lock to change journal mode, despite busy_timeout.
  const until = performance.now() + 1500
  for (;;) {
    try {
      check(store.one('PRAGMA journal_mode=WAL').journal_mode === 'wal', '无法启用数据库 WAL 模式')
      return
    } catch (error) {
      if (!busy(error) || performance.now() >= until) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
}

function validateLegacy(store) {
  // The foreign key allows targetless proposals. Active jobs must identify
  // a reservation, and the workspace data must remain readable after upgrade.
  check(!store.one(`SELECT 1 FROM jobs WHERE status IN ('queued','running') AND space IS NULL LIMIT 1`),
    '存在缺少工作区的排队或运行中任务，升级已取消')
  check(!store.one(`SELECT 1 FROM spaces WHERE kind NOT IN ('local','ssh','docker')
    OR (kind='local')<>(target='') OR mode NOT IN ('plan','work')
    OR policy NOT IN ('hybrid','vault') OR personal NOT IN (0,1) LIMIT 1`),
  '存在无法识别的旧工作区，升级已取消')
  for (const {id,refs} of store.db.prepare('SELECT id,refs FROM spaces').iterate()) {
    bound('旧工作区 ID', id)
    let paths
    try { paths = JSON.parse(refs) } catch { /* handled below */ }
    check(Array.isArray(paths) && paths.every(p => typeof p === 'string'), '旧工作区文档引用损坏，升级已取消')
  }
}

function initialize(store, path) {
  const { db } = store
  const version = () => store.one('PRAGMA user_version').user_version
  const initial = version()
  check(initial >= 0 && initial <= 8, '数据由更高版本的超级精灵创建，请先升级插件')
  mode600(path)
  enableWal(store)
  if (initial === 8) return db.exec(trackingSchema + dispatchGuard)
  let release
  // Rebuild the referenced table in one transaction, including the FK check.
  db.exec('PRAGMA foreign_keys=OFF')
  try {
    store.tx(() => {
      const current = version()
      if (current === 8) return
      check(current >= 0 && current < 8, '请先升级超级精灵')
      release = check(acquire(store), '请先停止旧版超级精灵后台，再升级数据库')
      if (current < 2) db.exec(schema)
      db.exec(trackingSchema)
      if (current < 3) {
        validateLegacy(store)
        db.exec(upgrade)
      }
      if (current < 4) db.exec(activitySchema)
      if (current < 5) db.exec(runnerSchema)
      db.exec(dispatchGuard)
      if (current < 6) db.exec(sessionSchema)
      if (current < 7) {
        db.exec(environmentSchema)
        store.run('INSERT INTO environment_controller VALUES(1,?)',randomUUID())
      }
      if (current < 8) db.exec(missionSchema)
      check(!store.one('PRAGMA foreign_key_check'), '数据库关联异常，升级已取消')
    })
  } finally {
    try { db.exec('PRAGMA foreign_keys=ON') }
    finally { release?.() }
  }
}

export class Store {
  constructor(home = defaultHome(), config) {
    this.home = privateDir(home)
    const path = databasePath(this.home, 'state.sqlite')
    if (!lstatSync(path,{throwIfNoEntry:false})) {
      check(!['runner.sqlite','registry.sqlite'].some(name=>lstatSync(join(this.home,name),{throwIfNoEntry:false})),
        '不能在 Runner 数据目录中创建控制机数据库')
    }
    this.config = config ?? configAt(this.home)
    this.db = new DatabaseSync(path, { timeout: 1500, enableDoubleQuotedStringLiterals: false })
    try {
      this.db.exec('PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL')
      initialize(this, path)
      this.db.exec(progressSchema)
      // A second CLI or a recovered daemon must never turn a demo into a live dispatch.
      this.demo = this.get('demo')===true
    }
    catch (error) { this.db.close(); throw error }
  }
  get agents() { return [...new Set([...agentIds, ...Object.keys(this.config.agents)])] }
  close() { this.db.close() }
  one(sql, ...params) { return this.db.prepare(sql).get(...params) }
  many(sql, ...params) { return this.db.prepare(sql).all(...params) }
  run(sql, ...params) { return this.db.prepare(sql).run(...params) }
  tx(fn) {
    return this.transaction('BEGIN IMMEDIATE', fn)
  }
  read(fn) {
    return this.transaction('BEGIN', fn)
  }
  transaction(begin, fn) {
    if (this.db.isTransaction) return fn()
    this.db.exec(begin)
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }
  version() { return this.one('PRAGMA data_version').data_version + ':' + this.one('SELECT total_changes() AS n').n }
  get environmentInstance() {
    return check(this.one('SELECT instance FROM environment_controller WHERE singleton=1')?.instance,
      '控制端环境身份丢失，请核对数据库备份')
  }
  get(key, fallback = null) {
    const found = this.one('SELECT value FROM settings WHERE key=?', key)
    return found ? JSON.parse(found.value) : fallback
  }
  set(key, value) {
    this.run('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value))
  }
  space(id) {
    const row = this.one('SELECT * FROM spaces WHERE id=?', id)
    if (!row) return
    const {environmentAgents,...fields}=row
    const extra=environmentAgents && environmentAgents!=='{}'?{environmentAgents:JSON.parse(environmentAgents)}:{}
    return { ...fields, ...location(row), ...extra, personal: Boolean(row.personal), refs: JSON.parse(row.refs) }
  }
  requireSpace(id) { return check(this.space(id), '未登记的工作区 ' + String(id || '')) }
  spaces() { return this.many('SELECT id FROM spaces ORDER BY touched DESC,id').map(r => this.space(r.id)) }
  job(id) {
    check(Number.isSafeInteger(id) && id > 0, '任务编号无效')
    return check(this.one('SELECT * FROM jobs WHERE id=?', id), '任务不存在')
  }
  markDirty(space) {
    if (space) this.run('INSERT INTO dirty VALUES (?,1) ON CONFLICT(space) DO UPDATE SET revision=revision+1', space)
  }
  emit({ source = 'system', key, kind = 'info', title, body = '', space = null, job = null, seen = false }) {
    const row = this.run('INSERT INTO events (source,key,kind,title,body,space,job,created,seen) ' +
      'VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(source,key) DO NOTHING',
      source, key, kind, line(redact(title), 160), clean(redact(body), 6000), space, job, now(), Number(seen))
    return row.changes ? row.lastInsertRowid : null
  }
  service(id, state, owner = null) {
    this.run('INSERT OR REPLACE INTO services VALUES(?,?,?,?)', id, owner, now(), line(state, 180))
  }
  services() { return Object.fromEntries(this.many('SELECT * FROM services').map(r => [r.id, r])) }
}
