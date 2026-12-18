"use client";
import type { ReactNode } from "react";
import type { HarnessSettings } from "@/lib/types";

const LOCAL_NOTE = "A decision model on this computer, for example NVIDIA Nemotron 3.5 Decision. Leave the address empty to use the "
  + "decision model in Local models: Relay starts it when Jev needs it. Or give the address of a llama-server you run yourself that "
  + "serves one at /v1/systemone. Jev asks it the same questions and reads the answers with the same thresholds, and sends it no key. With a "
  + "TypeSafe key set below, a review goes to TypeSafe whenever this server does not answer; to keep everything on this "
  + "computer, remove the TypeSafe key.";

/**
 * Which decision model answers Jev (lib/review/jevService.ts): TypeSafe's, or one served on this computer at the
 * address given here. TypeSafe's key and model version, given as `typeSafe`, are shown for both. The field is called
 * "Decision model" (owner, 2026-12-18): a model on this computer is not Jev, it answers Jev's questions.
 */
export default function JevServiceFields({ settings, onChange, typeSafe }: {
  settings: HarnessSettings; onChange: (settings: HarnessSettings) => void; typeSafe: ReactNode;
}) {
  return <>
    <label className="sp-agent-field"><span>Decision model</span><select aria-label="Decision model" value={settings.jevService}
      onChange={event => onChange({ ...settings, jevService: event.target.value === "local" ? "local" : "typesafe" })}>
      <option value="typesafe">TypeSafe</option><option value="local">This computer</option>
    </select></label>
    {settings.jevService === "local" && <>
      <label className="sp-agent-field"><span>Local service address</span><input value={settings.jevLocalUrl} placeholder="http://127.0.0.1:8091/v1"
        onChange={event => onChange({ ...settings, jevLocalUrl: event.target.value })} /></label>
      <p className="sp-modal-note">{LOCAL_NOTE}</p>
    </>}
    {/* TypeSafe's key and version stay visible for a local service too: TypeSafe answers when that server does not. */}
    {typeSafe}
  </>;
}
