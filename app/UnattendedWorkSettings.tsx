"use client";
import type { HarnessSettings } from "@/lib/types";

/**
 * What Settings > Agent > Advanced settings says and asks about work that runs without the user, under the field of its
 * hourly limit: what the limit is for, and whether a scheduled run that stopped may go on once by itself
 * (continueUnattendedRuns; lib/team/scheduledTasks.ts continuation), off unless the user turns it on, and whether a chat
 * goes on after the app was closed or died in the middle of its work (continueAfterRestart;
 * lib/agent/restartContinuations.ts), on unless the user turns it off, and whether the
 * app may change a setting by itself from the experience book (adjustFromExperience; lib/review/selfAdjust.ts), on
 * unless the user turns it off, and whether the daily upkeep of memory may ask the bot's model to merge notes that say
 * nearly the same (mergeSimilarNotes; lib/memory/memoryMerge.ts), off unless the user turns it on.
 */
export default function UnattendedWorkSettings({ settings, onChange }: { settings: HarnessSettings; onChange: (settings: HarnessSettings) => void }) {
  return <>
    <p className="sp-modal-note">A brake on work nobody is watching: scheduled tasks and the teammates they call. When they have made this
      many model requests within an hour, the run that asks for one more stops, you are notified, and scheduled tasks wait until the hour has
      room. Chats you start are not counted or limited. Pause all schedules and Stop everything are in the Tasks panel.</p>
    <label className="sp-check-field">
      <input type="checkbox" checked={settings.continueUnattendedRuns === true}
        onChange={event => onChange({ ...settings, continueUnattendedRuns: event.target.checked })} />
      <span>Let a scheduled run continue once by itself<small>A scheduled run that the app&apos;s end interrupted, or that ended needing
        attention, goes on in the same chat as if you had pressed Continue, once for each occurrence. Never after an action whose outcome is
        unknown, never a run that was stopped, failed or ran out of its limits, and not while work without you is paused or its hour is
        full. The continuation uses the same request allowance as the run it continues. Off unless you turn it on.</small></span>
    </label>
    <label className="sp-check-field">
      <input type="checkbox" checked={settings.continueAfterRestart !== false}
        onChange={event => onChange({ ...settings, continueAfterRestart: event.target.checked })} />
      <span>Let chats go on after Relay was closed<small>When Relay is closed, or stops unexpectedly, while an agent is working in a chat,
        the chat goes on by itself the next time Relay starts, as if you had pressed Continue. It waits up to ten minutes for a local
        model that is still loading. Never a task you stopped, one that has rested for more than a day, or one with an action whose
        outcome is unknown, and not while work without you is paused. If Relay stops unexpectedly again during the continuation, the
        chat waits for you. Scheduled tasks have the switch above. On unless you turn it off.</small></span>
    </label>
    <label className="sp-check-field">
      <input type="checkbox" checked={settings.adjustFromExperience !== false}
        onChange={event => onChange({ ...settings, adjustFromExperience: event.target.checked })} />
      <span>Let Relay adjust itself from experience<small>When a model keeps spending whole responses on thinking, new runs of it think one
        step lower: Medium, then Low, never Off. You are told each time, your own setting is not rewritten, and Relay takes the change back
        when the runs after it end worse. The changes, with Undo, are in Settings &gt; Backup &amp; restore. Nothing new is changed while work
        without you is paused. While it is on, Relay also keeps the request to which a model&apos;s response was lost, cut off or held
        back as unfinished, in its own folder on this computer: the newest 40, none longer than 30 days, and a deleted chat takes its own with it. On unless you
        turn it off; off, no such change applies, no request sent meanwhile is kept, and the requests kept until then are removed within a
        day, also when you turn it back on.</small></span>
    </label>
    <label className="sp-check-field">
      <input type="checkbox" checked={settings.mergeSimilarNotes === true} disabled={settings.adjustFromExperience === false}
        onChange={event => onChange({ ...settings, mergeSimilarNotes: event.target.checked })} />
      <span>Let the memory upkeep merge similar notes with the bot&apos;s model<small>Once a day, in a quiet moment, Relay may send one
        short request to a bot&apos;s own model: do these pairs of the bot&apos;s notes say the same? A pair that does becomes one note made
        only of sentences of the two, word for word, and both go to Settings &gt; Identity &amp; memory, where Restore puts them back. Never
        a note you wrote. It counts toward the hourly limit above, waits behind your chats, does not run while work without you is paused,
        and never makes a server on your machines load a model. It needs the switch above. Off unless you turn it on.</small></span>
    </label>
  </>;
}
