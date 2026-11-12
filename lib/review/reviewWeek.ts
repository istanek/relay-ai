import { db } from "../storage/db";
import { leanReason, negativeLeans, reviewRoute } from "./reviewPresentation";
import type { ReviewWeek, SemanticReview } from "../types";

/**
 * What Jev caught in the last seven days, counted from the receipts the runs already stored.
 *
 * Diagnostics has a lifetime `notVerified` count, which answers "has this ever happened" and nothing else. The
 * question worth asking of a reviewer is whether it is earning its place *now*: a week in which it held nothing
 * back is a week it cost tokens and changed nothing, and a week of held-back runs on one recurring criterion is
 * a prompt that needs fixing, not a reviewer that needs tuning.
 *
 * Counted from `runs.receipt`, not from the review log, so the summary needs no log file and survives a profile
 * whose logs have rotated. `reviewWeekLine` (lib/review/reviewPresentation.ts) says the result in one sentence.
 */
const DAY = 24 * 60 * 60 * 1000;

export function reviewWeek(now = Date.now(), days = 7): ReviewWeek {
  const since = now - days * DAY;
  const week: ReviewWeek = { since, days, reviewed: 0, supported: 0, needsReview: 0, notVerified: 0, unavailable: 0, reasons: [] };
  const counts = new Map<string, number>();
  const rows = db().prepare(`SELECT CASE WHEN json_valid(receipt) THEN json_extract(receipt, '$.semanticReview') END AS review
    FROM runs WHERE ended IS NOT NULL AND ended >= ?`).all(since) as { review: string | null }[];
  for (const row of rows) {
    if (!row.review) continue;
    let review: SemanticReview;
    // A receipt written by an older version, or by a half-finished write: not worth failing a summary over.
    try { review = JSON.parse(row.review) as SemanticReview; } catch { continue; }
    if (!review?.status) continue;
    week.reviewed++;
    const route = reviewRoute(review);
    if (route === "supported") week.supported++;
    else if (route === "unavailable") week.unavailable++;
    else if (route === "needs_review") week.needsReview++;
    else week.notVerified++;
    if (route === "needs_review" || route === "not_verified") {
      // A concern with no leaning criterion is still a reason; the status is what the run was held on.
      const leans = negativeLeans(review);
      for (const id of leans.length ? leans : [review.status]) {
        const reason = leanReason(id);
        counts.set(reason, (counts.get(reason) ?? 0) + 1);
      }
    }
  }
  week.reasons = [...counts].map(([reason, runs]) => ({ reason, runs })).sort((a, b) => b.runs - a.runs || a.reason.localeCompare(b.reason));
  return week;
}
