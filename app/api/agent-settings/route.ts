import { agentCredentialRevision, agentSettingsRevision, requireSettingsRevision, settingsFilesHeld, SettingsConflict } from "@/lib/storage/settingsRevision";
import { harnessSettings, saveHarnessSettings } from "@/lib/storage/harnessSettings";
import { decisionModels } from "@/lib/review/jevLocalServer";
import { validateHybridSettings } from "@/lib/team/hybridAgents";
import { readConfig, resolveEndpoint, type Endpoint } from "@/lib/models/provider";
import { legacyRequested, localServerConnection } from "@/lib/models/localModelConnection";
import { minimumLocalWindow, reservedInputTokens } from "@/lib/models/localWindowMinimum";
import { clearModelContextCache } from "@/lib/models/modelContext";
import { clearSearchKeyRejections } from "@/lib/tools/search";
import { log } from "@/lib/platform/log";
import type { HarnessSettings } from "@/lib/types";
import { typeSafeKeyConfigured, saveConfigValues, validateApiKey } from "@/lib/security/credentials";
import { connectionSettings, connectionConfigValues } from "@/lib/models/connections";
import { db } from "@/lib/storage/db";
import { updatePendingTaskRequestLimits } from "@/lib/team/taskCoordinator";
import { sameOriginJson } from "@/lib/security/http";
import { protectionNote, savedKeyUnopened, secretProtection } from "@/lib/security/secretStore";
import { jevServiceSettings } from "@/lib/review/jevService";
import { bots } from "@/lib/team/bots";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/**
 * How keys are kept, and the Diagnostics sentence when saved ones did not open at this start or the OS store failed to
 * save them, so keys went to config.env as plain text (lib/security/secretStore.ts).
 */
function keys() {
  const state = secretProtection();
  const closed = state.unopened.length > 0 || state.reason === "failed" || (state.storeFile && (state.reason === "unavailable" || state.reason === "read-failed"));
  return { keyProtection: state.protection, keyNotice: closed ? protectionNote(state) : "" };
}
/** The switches over work that goes on without the user, each with what a wrong value is told. */
const UNATTENDED_SWITCHES = {
  continueUnattendedRuns: "Choose whether a scheduled run may continue once by itself.",
  continueAfterRestart: "Choose whether chats go on by themselves after Relay was closed.",
  adjustFromExperience: "Choose whether the app may adjust settings from experience.",
  mergeSimilarNotes: "Choose whether the memory upkeep may ask the bot's model to merge similar notes.",
} as const;
/** An older client that does not send one of them keeps the saved one. */
function unattendedSwitches(body: Record<string, unknown>) {
  const values = {} as Record<keyof typeof UNATTENDED_SWITCHES, boolean>, saved = harnessSettings();
  for (const key of Object.keys(UNATTENDED_SWITCHES) as (keyof typeof UNATTENDED_SWITCHES)[]) {
    const value = body[key];
    if (value !== undefined && typeof value !== "boolean") throw new Error(UNATTENDED_SWITCHES[key]);
    values[key] = value ?? saved[key];
  }
  return values;
}
function xApiAgents(roster = bots()) {
  return roster.filter(bot => !bot.tools || bot.tools.includes("x_search")).map(({ id, name }) => ({ id, name }));
}
export async function GET() {
  return Response.json({ revision: agentSettingsRevision(), credentialRevision: agentCredentialRevision(), filesHeld: settingsFilesHeld(),
    settings: harnessSettings(), connections: connectionSettings(), xApiAgents: xApiAgents(),
    typeSafeKeyConfigured: typeSafeKeyConfigured(), ...keys() },
  { headers: { "cache-control": "no-store" } });
}
export async function POST(request: Request) {
  try {
    if (!sameOriginJson(request)) return Response.json({ error: "Settings require a same-origin JSON request." }, { status: 403 });
    const body = await request.json();
    if (db().prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 1").get()) return Response.json({ error: "Stop active runs before changing agent settings." }, { status: 409 });
    const ranges = { maxRounds: [0, 100], maxRunSeconds: [0, 7200], contextTokens: [4096, 1000000], maxOutputTokens: [128, 65536] } as const;
    for (const [key, [min, max]] of Object.entries(ranges)) {
      if (!Number.isInteger(body[key]) || body[key] < min || body[key] > max) throw new Error(`${key} must be from ${min} to ${max}.`);
    }
    // Older clients omit this field; saving another setting must keep their existing allowance.
    const maxTaskRequests = body.maxTaskRequests === undefined ? harnessSettings().maxTaskRequests : body.maxTaskRequests;
    if (!Number.isInteger(maxTaskRequests) || maxTaskRequests < 0 || maxTaskRequests > 1000) throw new Error("Model requests per task must be a whole number from 0 to 1000; 0 means no fixed request limit.");
    if (body.maxRunSeconds > 0 && body.maxRunSeconds < 10) throw new Error("Time per attempt must be 0 (no time limit) or from 10 to 7200 seconds.");
    if (body.applyTaskLimitToExisting !== undefined && typeof body.applyTaskLimitToExisting !== "boolean") throw new Error("Choose whether to apply the request limit to unfinished tasks.");
    const reservedInput = reservedInputTokens();
    const minimumContext = Math.ceil((body.maxOutputTokens + reservedInput) / 1000) * 1000;
    if (body.contextTokens < minimumContext) throw new Error(`Use at least ${minimumContext.toLocaleString("en-US")} context tokens for this output limit and the current tools, or lower the output limit.`);
    const reducerEndpoint = String(body.reducerEndpoint ?? "");
    const reducerModel = String(body.reducerModel ?? "");
    if (Boolean(reducerEndpoint) !== Boolean(reducerModel)) throw new Error("Select both a summarizer endpoint and model, or disable it.");
    // The keys the user removed: only their blanks remove a saved key this start could not open (lib/security/secretStore.ts).
    const cleared = new Set<string>();
    const values = body.connections === undefined ? {} : connectionConfigValues(body.connections, cleared);
    if (values.X_SEARCH_BOT_ID && (values.X_SEARCH_BOT_ID !== process.env.X_SEARCH_BOT_ID || body.connections.xApiBearerToken)
      && !xApiAgents().some(agent => agent.id === values.X_SEARCH_BOT_ID)) {
      throw new Error("Choose an existing agent with the X search tool enabled.");
    }
    // The local server window only needs the tools and a short reply: the response limit shrinks with the window.
    const toolMinimum = minimumLocalWindow(), local = body.connections ? localServerConnection(body.connections.endpoints as Endpoint[]) : undefined;
    const small = body.connections?.endpoints.find((endpoint: { id: string; contextTokens?: number }) => endpoint.contextTokens && endpoint.contextTokens < (endpoint.id === local?.id ? toolMinimum : minimumContext));
    if (small) throw new Error(small.id === local?.id ? `The local server window needs at least ${toolMinimum.toLocaleString("en-US")} tokens for the agent's tools and a short reply.`
      : `Each connection needs at least ${minimumContext.toLocaleString("en-US")} context tokens with the current output limit, or an empty override.`);
    if (reducerEndpoint) {
      if (body.connections !== undefined && !body.connections.endpoints.some((endpoint: { id: string }) => endpoint.id === reducerEndpoint)) throw new Error("The summarizer connection was removed. Select another one or disable summaries.");
      if (body.connections === undefined) resolveEndpoint(reducerEndpoint);
    }
    if (reducerModel.length > 512) throw new Error("The model name is too long.");
    const hybridAgents = validateHybridSettings(body.hybridAgents === undefined ? harnessSettings().hybridAgents : body.hybridAgents,
      body.connections?.endpoints ?? readConfig().endpoints);
    const typeSafeEnabled = body.typeSafeEnabled === true;
    const approvalMode = body.approvalMode ?? harnessSettings().approvalMode;
    if (!["auto", "ask"].includes(approvalMode)) throw new Error("Choose Auto approval or Ask for approval.");
    const typeSafeModel = String(body.typeSafeModel || "jev-1.13.0").trim();
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(typeSafeModel)) throw new Error("Invalid TypeSafe model name.");
    const newKey = body.typeSafeApiKey === undefined ? "" : validateApiKey(body.typeSafeApiKey);
    if (newKey && body.removeTypeSafeKey === true) throw new Error("Choose either replacing or removing the TypeSafe key.");
    // Only the service Jev uses needs its key or address (lib/review/jevService.ts).
    const jevChoice = jevServiceSettings(body, harnessSettings());
    if (typeSafeEnabled && jevChoice.jevService === "typesafe" && (body.removeTypeSafeKey === true || (!newKey && !typeSafeKeyConfigured() && !savedKeyUnopened("TYPESAFE_API_KEY")))) throw new Error("Enter the TypeSafe API key before enabling Jev, or turn Jev off.");
    if (typeSafeEnabled && jevChoice.jevService === "local" && !jevChoice.jevLocalUrl && !decisionModels(true).length) {
      throw new Error("Enter the address of Jev's local service, or get a decision model in Local models, before enabling Jev, or turn Jev off.");
    }
    if (body.saveAttachments !== undefined && typeof body.saveAttachments !== "boolean") throw new Error("Choose whether to save chat attachments into the workspace.");
    // An older client that does not send the switch keeps the saved choice.
    const saveAttachments = body.saveAttachments ?? harnessSettings().saveAttachments;
    if (body.keepTeamOutcomes !== undefined && typeof body.keepTeamOutcomes !== "boolean") {
      throw new Error("Choose whether to keep outcome counts of deleted chats.");
    }
    const keepTeamOutcomes = body.keepTeamOutcomes ?? harnessSettings().keepTeamOutcomes;
    // Jev's three parts, the same way: absent keeps what is saved (lib/storage/harnessSettings.ts jevEnabled).
    const jev = (key: "jevStartChecks" | "jevAssistance" | "jevAnswerReview") => {
      if (body[key] !== undefined && typeof body[key] !== "boolean") throw new Error("Choose which Jev checks to use.");
      return body[key] ?? harnessSettings()[key];
    };
    // The hourly limit of work without the user; an older client that does not send it keeps the saved one. Whether
    // that work is paused is not a field of this form: the Tasks panel pauses and resumes it (lib/team/autonomy.ts).
    const unattendedRequestsPerHour = body.unattendedRequestsPerHour ?? harnessSettings().unattendedRequestsPerHour;
    if (!Number.isInteger(unattendedRequestsPerHour) || unattendedRequestsPerHour < 0 || unattendedRequestsPerHour > 10000) {
      throw new Error("Model requests per hour without you must be a whole number from 0 to 10000; 0 means no limit.");
    }
    const unattended = unattendedSwitches(body);
    const settings: HarnessSettings = { maxTaskRequests, maxRounds: body.maxRounds, maxRunSeconds: body.maxRunSeconds, contextTokens: body.contextTokens,
      autonomyPaused: harnessSettings().autonomyPaused, unattendedRequestsPerHour, ...unattended,
      hybridAgents, maxOutputTokens: body.maxOutputTokens, reducerEndpoint, reducerModel, typeSafeEnabled, typeSafeModel,
      approvalMode, saveAttachments, keepTeamOutcomes,
      jevStartChecks: jev("jevStartChecks"), jevAssistance: jev("jevAssistance"), jevAnswerReview: jev("jevAnswerReview"), ...jevChoice };
    if (newKey || body.removeTypeSafeKey === true) values.TYPESAFE_API_KEY = newKey;
    if (body.removeTypeSafeKey === true) cleared.add("TYPESAFE_API_KEY");
    requireSettingsRevision(body.revision, agentSettingsRevision());
    const previous = legacyRequested(), mirrored = values.LLAMA_MAX_CTX;
    saveConfigValues(values, cleared, () => {
      saveHarnessSettings(settings);
      if (body.applyTaskLimitToExisting) updatePendingTaskRequestLimits(maxTaskRequests);
    }, () => requireSettingsRevision(body.revision, agentSettingsRevision()));
    // LLAMA_MAX_CTX now copies the local connection's window (lib/models/connections.ts). Only this key's own value is logged, when it changes.
    if (mirrored !== undefined && mirrored !== String(previous ?? "")) log("info", "config.llama_max_ctx_mirrored", { previous, window: Number(mirrored) || null });
    // A connection's URL, key or type may have changed what its models report. A search key refused earlier gets
    // another chance too: the owner may have fixed the account rather than replaced the key (lib/tools/search.ts).
    if (body.connections !== undefined) { clearModelContextCache(); clearSearchKeyRejections(); }
    return Response.json({ revision: agentSettingsRevision(), credentialRevision: agentCredentialRevision(), settings, connections: connectionSettings(), typeSafeKeyConfigured: typeSafeKeyConfigured(), ...keys() }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: error instanceof SettingsConflict ? error.status : 400 }); }
}
