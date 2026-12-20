import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { existsSync, lstatSync } from 'node:fs'
import { check, defaultHome, configAt, privateDir, mode600, now, line, clean, redact, agentIds } from './common.mjs'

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

// Additive metadata. Version 2 applications can still share the same job queue.
const trackingSchema = `
  CREATE TABLE IF NOT EXISTS job_routes (
    job INTEGER PRIMARY KEY REFERENCES jobs(id),
    recommendation TEXT NOT NULL, initial_space TEXT, initial_agent TEXT,
    prompt_edited INTEGER NOT NULL DEFAULT 0, reviews INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS execution_records (
    kind TEXT NOT NULL, ref INTEGER NOT NULL, queued INTEGER, started INTEGER, finished INTEGER,
    timeout_seconds INTEGER, issue TEXT, PRIMARY KEY(kind,ref)
  );
  CREATE INDEX IF NOT EXISTS recent_executions ON execution_records(finished DESC)
    WHERE finished IS NOT NULL;
`

export class Store {
  constructor(home = defaultHome(), config) {
    this.home = privateDir(home)
    this.config = config ?? configAt(this.home)
    const path = join(this.home, 'state.sqlite')
    if (existsSync(path)) check(lstatSync(path).isFile(), '状态数据库必须为普通文件')
    this.db = new DatabaseSync(path, { timeout: 1500, enableDoubleQuotedStringLiterals: false })
    mode600(path)
    this.db.exec('PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL')
    const version = this.one('PRAGMA user_version').user_version
    check(version <= 2, '数据由更高版本的super-pokemon创建，请先升级插件')
    if (version < 2) this.tx(() => this.db.exec(schema + '; PRAGMA user_version=2'))
    this.db.exec(trackingSchema)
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
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  version() { return this.one('PRAGMA data_version').data_version + ':' + this.one('SELECT total_changes() AS n').n }
  get(key, fallback = null) {
    const found = this.one('SELECT value FROM settings WHERE key=?', key)
    return found ? JSON.parse(found.value) : fallback
  }
  set(key, value) {
    this.run('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value))
  }
  space(id) {
    const row = this.one('SELECT * FROM spaces WHERE id=?', id)
    return row && { ...row, personal: Boolean(row.personal), refs: JSON.parse(row.refs) }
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
