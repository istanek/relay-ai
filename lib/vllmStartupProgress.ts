/** Show the runtime's actual progress, never a timer-derived percentage. */
export function vllmStartupProgress(log: string) {
  const lines = log.split(/[\r\n]/).filter(line => /loading safetensors|loading (?:model )?weights|torch\.compile|compilation|capturing cuda graphs|cuda graph capture|warm.?up/i.test(line));
  return lines.at(-1)?.trim().slice(-500) || '';
}
