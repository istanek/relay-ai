"use client";
import { groupOutcome, roleWords, type ExperienceBook, type ExperienceGroup, type GuardCount, type ToolCount } from "@/lib/review/experienceBook";

const STATUS: Record<string, string> = { needs_review: "needs attention", budget_exhausted: "out of budget", failed: "failed", stopped: "stopped",
  interrupted: "interrupted", running: "running" };
const elapsed = (ms: number | null) => ms === null ? "—" : ms < 90_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`;
const otherEnds = (group: ExperienceGroup) => Object.entries(group.statuses).filter(([status]) => status !== "completed")
  .map(([status, runs]) => `${runs} ${STATUS[status] ?? status}`).join(", ");
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const where = (guard: GuardCount) => guard.models.slice(0, 3).map(model => `${model.model} ${model.runs} of ${model.of}`).join(", ");
const mostOften = (tool: ToolCount) => Object.entries(tool.classes).sort(([, a], [, b]) => b - a).slice(0, 2)
  .map(([name, count]) => `${name.replaceAll("_", " ")} ${count}`).join(", ");

/**
 * The experience book of the last 30 days (lib/review/experienceBook.ts): what the recorded runs came to for each bot on
 * each model, and what they met on the way. Counts only; the sentences at the top are the counts that cross the book's
 * thresholds, and none of them says why.
 */
export default function ExperienceView({ book }: { book: ExperienceBook | null | undefined }) {
  if (!book || !book.runs) return <p className="sp-modal-note">No task run was recorded in the last 30 days.</p>;
  return <>
    <p className="sp-modal-note">{book.runs} runs of {book.tasks} tasks. What a run met is counted for {book.guardedRuns} of them
      {book.keptRuns > 0 && <>; {book.keptRuns} are kept from deleted chats and have their outcome only</>}. These are counts of what was recorded, not causes:
      a bot that gets the hard tasks looks worse.</p>
    {book.observations.length > 0 && <ul className="sp-diagnostics-observations" aria-label="Observations">
      {book.observations.map(item => <li key={item.text}>{item.text}</li>)}
    </ul>}
    <table className="sp-diagnostics-experience" aria-label="Experience by bot and model"><thead><tr><th>Bot and model</th><th>Role</th><th>Runs</th>
      <th>Outcome</th><th>More than one attempt</th><th>A guard acted</th><th>Failed calls</th><th>Median time</th></tr></thead><tbody>
      {book.groups.map(group => <tr key={`${group.botId} ${group.endpoint} ${group.model} ${group.role}`}>
        <td>{group.botName || group.botId}<small> · {group.model} · {group.endpoint}</small></td><td>{roleWords(group.role)}</td><td>{group.runs}</td>
        <td>{groupOutcome(group)}{otherEnds(group) && <small> · {otherEnds(group)}</small>}</td>
        <td>{group.tasks === null ? "—" : `${group.continued} of ${group.tasks} tasks`}</td>
        <td>{group.guardedRuns ? `${group.troubledRuns} of ${group.guardedRuns} runs` : "—"}</td>
        <td>{group.toolFailures}{group.unrecoveredFailures > 0 && <small> · {group.unrecoveredFailures} not made good</small>}</td>
        <td>{elapsed(group.medianMs)}</td>
      </tr>)}
    </tbody></table>
    {book.guards.length > 0 && <table aria-label="What the runs met"><thead><tr><th>What happened</th><th>Runs</th><th>Times</th><th>Where</th></tr></thead>
      <tbody>{book.guards.map(guard => <tr key={guard.guard}>
        <td>{sentence(guard.words)}{guard.routine && <small> · routine</small>}</td><td>{guard.runs}</td><td>{guard.hits}</td><td>{where(guard)}</td>
      </tr>)}</tbody>
    </table>}
    {book.tools.length > 0 && <table aria-label="Tool calls that failed"><thead><tr><th>Tool</th><th>Failed calls</th><th>Not made good</th><th>Runs</th>
      <th>Most often</th></tr></thead><tbody>
      {book.tools.map(tool => <tr key={tool.tool}>
        <td>{tool.tool}</td><td>{tool.failed}</td><td>{tool.unrecovered}</td><td>{tool.runs}</td><td>{mostOften(tool)}</td>
      </tr>)}
    </tbody></table>}
    {book.unknownTools.length > 0 && <p className="sp-modal-note">Calls to a tool the run was not given: {book.unknownTools.map(tool =>
      `${tool.tool} ${tool.calls}× (${tool.bots.map(bot => `${bot.botName || bot.botId} ${bot.calls}`).join(", ")})`).join("; ")}.</p>}
    <p className="sp-modal-note">A guard that acted is the app correcting course: a response recovered, an answer held back, a run closed. It says where runs
      needed help, not that the model was at fault. A failed call that was not made good is one that no later call of the same run repeated with success.
      The sentences above need five runs and three in ten of them.</p>
  </>;
}
