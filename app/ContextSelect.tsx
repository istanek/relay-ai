export const presets = [32768, 65536, 131072, 262144, 524288, 1000000];
export const contextLabel = (tokens: number) => tokens === 1000000 ? "1M" : `${Math.round(tokens / 1024)}k`;
export default function ContextSelect({ value, onChange, optional = false, label = "Context window" }: {
  value: number | null; onChange: (value: number | null) => void; optional?: boolean; label?: string;
}) {
  return <label className="sp-agent-field"><span>{label}</span><select aria-label={label} value={value ?? ""} onChange={event => onChange(event.target.value ? Number(event.target.value) : null)}>
    {optional && <option value="">Use Agent setting</option>}
    {value && !presets.includes(value) && <option value={value}>{contextLabel(value)} (saved)</option>}
    {presets.map(tokens => <option key={tokens} value={tokens}>{contextLabel(tokens)}</option>)}
  </select></label>;
}
