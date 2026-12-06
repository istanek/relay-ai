import { botToolText } from "../team/botImage";

/**
 * Records the run makes for itself under a name that is no tool: its recovery after a response cut off at a limit and
 * after an unusable response (recordRunCall in lib/agent/runLoopDispatch.ts; their ids start with the kinds below).
 * The chat and the stored rows keep each as a call and its result. The model reads it as a note of the app in the same
 * place, holding the result as it was recorded: the same words, under the app's name instead of the model's.
 *
 * As a call and its result, the record read to the model as a call it had made, and a model can make such a call again.
 * No server was offered that tool. One that returns the call gets "Unknown tool" back and the run goes on; one that
 * drops it returns a response with no text and no call, which the run can only take as empty. A chat continued after a
 * thinking limit ended that way twice in a row (GLM-5.3-Flash-EXL3 on TensorFold, 2026-12-06): 5 tokens, nothing in
 * them, the same token fingerprint as a call to recover_output when that name was offered in a replay.
 */
export const APP_RECORDS: Readonly<Record<string, string>> = { recover_output: "recover_", recover_stream: "stream_recovery_" };

type RecordedCall = { id: string; function: { name: string } };
/** content: the result's text without an archive marker (splitHandle in ./observations). */
type RecordedResult = { name: string; content: string };

/**
 * The note for an assistant row that is such a record: no text, one call under a record's name with the run's own id,
 * and its result. Undefined for every other row, a model's own call under that name included.
 */
export function appRecordNote(row: { content: string }, calls: readonly RecordedCall[],
  resultOf: (id: string) => RecordedResult | undefined): { name: string; text: string } | undefined {
  const [call] = calls, name = call?.function.name;
  const prefix = name !== undefined && Object.hasOwn(APP_RECORDS, name) ? APP_RECORDS[name] : undefined;
  if (calls.length !== 1 || row.content.trim() || !prefix || !call.id.startsWith(prefix)) return undefined;
  const result = resultOf(call.id);
  if (!result || result.name !== name) return undefined;
  return { name, text: botToolText(name, result.content) };
}
