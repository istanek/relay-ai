/** Reserve review capacity from the allowance already remaining; never enlarge the root budget. */
export function codingParentReviewReserve(remainingRequests: number | null): number {
  // Stored for a later explicit finite cap; taskRequestAllowance ignores this
  // reservation while the root is unlimited, so no worker request is withheld.
  if (remainingRequests === null) return 3;
  return Math.min(24, Math.max(3, Math.ceil(remainingRequests / 3)));
}
