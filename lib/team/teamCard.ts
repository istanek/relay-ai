import type { BotProfile } from "./botTypes";
import { connectionUrls, listedModel, modelOffered, routedEndpoint } from "../models/modelAvailability";
import { inferencePolicy, statedConcurrency } from "../models/inferenceAdmission";
import { serverId } from "../models/serverRole";
import { isLocalHost } from "../models/localHost";
import { placesServed, widthLine } from "./delegationWidth";

/**
 * What an owner is told about its teammates' models. The prompt head names each teammate and its specialty
 * (lib/team/bots.ts personaInstruction) and stays the same bytes; what can change between runs is here, in the run
 * block: the model a teammate answers with, its connection and window, a model that must load first or that its
 * connection no longer offers, and which teammates wait for one model. Without it an owner chose a teammate by its
 * description alone and gave three tasks at once to teammates that then answered one after another (owner decision
 * 2026-12-04).
 *
 * Only what the app knows without asking a model: the connection's list (/models, kept half a minute, as every run
 * reads it for its own model) of a server on this machine or network. A hosted service is not asked, and no model is
 * asked about itself, which would load it at a router (lib/models/modelContext.ts). What changes by the second is left
 * out: whether a server answers another chat right now is stale before the owner reads it, and the request waits for
 * its turn anyway (lib/models/inferenceAdmission.ts).
 *
 * Since 2026-12-10 the card also states how the tasks delegated to a teammate ended lately (owner decision of that day):
 * how many it handed back and how many ended without a result, over TEAM_RECORD_DAYS days, on the model it has now. A
 * teammate with fewer than TEAM_RECORD_FROM such tasks gets no line, and a team without one reads the card as before,
 * the same bytes. A line names a teammate by its id and then its name, "coder (Forge)", the other way round than the
 * lines above it: with the name first a model wrote the name where a delegation takes the id, and with the id alone a
 * bad record changed almost nothing (measured 2026-12-07 and 2026-12-10, docs/HARNESS.md).
 */
export const TEAM_CARD_LABEL = "Your teammates' models, as the app knows them now:";
export const TEAM_RECORD_DAYS = 30, TEAM_RECORD_FROM = 5;
export const TEAM_RECORD_LABEL = `How the tasks delegated to them in the last ${TEAM_RECORD_DAYS} days ended, each with the model it has now, `
  + "as the app recorded it (a count of endings, not a judgment of the work):";
/** One count of delegated runs: a bot, the model the runs used and how they ended (delegatedRunEndings in lib/storage/db.ts). */
export type TeamEnding = { botId: string; model: string; status: string; runs: number };
/** Handed back: the run ended on its own, with its answer or for its parent's review. Without a result: it failed or ran
 * out of its time or budget. A run that was stopped or cut off by the app closing is neither, and is not counted. */
const HANDED_BACK = ["completed", "needs_review"], NO_RESULT = ["failed", "budget_exhausted"];

/** The connection fields this module reads, declared here rather than imported from ../models/provider: with that import
 * it joins the import cycle the architecture ratchet counts (tests/architecture-budget.test.mjs), as its caller is in it. */
type Endpoint = { id: string; label: string; baseUrl: string; extraUrls?: string[]; type: string; apiKey: string; model?: string };
/** From the caller, for the same reason: a connection by its id (throws when it is gone; resolveEndpoint) and the window
 * the app allows on it (contextLimit). */
export type TeamConnections<E extends Endpoint> = { resolve: (id: string) => E; windowLimit: (endpoint: E) => number };
/** The speaker: the connection and model the owner answers with now. */
type Current<E extends Endpoint> = { endpoint: E; model: string };

/** One teammate as the card states it. own: it has a model of its own; without one it answers with the owner's.
 * lane: the server and model its requests wait for, where that server answers one request at a time.
 * serves: how many requests its connection is set to serve at once, when two or more (lib/team/delegationWidth.ts).
 * record: how its delegated tasks of the last TEAM_RECORD_DAYS days ended, when there were TEAM_RECORD_FROM or more. */
export type TeamMate = { id: string; name: string; own: boolean; model: string; connection: string; window?: number;
  state?: "unloaded" | "not_offered" | "no_connection"; lane?: string; serves?: number; record?: { handedBack: number; noResult: number } };

const FAILS = "a task given to it fails until that changes";
const STATE: Record<NonNullable<TeamMate["state"]>, string> = {
  unloaded: " It is not loaded now: its first answer waits for the model to load.",
  not_offered: ` Its connection does not offer this model now: ${FAILS}.`,
  no_connection: "",
};
const ONE_AT_A_TIME = "share one model that answers one request at a time: tasks given to them together run one after another.";
const listed = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The card's text: a line for each teammate with a model of its own, one line for those that use the owner's, a
 * sentence for each group that waits for one model, and last how the delegated tasks of those with a record ended.
 * "" without teammates. */
export function teamCardText(mates: TeamMate[]): string {
  if (!mates.length) return "";
  const named = (mate: TeamMate) => `${mate.name} (${mate.id})`;
  const lines = mates.filter(mate => mate.own).map(mate => {
    if (mate.state === "no_connection") return `- ${named(mate)}: "${mate.model}", but its connection is no longer configured: ${FAILS}.`;
    const window = mate.window ? `, context window ${mate.window.toLocaleString("en-US")} tokens` : "";
    return `- ${named(mate)}: "${mate.model}" on "${mate.connection}"${window}.${mate.state ? STATE[mate.state] : ""}`;
  });
  const shared = mates.filter(mate => !mate.own);
  if (shared.length) lines.push(`- ${shared.map(named).join(", ")}: your model.`);
  const lanes = new Map<string, string[]>();
  for (const mate of mates) if (mate.lane) lanes.set(mate.lane, [...(lanes.get(mate.lane) ?? []), mate.name]);
  for (const names of lanes.values()) if (names.length > 1) lines.push(`${listed(names)} ${ONE_AT_A_TIME}`);
  // A connection the user set to serve several requests at once: its teammates work at the same time, and a batch
  // may be wider. A teammate whose task would fail is not counted among them.
  const wide = new Map<string, { serves: number; names: string[] }>();
  for (const mate of mates) if (mate.serves && mate.state !== "not_offered" && mate.state !== "no_connection") {
    const entry = wide.get(mate.connection) ?? { serves: mate.serves, names: [] };
    entry.names.push(mate.name);
    wide.set(mate.connection, entry);
  }
  for (const [connection, { serves, names }] of wide) lines.push(widthLine(connection, serves, names));
  const recorded = mates.flatMap(({ id, name, record }) => record ? [`- ${id} (${name}): ${record.handedBack + record.noResult} tasks, `
    + `${record.handedBack} handed back${record.noResult ? `, ${record.noResult} ended without a result` : ""}.`] : []);
  if (recorded.length) lines.push(TEAM_RECORD_LABEL, ...recorded);
  return [TEAM_CARD_LABEL, ...lines].join("\n");
}

/**
 * The card of `bot` while it answers on `current`. Never rejects: what cannot be read is not stated, and a run starts
 * without it. A protected profile cannot delegate and gets none; the caller leaves it out for a worker.
 * endings: how delegated runs ended lately, read by the caller for the same reason as the connections; left out, or
 * when it cannot be read, the card states no record.
 */
export async function teamCard<E extends Endpoint>(bot: BotProfile, roster: BotProfile[], current: Current<E>, connections: TeamConnections<E>,
  signal?: AbortSignal, endings?: () => readonly TeamEnding[]): Promise<string> {
  if (bot.computerAccess) return "";
  const mates = bot.teammates.flatMap(id => roster.filter(item => item.id === id));
  if (!mates.length) return "";
  let ended: readonly TeamEnding[] = [];
  try { ended = endings?.() ?? []; } catch { /* A record that cannot be read is not stated. */ }
  return teamCardText((await Promise.all(mates.map(mate => teamMate(mate, current, connections, signal)))).map(mate => withRecord(mate, ended)));
}

/** The teammate with its record, when the runs delegated to it on the model it has now were enough to state one. */
function withRecord(mate: TeamMate, endings: readonly TeamEnding[]): TeamMate {
  const count = (statuses: string[]) => endings.reduce((sum, row) =>
    sum + (row.botId === mate.id && row.model === mate.model && statuses.includes(row.status) ? row.runs : 0), 0);
  const handedBack = count(HANDED_BACK), noResult = count(NO_RESULT);
  return handedBack + noResult >= TEAM_RECORD_FROM ? { ...mate, record: { handedBack, noResult } } : mate;
}

/** As a delegated task resolves them (lib/team/delegation.ts): the teammate's own connection and model, else the owner's. */
async function teamMate<E extends Endpoint>(mate: BotProfile, current: Current<E>, connections: TeamConnections<E>, signal?: AbortSignal): Promise<TeamMate> {
  const own = Boolean(mate.model), model = mate.model || current.model, base = { id: mate.id, name: mate.name, own, model };
  let endpoint: E;
  try { endpoint = own ? connections.resolve(mate.endpoint) : current.endpoint; } catch { return { ...base, connection: "", state: "no_connection" }; }
  const facts: TeamMate = { ...base, connection: endpoint.label };
  const serves = placesServed(statedConcurrency(endpoint.id));
  if (serves) facts.serves = serves;
  try {
    if (own && endpoint.type !== "anthropic" && connectionUrls(endpoint).every(url => isLocalHost(new URL(url).hostname))) {
      const { offered, listed: entry } = await modelOffered(endpoint, model, signal);
      if (!offered) return { ...facts, state: "not_offered" };
      // The connection's own Model ID is offered without a look at the list; its window and sleep are still there.
      const known = entry ?? await listedModel(endpoint, model, signal);
      if (known?.sleeping) facts.state = "unloaded";
      if (known?.context) facts.window = Math.min(known.context, connections.windowLimit(endpoint));
    }
    // One lane for certain: the same server and the same model. Two models of one server share a lane only when that
    // server is not a router, which is not known before its /props was read, so nothing is said about them.
    const at = await routedEndpoint(endpoint, model, signal);
    if (inferencePolicy(at.baseUrl, at.id, model)?.limit === 1) facts.lane = `${serverId(at.baseUrl)} ${model}`;
  } catch { /* A list that cannot be read, or a run that stopped: nothing more is stated. */ }
  return facts;
}
