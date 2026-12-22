// sessions is the external DSH observer. Managed conversations never share its
// IDs, log, retention window or authority. Jobs remain the scheduling mutex.
export const sessionSchema = `
  ALTER TABLE runner_checks ADD COLUMN interaction TEXT;
  ALTER TABLE runner_runs ADD COLUMN session_revision INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runner_runs ADD COLUMN session_seal TEXT;
  CREATE TABLE managed_sessions (
    id TEXT PRIMARY KEY, space TEXT NOT NULL REFERENCES spaces(id), agent TEXT NOT NULL,
    title TEXT NOT NULL, scope TEXT NOT NULL, target TEXT NOT NULL, mode TEXT NOT NULL,
    lifecycle TEXT NOT NULL CHECK(lifecycle IN ('open','closed','archived','failed')),
    native_id TEXT, version TEXT, binding TEXT, capabilities TEXT, last_run TEXT,
    created INTEGER NOT NULL, updated INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '',
    simulated INTEGER NOT NULL, offline INTEGER NOT NULL DEFAULT 0,
    creation_key TEXT UNIQUE, creation_hash TEXT
  );
  CREATE INDEX recent_sessions ON managed_sessions(updated DESC);
  CREATE UNIQUE INDEX native_binding ON managed_sessions(scope,native_id) WHERE native_id IS NOT NULL;
  CREATE TABLE session_turns (
    id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES managed_sessions(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, job INTEGER UNIQUE NOT NULL REFERENCES jobs(id), run_id TEXT UNIQUE,
    native_turn TEXT, stage TEXT NOT NULL DEFAULT 'queued', revision INTEGER NOT NULL DEFAULT 0,
    seal TEXT, progress TEXT, preview TEXT, created INTEGER NOT NULL, UNIQUE(session,position)
  );
  CREATE TABLE session_messages (
    id INTEGER PRIMARY KEY, turn TEXT NOT NULL REFERENCES session_turns(id) ON DELETE CASCADE,
    role TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL,
    ref TEXT NOT NULL, delivery TEXT NOT NULL, UNIQUE(turn,ref)
  );
  CREATE INDEX turn_messages ON session_messages(turn,id);
  CREATE TABLE session_requests (
    id TEXT PRIMARY KEY, turn TEXT NOT NULL REFERENCES session_turns(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL, native_request TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL,
    created INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL, decision TEXT,
    decided INTEGER, delivery TEXT NOT NULL, UNIQUE(run_id,native_request)
  );
  CREATE INDEX open_requests ON session_requests(status,expires);
  CREATE INDEX turn_requests ON session_requests(turn);
  CREATE TABLE session_commands (
    id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES managed_sessions(id) ON DELETE CASCADE,
    turn TEXT NOT NULL REFERENCES session_turns(id) ON DELETE CASCADE, run_id TEXT,
    kind TEXT NOT NULL, request TEXT UNIQUE REFERENCES session_requests(id) ON DELETE CASCADE,
    client_key TEXT, payload TEXT NOT NULL, delivery TEXT NOT NULL, created INTEGER NOT NULL,
    updated INTEGER NOT NULL, UNIQUE(session,client_key)
  );
  CREATE INDEX session_outbox ON session_commands(run_id,delivery,created);
  CREATE INDEX turn_commands ON session_commands(turn);
  -- Old clients may still have an open SQLite connection after migration.
  -- Never let one reclassify a session as an ordinary proposal.
  CREATE TRIGGER guard_session_job BEFORE UPDATE OF status,origin,plan ON jobs
    WHEN OLD.origin='session.turn' AND (NEW.origin<>OLD.origin OR NEW.status='proposed' OR
      (OLD.plan IS NOT NULL AND NEW.plan IS NOT OLD.plan))
    BEGIN SELECT RAISE(ABORT,'交互轮次必须由支持会话的客户端处理'); END;
  PRAGMA user_version=6;
`
