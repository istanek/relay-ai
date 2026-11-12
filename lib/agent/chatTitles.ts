/** A script check catches accidental translations without another model call.
 * It is deliberately conservative: mixed-script requests are left to the model,
 * and this is not a detector of different languages sharing the Latin alphabet.
 */
export function conversationTitle(generated: string, question: string): string {
  const shorten = (value: string) => Array.from(value).slice(0, 70).join("");
  const fallback = shorten(question.trim().replace(/\s+/g, " "));
  const candidate = generated.split(/\r?\n/).find(line => line.trim())?.replace(/^["'`*#\s]+|["'`*.\s]+$/g, "").trim() ?? "";
  const letters = Array.from(question.normalize("NFC")).filter(char => /\p{L}/u.test(char));
  const latinRequest = letters.length > 0 && letters.every(char => /\p{Script_Extensions=Latin}/u.test(char));
  const foreignLetters = Array.from(candidate.normalize("NFC")).some(char => /\p{L}/u.test(char) && !/\p{Script_Extensions=Latin}/u.test(char));
  if (!candidate || (latinRequest && foreignLetters)) return fallback;
  return shorten(candidate);
}
