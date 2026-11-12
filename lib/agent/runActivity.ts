import { db } from "../storage/db";
import type { RunTaskPhase, StreamEvent } from "../types";

export type ActivityPhase = "preparing" | "model_wait" | "model_output" | "step" | "between_steps" | "finishing";
export type RunActivitySnapshot = { phase: ActivityPhase; task_phase: RunTaskPhase | null; phase_since: number; last_signal: number; last_evidence: number | null; stalled_steps: number; step_label: string };
const WRITE_INTERVAL = 5000;

/** Passive, bounded observations. Output arriving is activity, not evidence of task progress.
 * Persist no prompts, arguments, reasoning, output or stage detail; one small row per run.
 * No timer, model call or recovery action. Failure to record must never affect execution. */
export class RunActivityRecorder {
  private snapshot: RunActivitySnapshot;
  private stages = new Map<string, { label: string; detail?: string; taskPhase?: RunTaskPhase }>();
  private models = new Map<symbol, boolean>();
  private key: string | symbol = "preparing";
  private written = -Infinity;
  private closed = false;
  private finishing = false;
  private save: (snapshot: RunActivitySnapshot) => void;
  private now: () => number;
  constructor(save: (snapshot: RunActivitySnapshot) => void, now: () => number = Date.now) {
    this.save = save; this.now = now;
    const at = now();
    this.snapshot = { phase: "preparing", task_phase: "intake", phase_since: at, last_signal: at, last_evidence: null, stalled_steps: 0, step_label: "" };
    this.flush(true);
  }
  private flush(force = false) {
    if (this.closed || !force && this.now() - this.written < WRITE_INTERVAL) return;
    // A failed write is throttled too; a busy database must not be retried for every token.
    this.written = this.now();
    try { this.save({ ...this.snapshot }); } catch { /* Diagnostics are optional. */ }
  }
  private activity(force = false) {
    if (this.closed) return;
    const stage = [...this.stages].at(-1), model = [...this.models].at(-1);
    const phase: ActivityPhase = this.finishing ? "finishing" : stage ? "step" : model ? model[1] ? "model_output" : "model_wait" : "between_steps";
    const key = this.finishing ? "finishing" : stage?.[0] ?? model?.[0] ?? phase;
    const changed = key !== this.key || phase !== this.snapshot.phase;
    this.snapshot = { ...this.snapshot, phase, step_label: stage?.[1].label ?? "", last_signal: this.now(),
      phase_since: changed ? this.now() : this.snapshot.phase_since };
    this.key = key;
    this.flush(force || changed);
  }
  event(event: StreamEvent) {
    if (this.closed || this.finishing) return;
    if (event.type === "stage") {
      if (event.state === "queued") return;
      let transition = true;
      if (event.state === "active") {
        const old = this.stages.get(event.id);
        const label = event.label.slice(0, 160), detail = event.detail?.slice(0, 512);
        // A new tool or an explicit stage transition changes task activity. A heartbeat
        // from an existing outer tool must not overwrite a nested review's phase.
        const semanticTransition = !!event.taskPhase && (!old || old.taskPhase !== event.taskPhase);
        if (old?.label === label && old?.detail === detail && !semanticTransition) return;
        transition = !old || old.label !== label || semanticTransition;
        if (semanticTransition) this.snapshot.task_phase = event.taskPhase!;
        this.stages.set(event.id, { label, detail, taskPhase: event.taskPhase ?? old?.taskPhase });
        if (this.stages.size > 32) this.stages.delete(this.stages.keys().next().value!);
      } else this.stages.delete(event.id);
      this.activity(transition);
    } else if (event.type === "user_message") {
      this.snapshot.stalled_steps = 0;
      this.snapshot.task_phase = "work";
      this.activity(true);
    }
  }
  model() {
    const id = Symbol("request");
    if (!this.closed && !this.finishing) {
      if (this.snapshot.task_phase === "intake" && !this.stages.size) this.snapshot.task_phase = "work";
      this.models.set(id, false); this.activity(true);
    }
    return {
      output: () => { if (this.models.has(id) && !this.closed && !this.finishing) { this.models.set(id, true); this.activity(); } },
      end: () => { if (this.models.delete(id) && !this.closed && !this.finishing) this.activity(true); },
    };
  }
  evidence(fresh: boolean, stalled: number) {
    if (this.closed || this.finishing) return;
    if (fresh) this.snapshot.last_evidence = this.now();
    this.snapshot.stalled_steps = stalled;
    this.flush(true);
  }
  finish() {
    if (this.closed) return;
    this.finishing = true; this.stages.clear(); this.models.clear(); this.activity(true);
  }
  close() { this.flush(true); this.closed = true; this.stages.clear(); this.models.clear(); }
}

// The provider and HTTP routes can live in different Next server chunks.
const shared = globalThis as typeof globalThis & { relayRunActivity?: Map<string, RunActivityRecorder> };
const active = shared.relayRunActivity ??= new Map<string, RunActivityRecorder>();
export const runActivity = (runId?: string) => runId ? active.get(runId) : undefined;

export function startRunActivity(runId: string) {
  const recorder = new RunActivityRecorder(snapshot => {
    db().prepare(`INSERT INTO run_activity (run_id,phase,phase_since,last_signal,last_evidence,stalled_steps,step_label,task_phase)
      SELECT id,?,?,?,?,?,?,? FROM runs WHERE id=? AND status='running'
      ON CONFLICT(run_id) DO UPDATE SET phase=excluded.phase,phase_since=excluded.phase_since,last_signal=excluded.last_signal,
        last_evidence=excluded.last_evidence,stalled_steps=excluded.stalled_steps,step_label=excluded.step_label,task_phase=excluded.task_phase`)
      .run(snapshot.phase, snapshot.phase_since, snapshot.last_signal, snapshot.last_evidence, snapshot.stalled_steps, snapshot.step_label, snapshot.task_phase, runId);
  });
  active.set(runId, recorder);
  return { recorder, close: () => { recorder.close(); if (active.get(runId) === recorder) active.delete(runId); } };
}
