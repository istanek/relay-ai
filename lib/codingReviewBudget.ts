/** Reserve review capacity from the allowance already remaining; never enlarge the root budget. */
export function codingParentReviewReserve(remainingRequests: number): number {
  return Math.min(24, Math.max(3, Math.ceil(remainingRequests / 3)));
}
