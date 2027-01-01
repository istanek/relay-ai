export type SceneCheck = "scene-game-detail" | "scene-framing" | "scene-fidelity" | "scene-walk" | "scene-modes" | "scene-reference"
  | "scene-geometry" | "scene-routes";
const plain = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const unreal = /\b(?:unreal\w*|ue5|ue\b|pie\b)/;
const switching = /\b(?:prepin\w*|switch\w*|toggl\w*|round.trip|pt\s*\/\s*rt|rt\s*\/\s*pt)\b/;
const pathTracing = /\b(?:path[ -]?trac\w*|pt)\b/;
const movement = /\b(?:walkthrough\w*|walkable|walk[ -]through|wasd|pruchod\w*|prochaz\w*|chodit|chuze|projit)\b/;

export const gameProbe = (key: SceneCheck) => key === "scene-walk" || key === "scene-routes" || key === "scene-modes"
  || key === "scene-framing" || key === "scene-game-detail";

const blenderOnly = /^(?:(?:jen|pouze|vyhradne|only) (?:reality ?scan (?:a|and) )?(?:rendery? v )?blender\w*|blender only)$/;
const skipEngine = /^(?:skip|omit|defer|drop|no|bez|vynech|odloz|zrus) (?:the )?(?:ue5?|unreal(?: engine)?)\b(?: walkthrough| for now| zatim)?(?:,|$)/;
const skipTour = /^(?:neudelal|nedelej|vynech|skip|omit|defer) (?:the )?(?:pruchod v |walkthrough in )(?:ue5?|unreal(?: engine)?)(?:,|$)/;
const omit = /^(?:ue5?|unreal(?: engine)?)(?:,? pruchod(?: a prepinani)?)? (?:uplne |zatim )?(?:vynech|odloz|zrus)(?:,|$)/;
const resume = /\b(?:pridej|obnov|zahrn|udelej|vytvor|spust|vrat|chci|add|include|restore|resume|build|enable|make)\b/;
const resumeTarget = /\b(?:ue5?|unreal|walkthrough|pruchod)\b/;
const requestAgain = /^(?:ue5?|unreal(?: engine)?|pruchod|walkthrough) (?:zase |znovu )?(?:ano|obnov|zahrn|pridej|udelej|chci|again)\b/;

/** Only explicit user directions can retire automatic PIE probes. Keep review and measurement requirements.
 * A later request to build the walkthrough again takes precedence over an earlier deferral. */
export function deferredUnreal(request: string) {
  let deferred = false;
  for (const raw of plain(request).split(/[.!;\n]+/)) {
    const line = raw.trim().replace(/\s+/g, " ").replace(/^(?:asi bych )?(?:ted|zatim|prozatim|now|please|for now) /, "");
    if (!line || line.includes("?") || /^[>"'\x60]/.test(line)) continue;
    if (blenderOnly.test(line) || skipEngine.test(line) || skipTour.test(line) || omit.test(line)) deferred = true;
    const verb = resume.exec(line);
    if (requestAgain.test(line) || (verb && resumeTarget.test(line.slice(verb.index, verb.index + 80)))) deferred = false;
  }
  return deferred;
}

/** Leave mixed requirements and all explicit checks intact. Only a corrected, game-specific requirement
 * can be reported separately after its replacement checks pass. */
export function gameOnlyRequirement(text: string, probes: SceneCheck[]) {
  const line = plain(text);
  return probes.length > 0 && probes.every(gameProbe) && unreal.test(line)
    && !/\b(?:blender\w*|cycles|reality\s*scan|photographs?|fot\w+|renders?|pdf|export\w*|source\w*|(?:a|the|final) report)\b/.test(line);
}

export function sceneRequest(rows: readonly { role: string; run_id?: string | null; content: string }[], runId: string, originId: string) {
  return rows.filter(row => row.role === "user" && (row.run_id === runId || row.run_id === originId))
    .map(row => row.content).join("\n");
}

/** Additional, host-owned observations. Replacing a model-authored command cannot remove them. */
export function sceneRequirements(text: string, context = text): SceneCheck[] {
  const part = plain(text), scope = plain(context);
  const keys: SceneCheck[] = [];
  if (unreal.test(scope)) {
    if (movement.test(part)) keys.push("scene-walk");
    if (movement.test(scope) && /\b(?:koliz\w*|collision\w*|trasy|routes?)\b/.test(part)) keys.push("scene-routes");
    if (switching.test(part) && pathTracing.test(part)) keys.push("scene-modes");
  }
  if (/\b(?:blender\w*|unreal\w*|ue5)\b/.test(scope) && /\b(?:fot(?:ek|k\w*)|fotograf\w*|photos?|reference images?)\b/.test(part)
    && /\b(?:render\w*|reconstruct\w*|model\w*|reconstr\w*|rekonstruk\w*|scen\w*)/.test(part)) keys.push("scene-reference");
  if (/\bblender\w*/.test(scope) && /\b(?:kotovan\w*|vykres\w*|floor[ -]?plan\w*|pudorys\w*|dimensioned)\b/.test(part)
    && /\b(?:rozmer\w*|rekonstr\w*|reconstr\w*|model\w*|scen\w*|measur\w*)/.test(scope)) keys.push("scene-geometry");
  return keys;
}

/** Catch direct success claims in closing answers even when an interrupted run could not call verify_task. */
export function claimsSceneSuccess(answer: string) {
  return plain(answer).split(/[.!?\n]+/).some(line => {
    if (!/\b(?:pt|rt|path[ -]?trac\w*|prechod\w*|prepin\w*|pruchod\w*|walkthrough|wasd|koliz\w*|geometr\w*)\b/.test(line)) return false;
    if (/\b(?:not|never|failed|cannot|unverified|unavailable|ne\w+|chybi|nelze|bez|selha\w*|ceka\w*)\b/.test(line)) return false;
    return /\b(?:verified|works?|working|passes|passed|enabled|active|successfully|funguj\w*|funkcni|overen\w*|overil|hotov\w*|aktivni|zapnut\w*)\b/.test(line);
  });
}

export const sceneAdvice: Record<SceneCheck, string> = {
  "scene-geometry": "Keep scene.json at root or by the model. Load the saved .blend. Send its measurements to relay.blender.measure.",
  "scene-game-detail": "Use dismissContentDrawer=true for the Content Browser. Fix missing materials and proxy geometry, then inspect a fresh game frame.",
  "scene-framing": "Use relay.unreal.preview with the visible subject centered in the actual player view. Inspect framing before delivery.",
  "scene-fidelity": "Compare the requested views to the matching photos with view_image compare_with. Fix visual discrepancies and recheck.",
  "scene-routes": "Test supported routes and a blocked control. Diagnose with routesOnly=true, then include all routes in relay.unreal.preview.",
  "scene-walk": "Need live grounded movement. Use relay.unreal.preview with walk=true on a colliding character.",
  "scene-modes": "Need PIE Lit / Path Tracing / Lit readback. Use relay.unreal.preview with modes=true and the RelayViewport plugin.",
  "scene-reference": "Inspect original and current render together with view_image compare_with. Evaluate fidelity separately.",
};

/** Rephrasing the same visual critique is not progress. The full fix remains in the verification receipt.
 * The existing repeated-final-answer guard still sees a new state when a missing view is repaired. */
export function completionFailure(result: { checkId?: string; evidence: unknown; check: { description: string }; detail: string }) {
  const { checkId, evidence } = result;
  if ((checkId === "scene-fidelity" || checkId === "scene-framing" || checkId === "scene-game-detail")
    && evidence && typeof evidence === "object" && "sceneProbe" in evidence && evidence.sceneProbe === checkId) {
    const missing = "missing" in evidence && Array.isArray(evidence.missing) ? evidence.missing : [];
    const views = ["interior", "exterior", "subject"].filter(view => missing.includes(view));
    return checkId + ": " + sceneAdvice[checkId] + (views.length ? " Missing " + views.join(", ") + "." : "");
  }
  return ((checkId ? checkId + " " : "") + result.check.description + ": " + result.detail).slice(0, 300);
}
