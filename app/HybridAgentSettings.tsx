import type { HybridAgents } from "@/lib/team/hybridAgents";

type Props = {
  value: HybridAgents;
  choices: { value: string; label: string }[];
  onChange: (choice: HybridAgents) => void;
};

export default function HybridAgentSettings({ value, choices, onChange }: Props) {
  const selected = value.endpoint && value.model ? JSON.stringify([value.endpoint, value.model]) : "";
  return <>
    <label className="sp-check-field">
      <input type="checkbox" checked={value.enabled} onChange={event => onChange({ ...value, enabled: event.target.checked })} />
      <span>Hybrid agents<small>Let a local agent consult a second model by delegating a read-only task to itself.
        Named teammates keep their own model settings.</small></span>
    </label>
    {value.enabled && <>
      <label className="sp-agent-field"><span>Consultation model</span>
        <select value={selected} onChange={event => {
          const [endpoint, model] = event.target.value ? JSON.parse(event.target.value) : ["", ""];
          onChange({ ...value, endpoint, model });
        }}>
          <option value="">Choose a model on another connection</option>
          {selected && !choices.some(choice => choice.value === selected)
            && <option value={selected}>{value.endpoint} / {value.model} (unavailable)</option>}
          {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
      </label>
      <p className="sp-modal-note">The provider can receive the task, agent instructions, relevant memory and files the teammate reads.
        Requests count toward your task limit and may incur charges. Turning this off stops new hybrid assignments.</p>
      <label className="sp-check-field">
        <input type="checkbox" checked={value.review} onChange={event => onChange({ ...value, review: event.target.checked })} />
        <span>Use this model for independent checks<small>Send the original request, output names and verified input files
          in a separate call without the draft or chat history. Otherwise the local agent checks its work in a separate call.</small></span>
      </label>
    </>}
  </>;
}
