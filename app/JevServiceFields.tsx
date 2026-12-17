"use client";
import type { ReactNode } from "react";
import type { HarnessSettings } from "@/lib/types";

const LOCAL_NOTE = "A llama-server on this computer that serves a decision model at /v1/systemone, for example NVIDIA Nemotron 3.5 "
  + "Decision. Jev asks it the same questions and reads the answers with the same thresholds, and sends it no key. With a "
  + "TypeSafe key set below, a review goes to TypeSafe whenever this server does not answer; to keep everything on this "
  + "computer, remove the TypeSafe key.";

/**
 * Which service answers Jev (lib/review/jevService.ts): TypeSafe, or a decision model's server on this computer at the
 * address given here. TypeSafe's key and model version, given as `typeSafe`, are shown for both.
 */
export default function JevServiceFields({ settings, onChange, typeSafe }: {
  settings: HarnessSettings; onChange: (settings: HarnessSettings) => void; typeSafe: ReactNode;
}) {
  return <>
    <label className="sp-agent-field"><span>Jev service</span><select aria-label="Jev service" value={settings.jevService}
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
