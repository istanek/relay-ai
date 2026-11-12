import { getObservation } from "../storage/db";

/** Opaque on purpose: a partial source snippet can be mistaken for replacement code. */
export function historicalArgumentReference(handle: string): string {
  return `[Historical argument omitted, not file content. Recover the exact original arguments with obs_recall handle "${handle}". Read the current file before editing.]`;
}

/** Reject only our own archived placeholders, not ordinary excerpts or another chat's text. */
export function assertWritableArgument(content: string, conversationId: string): void {
  const envelope = /\[Historical argument (?:excerpt, not executable text|omitted, not file content)\. Recover the exact original arguments with obs_recall handle "(args_[a-f0-9]{64})"\. Read the current file before editing\.\]/g;
  for (const match of content.matchAll(envelope)) {
    const row = getObservation(match[1]);
    if (row?.conversation_id !== conversationId || row.tool !== "historical_tool_arguments") continue;
    throw new Error(`Historical argument placeholders cannot be written as file content. No file was changed. Use read_file for the current file or obs_recall with handle "${row.handle}" for the exact original arguments, then retry with complete replacement text. The placeholder may appear in old_text when removing existing corruption.`);
  }
}
