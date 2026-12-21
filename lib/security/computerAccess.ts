import { getBot } from "../team/bots";
import type { BotProfile, ComputerAccess } from "../team/botTypes";
import { getConversation } from "../storage/db";
import { computerToolAllowed } from "./computerAccessPolicy";

/** Check the active actor and the live settings, including calls without a supplied snapshot.
 * A stale snapshot cannot retain a revoked grant or gain newly enabled repair permissions. Protection turned on for a
 * bot during a run is a change too: that run was planned with unprotected tools, and the harness would otherwise keep
 * asking for checks the new profile refuses (a run that answered three times before ending, 2026-12-08). */
export function assertComputerToolAccess(name: string, context: { bot?: BotProfile; conversationId: string }): ComputerAccess | undefined {
  const id = context.bot?.id ?? getConversation(context.conversationId)?.bot_id;
  let current: BotProfile | undefined;
  try { if (id) current = getBot(id); } catch {
    if (context.bot?.computerAccess) throw new Error("This computer access profile no longer exists. Start a new task.");
  }
  const snapshot = context.bot?.computerAccess, live = current?.computerAccess;
  if ((snapshot || context.bot && live) && JSON.stringify(snapshot) !== JSON.stringify(live)) {
    throw new Error("Computer access changed during this task. Start a new task with the current permissions.");
  }
  const access = live ?? snapshot;
  if (!computerToolAllowed(name, access)) {
    throw new Error(access
      ? `${name} is not allowed by this bot's computer access settings. Diagnostic mode only reads; repair commands require enabling them in Bot settings and confirming each action.`
      : "Computer diagnostics and additional folders require a bot with computer access configured in Bot settings.");
  }
  return access;
}

/** Whether the active actor may call `name` now, by the same rule as assertComputerToolAccess, without throwing. */
export function computerToolPermitted(name: string, context: { bot?: BotProfile; conversationId: string }): boolean {
  try { assertComputerToolAccess(name, context); return true; } catch { return false; }
}
