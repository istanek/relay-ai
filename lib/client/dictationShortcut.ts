/**
 * Whether a key press is the dictation shortcut: C wherever you are not typing, Ctrl+Shift+M everywhere.
 *
 * Only while the composer is on screen and nothing modal is open. C pressed on a Settings control used to open the
 * microphone behind Settings, where the "Recording" ring is hidden with the composer, and the words were appended to
 * a draft nobody could see (audit 2026-10-21). Ctrl+K already stands back for an open dialog for the same reason.
 * A disabled composer lets the key through rather than swallowing it.
 */
export type DictationKey = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean };
export type DictationPlace = { typing: boolean; composerShown: boolean; dialogOpen: boolean; disabled?: boolean };

export function asksForDictation(event: DictationKey, place: DictationPlace): boolean {
  if (place.disabled || !place.composerShown || place.dialogOpen) return false;
  const plainC = !event.ctrlKey && !event.metaKey && !event.altKey && (event.key === "c" || event.key === "C") && !place.typing;
  const chord = (event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === "M" || event.key === "m");
  return plainC || chord;
}
