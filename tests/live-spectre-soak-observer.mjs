// Read-only inspection of the synthetic soak run; save its SQLite evidence before cleanup.
import { backup, DatabaseSync } from 'node:sqlite';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';

const [path, log, backupPath] = process.argv.slice(2);
if (!path || !log || !backupPath) throw new Error('Expected isolated database, log and backup paths.');
const started = Date.now(); let seen = false;
while (Date.now() - started < 7300000) {
  if (!existsSync(path)) {
    if (seen) { appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), event: 'database_removed_before_final_observation' })}\n`); break; }
    await new Promise(resolve => setTimeout(resolve, 1000)); continue;
  }
  seen = true;
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const run = db.prepare('SELECT id,status,started,ended,error FROM runs ORDER BY started DESC LIMIT 1').get();
    const counts = db.prepare("SELECT role,name,state,count(*) AS count FROM messages GROUP BY role,name,state ORDER BY count DESC").all();
    appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), run, counts })}\n`);
    if (run && run.status !== 'running') {
      await backup(db, backupPath);
      const snapshot = db.prepare("SELECT role,name,state,detail,content,tool_calls FROM messages ORDER BY rowid").all();
      writeFileSync(`${backupPath}.json`, JSON.stringify({ run, messages: snapshot }, null, 2));
      console.log(JSON.stringify({ saved: true, run: run.id, status: run.status, elapsedMs: run.ended - run.started, backupPath }));
      break;
    }
  } catch (error) { appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), error: String(error) })}\n`); }
  finally { try { db?.close(); } catch { /* The test process may have closed the file. */ } }
  await new Promise(resolve => setTimeout(resolve, 2000));
}
