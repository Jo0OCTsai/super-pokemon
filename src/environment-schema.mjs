// Keep receipts even after the shorter activity/session retention windows.
// Files and patches live outside SQLite. On the controller, remote entries
// contain only metadata, never the remote archive.
export const environmentTables = `
  CREATE TABLE environments (
    id TEXT PRIMARY KEY, creation_key TEXT UNIQUE NOT NULL, intent TEXT NOT NULL,
    space TEXT NOT NULL, agent TEXT NOT NULL, instance TEXT NOT NULL,
    plan TEXT NOT NULL, resources TEXT NOT NULL DEFAULT '{}', physical TEXT,
    phase TEXT NOT NULL, retained INTEGER NOT NULL DEFAULT 0,
    cleanup TEXT NOT NULL DEFAULT 'none', error TEXT NOT NULL DEFAULT '',
    created INTEGER NOT NULL, updated INTEGER NOT NULL, used INTEGER, bytes INTEGER,
    current_run TEXT, seal TEXT, revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX owned_copy ON environments(instance,physical) WHERE physical IS NOT NULL AND cleanup<>'cleaned';
  CREATE INDEX environment_activity ON environments(updated DESC);
  CREATE TABLE environment_operations (
    id TEXT PRIMARY KEY, environment TEXT NOT NULL REFERENCES environments(id),
    kind TEXT NOT NULL, token TEXT NOT NULL, status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
    parameters TEXT NOT NULL DEFAULT '{}',
    created INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE(environment,kind,token)
  );
  CREATE INDEX environment_log ON environment_operations(environment,created DESC);
  CREATE TABLE artifacts (
    id TEXT PRIMARY KEY, environment TEXT NOT NULL REFERENCES environments(id),
    job INTEGER, run_id TEXT, session TEXT, turn TEXT, agent TEXT NOT NULL,
    summary TEXT NOT NULL, seal TEXT NOT NULL, created INTEGER NOT NULL, accepted INTEGER,
    UNIQUE(environment,run_id)
  );
  CREATE INDEX environment_results ON artifacts(environment,created DESC);
`

export const environmentSchema = environmentTables + `
  CREATE TABLE environment_controller (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1), instance TEXT UNIQUE NOT NULL
  );
  ALTER TABLE spaces ADD COLUMN environmentAgents TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE jobs ADD COLUMN environment TEXT REFERENCES environments(id);
  ALTER TABLE managed_sessions ADD COLUMN environment TEXT REFERENCES environments(id);
  CREATE UNIQUE INDEX session_copy ON managed_sessions(environment) WHERE environment IS NOT NULL;
  CREATE INDEX jobs_copy ON jobs(environment,status);
  DROP INDEX single_writer;
  CREATE UNIQUE INDEX single_writer ON jobs(space) WHERE status IN ('running','unverified') AND environment IS NULL;
  CREATE UNIQUE INDEX copy_writer ON jobs(environment) WHERE status IN ('running','unverified') AND environment IS NOT NULL;
  CREATE TRIGGER guard_environment_claim BEFORE UPDATE OF status ON jobs
    WHEN NEW.status='running' AND OLD.status='queued' AND
      (NEW.environment IS NOT json_extract(NEW.plan,'$.environment') OR
        (NEW.environment IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM environments e WHERE e.id=NEW.environment AND e.space=NEW.space
            AND e.agent=NEW.agent AND e.cleanup='none' AND e.intent=json_extract(NEW.plan,'$.intent')
            AND e.phase IN ('ready','stopped','awaiting_review'))))
    BEGIN SELECT RAISE(ABORT,'独立执行环境不可用，请检查原环境'); END;
  PRAGMA user_version=7;
`

export const runnerEnvironmentSchema = environmentTables + `
  CREATE TABLE registry.environments (
    id TEXT PRIMARY KEY, intent TEXT NOT NULL, revision INTEGER NOT NULL, seal TEXT NOT NULL
  );
  CREATE TABLE environment_withdrawals (
    id TEXT PRIMARY KEY, intent TEXT NOT NULL, owner TEXT NOT NULL, request TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE registry.environment_withdrawals (id TEXT PRIMARY KEY, seal TEXT NOT NULL);
  PRAGMA user_version=3;
  PRAGMA registry.user_version=3;
`
