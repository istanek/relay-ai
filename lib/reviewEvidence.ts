import { createHash } from "node:crypto";
import { excerpt } from "./limits";
import { splitHandle } from "./observations";
import { botToolText } from "./botImage";
type Row = { id: string; name: string; content: string; created: number; state: string; role: string; tool_calls?: string; tool_call_id?: string };
/** Share a bounded budget across observations instead of clipping every source at 1.8 KB. */
export function reviewEvidence(rows: Row[], budget = 18000, redact: (text: string) => string = text => text) {
  const calls = new Map<string, { name: string; arguments: string }>();
  for (const row of rows) {
    if (row.role !== "assistant" || !row.tool_calls) continue;
    try {
      const parsed = JSON.parse(row.tool_calls);
      if (Array.isArray(parsed)) for (const call of parsed) {
        if (typeof call.id === "string" && typeof call.function?.name === "string" && typeof call.function?.arguments === "string") calls.set(call.id, call.function);
      }
    } catch { /* Legacy records may not retain valid arguments. Never infer them. */ }
  }
  const all = rows.filter(row => row.role === "tool" && row.name !== "review_answer");
  const selected = all.slice(-24).map(row => ({ row, original: splitHandle(row.content).content, result: redact(botToolText(row.name, splitHandle(row.content).content)) }));
  const allocated = selected.map(() => 0); let remaining = budget;
  // Water filling keeps short results whole and redistributes their unused space.
  for (;;) {
    const pending = selected.map((item, index) => ({ index, bytes: Buffer.byteLength(item.result) })).filter(item => item.bytes > allocated[item.index]);
    if (!pending.length || remaining < pending.length) break;
    const share = Math.floor(remaining / pending.length);
    for (const item of pending) { const extra = Math.min(share, item.bytes - allocated[item.index]); allocated[item.index] += extra; remaining -= extra; }
  }
  let suppliedBytes = 0, excerpted = selected.length !== all.length, argumentBudget = 6000;
  const evidence = selected.map(({ row, original, result }, index) => {
    // excerpt() adds a marker; reserve its bytes to keep the actual payload bounded.
    const whole = allocated[index] >= Buffer.byteLength(result);
    const text = whole ? result : allocated[index] > 100 ? excerpt(result, allocated[index] - 80) : "[Evidence omitted: review input budget]";
    if (!whole) excerpted = true;
    suppliedBytes += Buffer.byteLength(text);
    const call = calls.get(row.tool_call_id || "");
    // Associate by call ID AND tool name; assistant requests are intent, not proof.
    const args = call?.name === row.name ? redact(call.arguments) : null;
    const requestedAction = args === null ? null : argumentBudget > 100 ? excerpt(args, Math.min(2400, argumentBudget)) : "";
    argumentBudget -= Buffer.byteLength(requestedAction || "");
    if (args !== requestedAction) excerpted = true;
    return { tool: row.name, message_id: row.id, tool_call_id: row.tool_call_id || null, created: row.created, state: row.state,
      requested_action: requestedAction, action_excerpted: args !== requestedAction,
      result: text, excerpted: !whole, original_bytes: Buffer.byteLength(original), original_sha256: createHash("sha256").update(original).digest("hex") };
  });
  return { evidence, coverage: excerpted ? "excerpted" as const : "complete" as const, suppliedBytes, originalBytes: all.reduce((sum, row) => sum + Buffer.byteLength(splitHandle(row.content).content), 0), omittedTools: all.length - selected.length };
}
