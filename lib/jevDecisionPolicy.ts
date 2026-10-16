/** Choice confidence describes the distribution, never permission or workflow success. */
export function validChoiceDistribution(choice: string, probabilities: Record<string, number>): boolean {
  const values = Object.values(probabilities);
  return values.length > 0 && Object.hasOwn(probabilities, choice)
    && values.every(p => Number.isFinite(p) && p >= 0 && p <= 1)
    && Math.abs(values.reduce((sum, p) => sum + p, 0) - 1) <= .02
    && probabilities[choice] >= Math.max(...values);
}

export function choiceSignals(answer: { value: string; confidence: number; probabilities: Record<string, number> }) {
  if (!validChoiceDistribution(answer.value, answer.probabilities)) return null;
  const ordered = Object.values(answer.probabilities).sort((a, b) => b - a);
  return { selectedProbability: answer.probabilities[answer.value], confidence: answer.confidence,
    runnerUpProbability: ordered[1] ?? 0, margin: ordered[0] - (ordered[1] ?? 0) };
}

/** Gates are purpose-specific product policy; these defaults are not a calibration claim. */
export function clearChoice(answer: { value: string; confidence: number; probabilities: Record<string, number> }, probability = .85, confidence = .75) {
  const signals = choiceSignals(answer);
  return Boolean(signals && signals.selectedProbability >= probability && signals.confidence >= confidence);
}
