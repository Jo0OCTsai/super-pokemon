// Share the exact predicates between the partial index and readers. A
// malformed historical metadata field must never prevent an upgrade.
export const changeEvent=`type='file_changed' OR (type='tool_completed' AND status='completed'
  AND CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.action') END IN ('write','edit'))`
export const materialEvent=`(${changeEvent}) OR (type='tool_completed' AND
  CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.action') END='test')`

// Additive v8 indexes. No task, approval, prompt, native ID or history copy.
export const progressSchema=`
  CREATE TABLE IF NOT EXISTS progress_choices (
    item TEXT PRIMARY KEY, priority INTEGER NOT NULL DEFAULT 0, dismissed TEXT,
    until INTEGER, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS progress_confirmations (
    job INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    seal TEXT NOT NULL, confirmed INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS progress_edits (
    job INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, reported INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS progress_edit_date ON progress_edits(reported);
  CREATE INDEX IF NOT EXISTS progress_confirmation_date ON progress_confirmations(confirmed);
  CREATE INDEX IF NOT EXISTS progress_job_created ON jobs(created,space);
  CREATE INDEX IF NOT EXISTS progress_project_latest ON jobs(space,created DESC);
  CREATE INDEX IF NOT EXISTS progress_project_update ON jobs(space,updated DESC) WHERE status<>'succeeded' OR feedback IS NULL;
  CREATE INDEX IF NOT EXISTS progress_project_observed ON sessions(space,touched);
  CREATE INDEX IF NOT EXISTS progress_project_note ON notes(scope,updated) WHERE status='saved' AND kind='knowledge';
  CREATE INDEX IF NOT EXISTS progress_run_start ON execution_runs(started,job);
  CREATE INDEX IF NOT EXISTS progress_change ON execution_events(run_id,timestamp) WHERE ${materialEvent};
  CREATE INDEX IF NOT EXISTS progress_turn_request ON session_requests(decided,turn);
  CREATE INDEX IF NOT EXISTS progress_job_updated ON jobs(updated,space,status);
  CREATE INDEX IF NOT EXISTS progress_job_parent ON jobs(parent,space) WHERE parent IS NOT NULL;
  CREATE INDEX IF NOT EXISTS progress_job_list ON jobs((status IN ('queued','running','proposed','unverified')) DESC,id DESC)
    WHERE origin NOT IN ('session.turn','mission.step');
  CREATE INDEX IF NOT EXISTS progress_job_feedback ON jobs(feedback,space,id) WHERE feedback IS NOT NULL;
  CREATE INDEX IF NOT EXISTS progress_record_queue ON execution_records(queued,ref) WHERE kind='job';
  CREATE INDEX IF NOT EXISTS progress_record_start ON execution_records(started,ref) WHERE kind='job';
  CREATE INDEX IF NOT EXISTS progress_record_end ON execution_records(finished,ref) WHERE kind='job';
  CREATE INDEX IF NOT EXISTS progress_event_date ON execution_events(timestamp,run_id);
  CREATE INDEX IF NOT EXISTS progress_event_action ON execution_events(run_id,type,seq) WHERE type IN ('file_changed','tool_completed','agent_completed');
  CREATE INDEX IF NOT EXISTS progress_note_date ON notes(updated,scope) WHERE status='saved' AND kind='knowledge';
  CREATE INDEX IF NOT EXISTS progress_note_job ON notes(job,scope) WHERE job IS NOT NULL;
  CREATE INDEX IF NOT EXISTS progress_workflow_date ON mission_events(created,mission);
  CREATE INDEX IF NOT EXISTS progress_goal_created ON missions(created);
  CREATE INDEX IF NOT EXISTS progress_goal_accepted ON missions(accepted) WHERE accepted IS NOT NULL;
  CREATE INDEX IF NOT EXISTS progress_attempt_session ON step_attempts(session) WHERE session IS NOT NULL;
  CREATE INDEX IF NOT EXISTS progress_result_job ON artifacts(job,created) WHERE job IS NOT NULL;
  CREATE INDEX IF NOT EXISTS progress_result_date ON artifacts(created);
  CREATE INDEX IF NOT EXISTS progress_result_review ON artifacts(accepted);
  CREATE INDEX IF NOT EXISTS progress_request_time ON session_requests(created,turn);
`
