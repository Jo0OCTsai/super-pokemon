import { accessSync, constants, copyFileSync, existsSync, mkdtempSync, realpathSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../src/store.mjs'
import { saveSpace } from '../src/spaces.mjs'
import { proposeNote, reviewNote } from '../src/memory.mjs'

// searchPath() puts the directory of Node before PATH. A system Node may
// share /usr/bin with ssh, so keep the fixture commands first in that case.
export function fixtureClient(root,commands) {
  for (const name of commands) accessSync(join(root,name),constants.X_OK)
  if (!commands.some(name=>existsSync(join(dirname(process.execPath),name)))) return process.execPath
  const binary = join(root,'fixture-node')
  copyFileSync(process.execPath,binary,constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
  return binary
}

export function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'super-pokemon-unit-')))
  const home=join(root,'private')
  const store=new Store(home)
  t.after(()=>{
    store.close()
    rmSync(root,{recursive:true,force:true})
  })
  function local(id='api',opts={},files={}) {
    const path=opts.root || join(root,id)
    mkdirSync(path,{recursive:true})
    for (const [ref,body] of Object.entries(files)) writeFileSync(join(path,ref),body)
    return saveSpace(store,{id,root:path,...opts})
  }
  function note(scope,body,kind='memory') {
    const n=proposeNote(store,{scope,body,kind})
    return reviewNote(store,n.id,'save')
  }
  return {root,home,store,local,note}
}
export async function until(test,timeout=4500) {
  const start=Date.now()
  while (Date.now()-start<timeout) {
    const value=await test()
    if (value) return value
    await delay(25)
  }
  throw new Error('条件等待超时 '+String(test).slice(0,140))
}

export function asV7(store) {
  store.db.exec(`
    DROP TABLE effect_queue;
    DROP TABLE review_records;
    DROP TABLE verification_records;
    DROP TABLE handoff_receipts;
    DROP TABLE handoffs;
    DROP TABLE authorization_records;
    DROP TABLE rework_records;
    DROP TABLE mission_events;
    DROP TABLE step_attempts;
    DROP TABLE workflow_dependencies;
    DROP TABLE workflow_steps;
    DROP TABLE workflow_revisions;
    DROP TABLE mission_plans;
    DROP TABLE mission_proposals;
    DROP TABLE missions;
    PRAGMA user_version=7;
  `)
}

export function asV6(store) {
  asV7(store)
  store.db.exec(`
    DROP TRIGGER guard_environment_claim;
    DROP INDEX copy_writer;
    DROP INDEX single_writer;
    DROP INDEX session_copy;
    DROP INDEX jobs_copy;
    ALTER TABLE spaces DROP COLUMN environmentAgents;
    ALTER TABLE jobs DROP COLUMN environment;
    ALTER TABLE managed_sessions DROP COLUMN environment;
    DROP TABLE environment_operations;
    DROP TABLE artifacts;
    DROP TABLE environments;
    DROP TABLE environment_controller;
    CREATE UNIQUE INDEX single_writer ON jobs(space) WHERE status IN ('running','unverified');
    PRAGMA user_version=6;
  `)
}

export function asV5(store) {
  asV6(store)
  store.db.exec(`
    DROP TRIGGER guard_session_job;
    DROP TABLE session_commands;
    DROP TABLE session_requests;
    DROP TABLE session_messages;
    DROP TABLE session_turns;
    DROP TABLE managed_sessions;
    ALTER TABLE runner_checks DROP COLUMN interaction;
    ALTER TABLE runner_runs DROP COLUMN session_revision;
    ALTER TABLE runner_runs DROP COLUMN session_seal;
    PRAGMA user_version=5;
  `)
}

// Downgrade only fixtures without Runner data, for the v2, v3 and v4 migrations.
export function asV4(store) {
  asV5(store)
  store.db.exec(`
    DROP TRIGGER require_runner_plan;
    DROP TRIGGER require_dispatch_release;
    DROP TABLE runner_checks;
    DROP TABLE runner_keys;
    DROP TABLE runner_runs;
    DROP INDEX remote_events;
    ALTER TABLE execution_events DROP COLUMN remote_seq;
    ALTER TABLE spaces DROP COLUMN runner;
    ALTER TABLE spaces DROP COLUMN runnerId;
    ALTER TABLE spaces DROP COLUMN agentVersion;
    PRAGMA user_version=4;
  `)
}
