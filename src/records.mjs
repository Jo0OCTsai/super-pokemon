// Call these helpers inside the transaction that moves the job or plan.
// Feedback, cancellation requests and plan retries may all change "updated".
export function enqueueRecord(store, kind, id, time) {
  store.run(`INSERT INTO execution_records(kind,ref,queued) VALUES(?,?,?)
    ON CONFLICT(kind,ref) DO UPDATE SET queued=excluded.queued,started=NULL,finished=NULL,timeout_seconds=NULL,issue=NULL`,
  kind, id, time)
}

export function startRecord(store, kind, id, queued, started, limit) {
  // The proposal may have been approved by an older client.
  store.run(`INSERT INTO execution_records(kind,ref,queued,started,timeout_seconds) VALUES(?,?,?,?,?)
    ON CONFLICT(kind,ref) DO UPDATE SET queued=excluded.queued,started=excluded.started,
    timeout_seconds=excluded.timeout_seconds,finished=NULL,issue=NULL`, kind, id, queued, started, limit)
}

export function finishRecord(store, kind, id, time, issue = null, queued = null) {
  // A queued item from a previous client may be cancelled before claim.
  store.run(`INSERT INTO execution_records(kind,ref,queued,finished,issue) VALUES(?,?,?,?,?)
    ON CONFLICT(kind,ref) DO UPDATE SET finished=excluded.finished,issue=excluded.issue`, kind, id, queued, time, issue)
}

export function executionRecord(store, kind, id) {
  return store.one(`SELECT queued,started,finished,timeout_seconds AS timeoutSeconds,issue
    FROM execution_records WHERE kind=? AND ref=?`, kind, id) ?? null
}
