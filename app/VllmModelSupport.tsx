"use client";
import { useState } from "react";
import type { VllmModelSupport as Support } from "@/lib/models/vllmChannels";
import type { VllmSettings } from "@/lib/models/vllmTypes";

// Installed models: a checkpoint the vLLM in use does not support, and whether the other vLLM (release or nightly) does.
export async function switchVllmChannel(channel: "release" | "nightly"): Promise<VllmSettings> {
  const response = await fetch("/api/local-models/vllm/engine", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "use", channel }) });
  const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not switch the vLLM environment.");
  return data.settings;
}

export default function VllmModelSupport({ support, lockReason, onSettings, onAdvanced }:
  { support: Support; lockReason: string; onSettings(settings: VllmSettings): void; onAdvanced(): void }) {
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const other = support.channel === "release" ? "nightly" : "release";
  const otherSupports = other === "nightly" ? support.nightly : support.release;
  const missing = `vLLM${support.active ? ` ${support.active}` : ""} does not support ${support.architecture}`;
  const use = async () => {
    setPending(true); setError("");
    try { onSettings(await switchVllmChannel(other)); } catch (caught) { setError((caught as Error).message); } finally { setPending(false); }
  };
  return <div role="note">
    {otherSupports ? <>
      <p>{missing}. The {other === "nightly" ? `nightly vLLM ${support.nightlyVllm ?? ""}` : "release vLLM"} does. Switch to it, then Load.</p>
      {lockReason && <p>{lockReason}</p>}
      <button disabled={pending || Boolean(lockReason)} onClick={() => void use()}>{pending ? "Switching…" : `Use ${other} vLLM`}</button>
    </> : other === "nightly" && support.nightly === null ? <>
      <p>{missing}. A nightly build of vLLM main may: Relay can install one next to the release vLLM, which stays as it is.</p>
      <button onClick={onAdvanced}>Set up nightly vLLM</button>
    </> : <p>{missing}, and neither does the {other} vLLM installed here. Check for a newer build in Advanced &gt; vLLM engine.</p>}
    {error && <p className="sp-modal-warn" role="alert">{error}</p>}
  </div>;
}
