// A revision holds the immutable workflow. Step rows are cursors over it,
// attempts and receipts are append-only history across retries and revisions.
export const missionSchema = `
  CREATE TABLE missions (
    id TEXT PRIMARY KEY, creation_key TEXT UNIQUE NOT NULL, creation_hash TEXT NOT NULL,
    goal TEXT NOT NULL, title TEXT NOT NULL, specification TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL,
    started INTEGER, deadline INTEGER, finished INTEGER, accepted INTEGER, report TEXT, report_seal TEXT, proposal TEXT,
    reworks INTEGER NOT NULL DEFAULT 0, simulated INTEGER NOT NULL, generation INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX mission_list ON missions(updated DESC,id);
  CREATE INDEX mission_queue ON missions(status,updated);
  CREATE TABLE mission_proposals (
    event INTEGER PRIMARY KEY REFERENCES events(id), mission TEXT UNIQUE REFERENCES missions(id),
    decided INTEGER, shared INTEGER NOT NULL DEFAULT 0 CHECK(shared IN (0,1))
  );
  CREATE INDEX goal_inbox ON mission_proposals(event) WHERE decided IS NULL;
  CREATE TABLE mission_plans (
    plan INTEGER PRIMARY KEY REFERENCES plans(id), mission TEXT NOT NULL REFERENCES missions(id),
    revision INTEGER NOT NULL, scope TEXT NOT NULL, previous TEXT NOT NULL
  );
  CREATE TABLE workflow_revisions (
    mission TEXT NOT NULL REFERENCES missions(id), revision INTEGER NOT NULL, snapshot TEXT NOT NULL,
    seal TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(mission,revision)
  );
  CREATE TRIGGER immutable_workflow BEFORE UPDATE ON workflow_revisions
    BEGIN SELECT RAISE(ABORT,'已保存的计划版本不可修改'); END;
  CREATE TABLE workflow_steps (
    mission TEXT NOT NULL, revision INTEGER NOT NULL, step TEXT NOT NULL, position INTEGER NOT NULL,
    status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL,
    attempt TEXT, decision TEXT, inherited INTEGER, previous TEXT, instruction TEXT, due INTEGER, resume_status TEXT, generation INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(mission,revision,step), UNIQUE(mission,revision,position),
    FOREIGN KEY(mission,revision) REFERENCES workflow_revisions(mission,revision)
  );
  CREATE INDEX deferred_steps ON workflow_steps(due) WHERE due IS NOT NULL;
  CREATE INDEX step_attention ON workflow_steps(status,mission,revision);
  CREATE TABLE workflow_dependencies (
    mission TEXT NOT NULL, revision INTEGER NOT NULL, step TEXT NOT NULL, upstream TEXT NOT NULL,
    PRIMARY KEY(mission,revision,step,upstream), CHECK(step<>upstream),
    FOREIGN KEY(mission,revision,step) REFERENCES workflow_steps(mission,revision,step),
    FOREIGN KEY(mission,revision,upstream) REFERENCES workflow_steps(mission,revision,step)
  );
  CREATE TABLE step_attempts (
    id TEXT PRIMARY KEY, mission TEXT NOT NULL, revision INTEGER NOT NULL, step TEXT NOT NULL, ordinal INTEGER NOT NULL,
    environment TEXT, job INTEGER UNIQUE REFERENCES jobs(id), run_id TEXT, session TEXT, turn TEXT,
    artifact TEXT REFERENCES artifacts(id), status TEXT NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
    created INTEGER NOT NULL, finished INTEGER, stale INTEGER, continued INTEGER NOT NULL DEFAULT 0, input_seal TEXT, previous TEXT, instruction TEXT, observation TEXT,
    UNIQUE(mission,revision,step,ordinal),
    FOREIGN KEY(mission,revision,step) REFERENCES workflow_steps(mission,revision,step)
  );
  CREATE INDEX attempt_copy ON step_attempts(environment,mission);
  CREATE INDEX attempt_result ON step_attempts(artifact);
  CREATE INDEX attempt_history ON step_attempts(mission,created DESC);
  CREATE TABLE rework_records (
    evaluation TEXT PRIMARY KEY REFERENCES step_attempts(id), mission TEXT NOT NULL, revision INTEGER NOT NULL,
    previous TEXT NOT NULL REFERENCES step_attempts(id), artifact TEXT NOT NULL REFERENCES artifacts(id),
    issue TEXT NOT NULL, instruction TEXT NOT NULL, automatic INTEGER NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX rework_issues ON rework_records(mission,issue);
  CREATE TABLE mission_events (
    seq INTEGER PRIMARY KEY, mission TEXT NOT NULL REFERENCES missions(id), revision INTEGER NOT NULL,
    step TEXT, kind TEXT NOT NULL, detail TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX mission_timeline ON mission_events(mission,seq DESC);
  CREATE TABLE authorization_records (
    id INTEGER PRIMARY KEY, mission TEXT NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL,
    scope TEXT NOT NULL, granted INTEGER NOT NULL, revoked INTEGER,
    FOREIGN KEY(mission,revision) REFERENCES workflow_revisions(mission,revision)
  );
  CREATE UNIQUE INDEX active_grant ON authorization_records(mission,revision,kind,subject) WHERE revoked IS NULL;
  CREATE INDEX grant_history ON authorization_records(mission,revision,id DESC);
  CREATE TABLE handoffs (
    id TEXT PRIMARY KEY, mission TEXT NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL,
    upstream TEXT NOT NULL REFERENCES step_attempts(id), downstream TEXT NOT NULL REFERENCES step_attempts(id),
    artifact TEXT REFERENCES artifacts(id), scope TEXT NOT NULL, seal TEXT NOT NULL, content TEXT, generation INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL,
    UNIQUE(upstream,downstream,kind), FOREIGN KEY(mission,revision) REFERENCES workflow_revisions(mission,revision)
  );
  CREATE INDEX incoming ON handoffs(downstream,status);
  CREATE INDEX transfers ON handoffs(mission,revision,status);
  CREATE TABLE handoff_receipts (
    handoff TEXT PRIMARY KEY REFERENCES handoffs(id), receipt TEXT NOT NULL, seal TEXT NOT NULL, received INTEGER NOT NULL
  );
  CREATE TABLE verification_records (
    attempt TEXT PRIMARY KEY REFERENCES step_attempts(id), evidence TEXT NOT NULL, seal TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE review_records (
    attempt TEXT PRIMARY KEY REFERENCES step_attempts(id), review TEXT NOT NULL, seal TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE effect_queue (
    id TEXT PRIMARY KEY, mission TEXT NOT NULL REFERENCES missions(id), revision INTEGER NOT NULL,
    attempt TEXT NOT NULL REFERENCES step_attempts(id), kind TEXT NOT NULL, status TEXT NOT NULL,
    retries INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL, created INTEGER NOT NULL,
    claimed INTEGER, finished INTEGER, reason TEXT NOT NULL DEFAULT '', UNIQUE(attempt,kind)
  );
  CREATE INDEX due_effects ON effect_queue(status,due);
  CREATE INDEX mission_effects ON effect_queue(mission,revision,status);
  PRAGMA user_version=8;
`
