import { z } from "zod";
import { combinedSignal, wait } from "../platform/limits";
import { operationEffects } from "../tools/operationEffects";

import { dimensions, evaluateBounds, measureScript, routes, routeResults, routeScript } from "./sceneGeometry";
import { evaluateReference, readReference, referenceId, referenceRequest, referenceScript, type ResolveFile } from "./sceneReference";
import {
  dismissDrawer, inspectBlender, inspectEditor, inspectImport, selectCamera, lookAt, modeKey, startPie, switchView, walkForward, walkKey,
} from "./sceneScripts";

type McpPicture = { path: string; sha256: string; bytes: number };
type Data = Record<string, unknown>;
export type Reply = { output: Data; pictures: McpPicture[] };
type Invoke = (name: string, args: Data, signal: AbortSignal) => Promise<Reply>;
const editorPython = "editor_toolset.toolsets.python_scripting.PythonScriptingTools";
const sceneCapture = "SceneCaptureToolset.SceneCaptureToolset";
const options = z.strictObject({
  routes: routes.optional(),
  spawn: z.boolean().optional().describe("With start:true and PIE stopped, capture the initial pawn view before any movement or aiming."),
  viaKeys: z.boolean().optional().describe("For RelayWalkCharacter only. Simulate W and P inside PIE for the selected walk or modes tests."),
  routesOnly: z.boolean().optional().describe("Fast route diagnostics only. No walk, mode changes, aiming or frame capture."),
  dismissContentDrawer: z.boolean().optional().describe("Ask RelayViewport to dismiss a temporary Content Browser drawer before capture."),
  lookAtCm: z.tuple([z.number(), z.number(), z.number()]).optional(),
  project: z.string().min(1).max(2048).optional(), map: z.string().min(1).max(2048).optional(),
  start: z.boolean().optional(), walk: z.boolean().optional(), modes: z.boolean().optional(),
  cameras: z.array(z.string().trim().min(1).max(100)).max(4).optional(),
});
/** Some clients put host actions inside the native dispatcher. Only lift the two exact, argument-free state
 * queries, before admission and approval. Never infer a new destination or start a preview this way. */
const nestedQuery = z.strictObject({
  tool_name: z.enum(["relay.unreal.preflight", "relay.blender.inspect"]), arguments: z.strictObject({}),
});
export function sceneQuery(args: Data) {
  if (args.tool !== "call_tool" || typeof args.arguments !== "string") return args;
  let inner;
  try { inner = JSON.parse(args.arguments); }
  catch {
    // Diagnose the common incomplete outer object. Never dispatch a guessed repair, including an apparently complete script.
    let missingBrace = false;
    try {
      const proposed = JSON.parse(args.arguments + "}");
      missingBrace = Boolean(proposed && typeof proposed === "object" && !Array.isArray(proposed));
    } catch { /* No unambiguous single-brace diagnostic. */ }
    throw new Error("MCP arguments must be valid JSON. Nothing was sent. " + (missingBrace
      ? "The outer object is missing its final }. Close every nested object. For execute_python close script, arguments and the outer object."
      : "Encode one complete object as JSON text and escape string quotes and newlines."));
  }
  const query = nestedQuery.safeParse(inner);
  return query.success ? { ...args, tool: query.data.tool_name, arguments: "{}" } : args;
}

/** Native schemas remain unchanged. Advertise the host actions alongside compatible server tools. */
export function relayActions(tools: readonly { name: string; inputSchema?: Data }[]) {
  const has = (name: string, required: string[]) => tools.some(t => {
    const properties = t.inputSchema?.properties;
    return t.name === name && properties && typeof properties === "object" && required.every(key => Object.hasOwn(properties, key));
  });
  const action = (name: string, text: string, schema: z.ZodType) => ({
    name, description: "Use mcp_call tool=" + name + " directly. Never wrap in call_tool. " + text,
    inputSchema: z.toJSONSchema(schema), relay: true,
  });
  const none = z.strictObject({});
  return [
    ...has("call_tool", ["toolset_name", "tool_name", "arguments"]) ? [
      action("relay.unreal.preflight", "Project, map, unsaved packages, missing material slots, active pawn, renderer and PIE status.", none),
      action("relay.unreal.preview", "Game view, movement, routes and mode proof. Debug collisions with routesOnly before the final preview.", options),
    ] : [],
    ...has("execute_blender_code", ["code", "user_prompt"]) ? [
      action("relay.blender.inspect", "Active scene, units, cameras and lighting.", none),
      action("relay.blender.measure", "Evaluate mesh spans or use reference:true for scene-reference.json. Add lock:true before building to pin it.",
        z.union([dimensions, referenceRequest])),
    ] : [],
  ];
}

const stateSchema = z.object({
  project: z.string().min(1), version: z.string().min(1), map: z.string().min(1), game: z.string(),
  rt: z.number(), pt: z.number(), view: z.string(), pawn: z.string(), character: z.boolean().optional(), walking: z.boolean(),
  relayWalk: z.boolean().optional(),
  unsaved: z.object({ content: z.int().nonnegative(), maps: z.int().nonnegative() }).optional(),
  materials: z.object({
    meshes: z.int().min(0).max(2048), slots: z.int().min(0).max(8192), missing: z.int().min(0).max(8192),
    examples: z.array(z.object({ actor: z.string().max(192), slot: z.string().max(192) })).max(4), truncated: z.boolean(),
  }).optional(),
  location: z.array(z.number()).max(3), lights: z.number(), camera: z.string(),
});
type State = z.infer<typeof stateSchema>;

function unpack(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** Drop only exact duplicate JSON, preserving the structured envelope and all distinct content. */
export function compactMcpOutput(output: Data) {
  const clean = { ...output };
  const blocks = Array.isArray(output.content) ? output.content : [];
  if (blocks.length === 1 && blocks[0]?.type === "text" && typeof blocks[0].text === "string") {
    const text = blocks[0].text;
    const data = output.structuredContent;
    const wrapped = data && typeof data === "object" && Object.keys(data).length === 1 && "result" in data && data.result === text;
    if (Object.keys(blocks[0]).length === 2 && (wrapped || (data !== undefined && text === JSON.stringify(data)))) delete clean.content;
    if (/^Error executing code:|^Rejected by safe mode -|^RuntimeError:|^Error: r\.\w+ is read only!/i.test(text)) clean.error = text.slice(0, 400);
  }
  return clean;
}

function returned(output: Data) {
  const block = Array.isArray(output.content) ? output.content[0] : undefined;
  const data = (output.structuredContent ?? unpack(block?.text)) as Data | undefined;
  if (output.error || !data || !Object.hasOwn(data, "returnValue")) {
    throw new Error(String(block?.text ?? output.error ?? "Unsupported Unreal MCP response").slice(0, 500));
  }
  return unpack(data.returnValue);
}

function sameWorld(a: State, b: State) {
  if (a.project !== b.project || a.map !== b.map || a.game !== b.game || a.pawn !== b.pawn) {
    throw new Error("Project, world or pawn changed. Discard these observations.");
  }
}

function busyBeforeExecution(error: unknown) {
  return !operationEffects(error) && /Not run:.*running a slow task.*blocks editor tools/i.test(String(error));
}

/** The first inspection, like later polls, can arrive during an editor save. Only repeat an explicitly rejected read. */
async function initialState(read: () => Promise<State>, signal: AbortSignal) {
  for (let i = 0; ; i++) {
    try { return await read(); }
    catch (error) {
      if (i >= 4 || !busyBeforeExecution(error)) throw error;
      await wait(250 * (i + 1), signal);
    }
  }
}

async function poll(read: () => Promise<State>, ready: (s: State) => boolean, signal: AbortSignal) {
  for (let i = 0; i < 32; i++) {
    await wait(Math.min(100 + i * 75, 750), signal);
    let current;
    try { current = await read(); }
    catch (error) {
      // Only a state read explicitly rejected during editor startup may be reissued.
      if (i < 6 && busyBeforeExecution(error)) continue;
      throw error;
    }
    if (ready(current)) return current;
  }
  throw new Error("Timed out waiting for the game state. Inspect the active world before another action.");
}

async function movement(state: State, python: (script: string) => Promise<unknown>, read: () => Promise<State>, signal: AbortSignal, viaKeys = false) {
  if (!state.walking || state.location.length !== 3) return 0;
  let distance = 0;
  for (let index = 0; index < 3 && distance < 1; index++) {
    await python(viaKeys ? walkKey : walkForward);
    await wait(390, signal);
    const next = await read();
    sameWorld(state, next);
    if (!next.walking || next.location.length !== 3) return 0;
    distance = Math.hypot(next.location[0] - state.location[0], next.location[1] - state.location[1]);
  }
  return distance;
}

async function preview(opt: z.infer<typeof options>, initial: State, signal: AbortSignal,
  python: (script: string) => Promise<unknown>, read: () => Promise<State>, capture: (s: State) => Promise<void>) {
  if (opt.spawn && (initial.game || !opt.start || opt.routesOnly)) {
    throw new Error("spawn needs start=true and PIE stopped. Use a fresh full preview.");
  }
  if (opt.viaKeys && !opt.walk && !opt.modes) throw new Error("viaKeys needs walk or modes.");
  if (opt.routesOnly && (!opt.routes || opt.modes || opt.walk || opt.lookAtCm || opt.cameras?.length || opt.dismissContentDrawer)) {
    throw new Error("routesOnly needs routes without walk, modes, lookAtCm, cameras or dismissContentDrawer. Use a full preview for final verification.");
  }
  if (!initial.game && opt.start) await python(startPie);
  if (!initial.game && !opt.start) throw new Error("No running game. Set start=true only for an authorized Play In Editor preview.");
  const state = await poll(read, s => Boolean(s.game && s.pawn && s.camera && (!(opt.walk || opt.spawn) || s.walking || s.character === false)), signal);
  if (opt.viaKeys && !state.relayWalk) throw new Error("viaKeys requires RelayWalkCharacter. Inspect the active GameMode and restart PIE after changes.");
  if (opt.walk && state.character === false) {
    throw new Error("PIE uses " + state.pawn.split(".").at(-1) + ", not a Character. End PIE, set and compile the map GameMode's "
      + "default pawn to a colliding Character, save both assets, then restart PIE. A PlayerStart alone cannot supply walking.");
  }
  if (initial.game) sameWorld(initial, state);
  if (initial.map !== state.map || initial.project !== state.project) throw new Error("Editor map changed while starting.");
  const issues: string[] = [];
  let routeChecks;
  if (opt.routes) {
    const reports = routeResults.length(opt.routes.length).parse(await python(routeScript(opt.routes)));
    routeChecks = opt.routes.map((route, i) => {
      const row = reports[i];
      const pass = row.name === route.name && row.length >= 1 && (route.blocked ? row.hit : !row.hit && row.support);
      if (!pass) issues.push("Collision or floor check failed for " + route.name);
      return { ...row, expectedBlocked: Boolean(route.blocked), pass };
    });
    if (opt.routesOnly) {
      sameWorld(state, await read());
      return { ...state, routeChecks, issues, frames: [], diagnosticOnly: true };
    }
  }
  const frames: { camera: string; view: string; role: string; at: number[] }[] = [];
  async function frame(current: State, role: string) {
    sameWorld(state, current);
    await capture(current);
    const after = await read();
    sameWorld(current, after);
    if (after.view !== current.view || after.camera !== current.camera) throw new Error("View changed during capture.");
    frames.push({ camera: current.camera, view: current.view, role, at: current.location });
  }
  if (opt.dismissContentDrawer && await python(dismissDrawer) === "dismissed") await wait(400, signal);
  if (opt.spawn) {
    await wait(450, signal);
    const spawn = await read();
    if (spawn.camera !== state.pawn || !spawn.walking || spawn.location.length !== 3 || spawn.view !== "lit") {
      throw new Error("Need a grounded pawn as the initial view target in Lit.");
    }
    await frame(spawn, "spawn");
  }
  const movedCm = opt.walk ? await movement(state, python, read, signal, opt.viaKeys) : 0;
  if (opt.walk && movedCm < 1) issues.push("No verified walking character displacement with ground contact and collision. "
    + "Check floor support, blockers and background PIE throttling.");
  if (opt.lookAtCm) {
    if (state.camera !== state.pawn) throw new Error("lookAtCm needs the player as view target.");
    await python(lookAt(opt.lookAtCm));
    await wait(360, signal);
  }
  const current = await read();
  await frame(current, current.view === "lit" ? "lit" : "player");
  const modes = opt.modes && current.rt === 1 && current.pt === 1 && current.view === "lit";
  if (opt.modes && !modes) issues.push("Need hardware RT, PT and RelayViewport readback in Lit. No mode change attempted.");
  if (modes) {
    const select = opt.viaKeys ? modeKey : switchView;
    await python(select(true));
    try {
      const active = await poll(read, s => s.view === "pathtracing", signal);
      if (active.rt !== 1 || active.pt !== 1) throw new Error("Renderer support changed during preview.");
      if (active.camera !== current.camera) throw new Error("Camera changed before PT capture.");
      await wait(800, signal);
      await frame(active, "pt");
    } finally {
      if (!signal.aborted) {
        sameWorld(state, await read());
        await python(select(false));
      }
    }
    const restored = await poll(read, s => s.view === "lit", signal);
    sameWorld(state, restored);
    if (restored.camera !== current.camera) throw new Error("Camera changed during mode test.");
  }
  if (opt.cameras?.length) {
    if (current.camera !== state.pawn) throw new Error("Additional cameras require the pawn as initial target.");
    try {
      for (const label of opt.cameras) {
        const name = await python(selectCamera(label));
        await frame(await poll(read, s => s.camera === name, signal), "camera");
      }
    } finally {
      if (!signal.aborted) {
        sameWorld(state, await read());
        await python(selectCamera());
      }
    }
  }
  return { ...current, movedCm, modeRoundTrip: Boolean(modes), routeChecks, frames, issues,
    ...(opt.viaKeys ? { simulatedKeys: [...opt.walk ? ["W"] : [], ...modes ? ["P", "P"] : []] } : {}) };
}

export async function sceneWorkflow(tool: string, raw: string, catalog: readonly { name: string; inputSchema?: Data }[],
  invoke: Invoke, caller?: AbortSignal, progress?: (label: string) => void, local?: ResolveFile): Promise<Reply> {
  const signal = combinedSignal(caller, 90000);
  const pictures: McpPicture[] = [];
  const need = (name: string, fields: string[]) => {
    const schema = catalog.find(entry => entry.name === name)?.inputSchema;
    const props = schema?.properties;
    if (schema?.type !== "object" || !props || typeof props !== "object" || fields.some(key => !Object.hasOwn(props, key))
      || (Array.isArray(schema.required) && schema.required.some(key => !fields.includes(key)))) {
      throw new Error("Missing or incompatible MCP schema for " + name + ". Refresh mcp_list_tools and inspect capabilities.");
    }
  };
  const remote = async (group: string, method: string, args: Data) => {
    signal.throwIfAborted();
    const result = await invoke("call_tool", { toolset_name: group, tool_name: group + "." + method, arguments: args }, signal);
    if (group === sceneCapture) pictures.push(...result.pictures);
    else if (result.pictures.length) throw new Error("Unexpected picture in an editor state response.");
    return result;
  };
  const python = async (content: string) => returned((await remote(editorPython, "execute_python",
    { script: { language: "Python", content } })).output);
  const read = async () => stateSchema.parse(await python(tool === "relay.unreal.preflight" ? inspectImport : inspectEditor));
  const capture = async (state: State) => {
    progress?.("Capturing game viewport");
    const result = await remote(sceneCapture, "CaptureGameViewport", { maxResolution: 1536, world: { refPath: state.game } });
    if (result.output.error || result.pictures.length !== 1) throw new Error("Game viewport capture did not return one decodable image.");
  };
  try {
    const args = JSON.parse(raw);
    if (tool === "relay.blender.measure") {
      need("execute_blender_code", ["code", "user_prompt"]);
      if (args?.reference === true) {
        if (!local) throw new Error("Missing scene workspace.");
        const request = referenceRequest.parse(args);
        const plan = readReference(local);
        const referenceLock = referenceId(plan);
        if (request.lock) return { output: { referenceLock, chains: plan.chains.map(c => c.id) }, pictures: [] };
        const code = referenceScript(plan);
        const result = await invoke("execute_blender_code", { code, user_prompt: "Measure reference geometry" }, signal);
        return { output: { referenceLock, geometry: evaluateReference(plan, result.output, local) }, pictures: [] };
      }
      const plan = dimensions.parse(args);
      const result = await invoke("execute_blender_code", { code: measureScript(plan), user_prompt: "Measure saved geometry" }, signal);
      return { output: { geometry: evaluateBounds(plan, result.output) }, pictures: [] };
    }
    if (tool !== "relay.unreal.preview") z.strictObject({}).parse(args);
    if (tool === "relay.blender.inspect") {
      need("execute_blender_code", ["code", "user_prompt"]);
      return await invoke("execute_blender_code", { code: inspectBlender, user_prompt: "Read Blender scene metadata" }, signal);
    }
    if (tool !== "relay.unreal.preflight" && tool !== "relay.unreal.preview") throw new Error("Unknown Relay scene action.");
    const opt = options.parse(args);
    need("call_tool", ["toolset_name", "tool_name", "arguments"]);
    progress?.("Checking Unreal project and active world");
    const initial = await initialState(read, signal);
    if ((opt.project && initial.project !== opt.project) || (opt.map && initial.map !== opt.map)) {
      throw new Error("The project or editor map differs from the requested target. Preview was not started.");
    }
    const scene = tool === "relay.unreal.preview" ? await preview(opt, initial, signal, python, read, capture) : initial;
    const warnings = [
      ...(!initial.rt || !initial.pt ? ["Path tracing unavailable. Check project settings."] : []),
      ...(initial.materials?.missing ? ["Empty mesh slots. Match imported materials by slot name, inspect the map and repeat preflight."] : []),
      ...(initial.unsaved?.content || initial.unsaved?.maps
        ? ["Unsaved packages in this editor. Check task assets and maps individually. Leave unrelated user changes untouched."] : []),
    ];
    return { pictures, output: { scene, pictures, ...(warnings.length ? { warning: warnings.join(" ") } : {}) } };
  } catch (error) {
    if (operationEffects(error) || caller?.aborted) throw error;
    return { pictures, output: { pictures, error: String(error).slice(0, 800) + " Inspect live state before retrying." } };
  }
}
