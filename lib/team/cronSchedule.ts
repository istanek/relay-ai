import { CronExpressionParser } from "cron-parser";

/** Five-field numeric cron only: no seconds, random hashes or special aliases. */
export function cronDates(expression: string, timezone: string, after = Date.now(), count = 3): number[] {
  if (typeof expression !== "string" || expression.length > 120 || expression.trim().split(/\s+/).length !== 5 || !/^[\d*,/\s-]+$/.test(expression)) {
    throw new Error("Use five cron fields: minute hour day-of-month month day-of-week (numbers, *, commas, ranges and / steps).");
  }
  if (typeof timezone !== "string" || !timezone || timezone.length > 100) throw new Error("Choose a valid time zone, for example Europe/Prague.");
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }).format(); }
  catch { throw new Error("Choose a valid time zone, for example Europe/Prague."); }
  if (!Number.isSafeInteger(after)) throw new Error("Invalid schedule date.");
  try {
    const cron = CronExpressionParser.parse(expression.trim(), { tz: timezone, currentDate: new Date(after), endDate: new Date(after + 8 * 366 * 86400000) });
    return cron.take(Math.max(1, Math.min(5, count))).map(date => date.getTime());
  } catch { throw new Error("This cron expression has no valid upcoming date. Check all five fields."); }
}
export const nextCron = (expression: string, timezone: string, after: number) => cronDates(expression, timezone, after, 1)[0];
