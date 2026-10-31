"use client";

import { useId, useState } from "react";
import type { EndpointModels } from "@/lib/types";
import type { ModelReference } from "@/lib/uiPreferenceTypes";
import { assessTaskModel } from "@/lib/taskModelAdvice";
import { useUiPreferences } from "./UiPreferences";
import styles from "./taskModelAdvice.module.css";

/** Advice stays in the draft. Only an explicit model choice updates the bot; it never sends the task. */
export default function TaskModelAdvice({ botName, message, choice, endpoints, disabled, onChoose }: {
  botName: string; message: string; choice: ModelReference | null; endpoints: EndpointModels[] | null;
  disabled: boolean; onChoose: (model: ModelReference) => Promise<void>;
}) {
  const id = useId(), [selected, setSelected] = useState(""), [dismissed, setDismissed] = useState(false);
  const { preferences } = useUiPreferences();
  const advice = assessTaskModel({ message, choice, endpoints, pinnedModels: preferences.pinnedModels });
  const chosen = advice?.alternatives.find(model => JSON.stringify(model) === selected);
  if (!advice || dismissed) return null;
  return <aside className={styles.advice} aria-label="Model advice for this task">
    <details><summary>Consider a cloud model for this task</summary>
    <p>{advice.reason}</p>
    <label htmlFor={id}>Available cloud models</label>
    <div className={styles.actions}>
      <select id={id} value={chosen ? selected : ""} disabled={disabled} onChange={event => setSelected(event.target.value)}>
        <option value="">Choose a model…</option>
        {advice.alternatives.map(model => <option key={JSON.stringify(model)} value={JSON.stringify(model)}>
          {model.model} · {endpoints?.find(endpoint => endpoint.id === model.endpoint)?.label || model.endpoint}
        </option>)}
      </select>
      <button type="button" disabled={disabled || !chosen} onClick={() => { if (chosen) void onChoose(chosen); }}>Use for {botName}</button>
      <button type="button" disabled={disabled} onClick={() => setDismissed(true)}>Keep current model</button>
    </div>
    <small>Updates {botName}’s model for future tasks too. Your draft stays here; send it when ready.</small>
    </details>
  </aside>;
}
