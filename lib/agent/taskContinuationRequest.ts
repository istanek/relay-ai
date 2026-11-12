/** A standalone request to continue is the same user action as Continue task.
 * Keep this deliberately narrow: acknowledgements, quoted text and messages
 * adding a new assignment must not silently inherit a frozen task contract. */
export function isTaskContinuationRequest(message: string): boolean {
  const text = message.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  return /^(?:(?:ok|okay|ano|yes|sure)[,!\s]+)?(?:(?:prosim|please)[,\s]+)?(?:(?:muzes|muzete|can you|could you)[,\s]+)?(?:pokracuj(?:te)?|pokracovat|continue|resume)(?:\s+(?:dal|v praci|v ukolu|the task|the work|working))?(?:[,\s]+(?:prosim|please))?[.!?\s]*$/.test(text);
}
