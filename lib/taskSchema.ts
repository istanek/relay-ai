import type { DatabaseSync } from "node:sqlite";

let transactionId = 0;
/** Short synchronous transactions; callers must never await while holding one. */
export function taskTransaction<T>(handle: DatabaseSync, work: () => T): T {
  let outer = true;
  const savepoint = `task_${++transactionId}`;
  try { handle.exec("BEGIN IMMEDIATE"); }
  catch (error) {
    if (!/within a transaction/i.test(String(error))) throw error;
    outer = false; handle.exec(`SAVEPOINT ${savepoint}`);
  }
  try { const result = work(); handle.exec(outer ? "COMMIT" : `RELEASE ${savepoint}`); return result; }
  catch (error) { handle.exec(outer ? "ROLLBACK" : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`); throw error; }
}

export function migrateTaskSchema(handle: DatabaseSync) {
  handle.exec(`
    CREATE TABLE IF NOT EXISTS agent_tasks (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      owner_bot_id TEXT NOT NULL, objective TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'running',
      round_limit INTEGER NOT NULL CHECK(round_limit>0), rounds_used INTEGER NOT NULL DEFAULT 0 CHECK(rounds_used>=0),
      action_started INTEGER NOT NULL DEFAULT 0, contract_version INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 0, event_sequence INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_attempts (
      run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
      work_key TEXT NOT NULL, attempt_no INTEGER NOT NULL CHECK(attempt_no>0),
      previous_run_id TEXT, parent_run_id TEXT, resume_bound INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', started INTEGER NOT NULL, ended INTEGER,
      UNIQUE(task_id, work_key, attempt_no)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_task_attempt_active ON task_attempts(task_id,work_key) WHERE state='running';
    CREATE INDEX IF NOT EXISTS task_attempts_by_root ON task_attempts(task_id,started);
    CREATE INDEX IF NOT EXISTS task_attempts_by_parent ON task_attempts(parent_run_id);
    CREATE TABLE IF NOT EXISTS agent_messages (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
      sender_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      recipient_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('finding','blocker','question')),
      body TEXT NOT NULL, digest TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('queued','answering','answered','unavailable','expired')),
      reply TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '',
      parent_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      reply_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      UNIQUE(sender_run_id,digest)
    );
    CREATE INDEX IF NOT EXISTS agent_messages_recipient ON agent_messages(recipient_run_id,created);
    CREATE INDEX IF NOT EXISTS agent_messages_task ON agent_messages(task_id);
    CREATE TABLE IF NOT EXISTS run_activity (
      run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
      phase TEXT NOT NULL, phase_since INTEGER NOT NULL, last_signal INTEGER NOT NULL,
      last_evidence INTEGER, stalled_steps INTEGER NOT NULL DEFAULT 0, step_label TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS run_context_events (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      delivery_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      source_message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
      source_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('retrieved','result')), created INTEGER NOT NULL,
      PRIMARY KEY(run_id,delivery_id,source_key)
    );
    CREATE TABLE IF NOT EXISTS task_events (
      task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE, sequence INTEGER NOT NULL,
      run_id TEXT, type TEXT NOT NULL, payload TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY(task_id,sequence)
    );
    CREATE TABLE IF NOT EXISTS task_contracts (
      task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE, version INTEGER NOT NULL,
      digest TEXT NOT NULL, payload TEXT NOT NULL, source_run_id TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY(task_id,version)
    );
    CREATE TABLE IF NOT EXISTS task_usage (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, purpose TEXT NOT NULL,
      endpoint TEXT NOT NULL, model TEXT NOT NULL, prompt_tokens INTEGER, completion_tokens INTEGER,
      quality TEXT NOT NULL CHECK(quality IN ('reported','estimated','unknown')), error TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_approvals (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
      request TEXT NOT NULL, action_digest TEXT NOT NULL, actor_binding TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','approved','denied','expired','consumed')),
      created INTEGER NOT NULL, expires INTEGER NOT NULL, decided INTEGER, consumed INTEGER, reason TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS task_approvals_by_run ON task_approvals(run_id,state);
    CREATE TABLE IF NOT EXISTS jev_requests (
      id TEXT PRIMARY KEY, batch_id TEXT,
      run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL, model TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER,
      status TEXT NOT NULL CHECK(status IN ('pending','succeeded','failed')),
      error TEXT NOT NULL DEFAULT '', input_tokens INTEGER, output_tokens INTEGER, duration_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS jev_requests_run ON jev_requests(run_id);
    CREATE INDEX IF NOT EXISTS jev_requests_batch ON jev_requests(batch_id);
    CREATE INDEX IF NOT EXISTS jev_requests_started ON jev_requests(started);
    CREATE TABLE IF NOT EXISTS jev_usage_tracking (id INTEGER PRIMARY KEY CHECK(id=1), started INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS immutable_task_contract BEFORE UPDATE ON task_contracts
      BEGIN SELECT RAISE(ABORT,'Task contract versions are immutable'); END;
  `);
  // Keep the legacy positive-limit CHECK and all foreign keys intact. An explicit
  // flag represents unlimited tasks without rebuilding their history tables.
  if (!(handle.prepare("PRAGMA table_info(agent_tasks)").all() as { name: string }[]).some(column => column.name === "request_limit_unlimited")) {
    handle.exec("ALTER TABLE agent_tasks ADD COLUMN request_limit_unlimited INTEGER NOT NULL DEFAULT 0 CHECK(request_limit_unlimited IN (0,1))");
  }
  handle.prepare("INSERT OR IGNORE INTO jev_usage_tracking VALUES (1,?)").run(Date.now());
}

export function appendTaskEvent(handle: DatabaseSync, taskId: string, runId: string | null, type: string, payload: unknown) {
  const row = handle.prepare("UPDATE agent_tasks SET event_sequence=event_sequence+1,revision=revision+1,updated=? WHERE id=? RETURNING event_sequence")
    .get(Date.now(), taskId) as { event_sequence: number } | undefined;
  if (!row) throw new Error("Task no longer exists.");
  handle.prepare("INSERT INTO task_events VALUES (?,?,?,?,?,?)").run(taskId, row.event_sequence, runId, type, JSON.stringify(payload), Date.now());
}

/** A terminal attempt is never re-opened or overwritten by a late callback. */
export function finishTaskAttempt(handle: DatabaseSync, runId: string, state: string, error = "") {
  const attempt = handle.prepare("SELECT task_id,parent_run_id FROM task_attempts WHERE run_id=? AND state='running'").get(runId) as { task_id: string; parent_run_id: string | null } | undefined;
  if (!attempt) return;
  taskTransaction(handle, () => {
    const updated = handle.prepare("UPDATE task_attempts SET state=?,error=?,ended=? WHERE run_id=? AND state='running'").run(state, error, Date.now(), runId);
    if (!updated.changes) return;
    if (!attempt.parent_run_id) handle.prepare("UPDATE agent_tasks SET state=? WHERE id=?").run(state, attempt.task_id);
    handle.prepare("UPDATE task_approvals SET state='expired',reason=? WHERE run_id=? AND state IN ('pending','approved')").run(`Run ${state}; a new attempt requires a new approval.`, runId);
    // Completed workers' findings still belong in their parent's next prompt. Questions
    // cannot outlive either participant, and no pending message moves to a new attempt.
    handle.prepare(`UPDATE agent_messages SET state='expired',reason='The participating run ended.'
      WHERE (recipient_run_id=? OR (sender_run_id=? AND kind='question')) AND state IN ('queued','answering')`).run(runId, runId);
    appendTaskEvent(handle, attempt.task_id, runId, "attempt_finished", { state, error });
  });
}
