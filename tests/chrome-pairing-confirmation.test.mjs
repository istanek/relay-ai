import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHROME_PAIRED_CONFIRMATION, chromePairedConfirmed } from '../lib/client/chromePairing.ts';

/**
 * After a Chrome browser is paired the page says so by itself. Until the redesign of 3.3.0 the sentence stood beside
 * the Chrome, Screenshot and Share screen buttons above the message box; the redesign made those rows of the Add source
 * menu and left the sentence out, so a pairing ended with a dialog that closed and nothing else (the owner, 2026-12-19:
 * repair this). It is a confirmation in the bar of the sources now.
 */
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a paired browser is confirmed in the words the page had, unless the bar has more to say', () => {
  assert.equal(CHROME_PAIRED_CONFIRMATION, 'Chrome paired. Ask about your current page in chat.');
  assert.equal(chromePairedConfirmed(true, false, false), true, 'a browser was just paired and nothing is shared');
  assert.equal(chromePairedConfirmed(true, true, false), false, 'a shared source says what is shared');
  assert.equal(chromePairedConfirmed(true, false, true), false, 'a tab that is connecting says so');
  assert.equal(chromePairedConfirmed(true, true, true), false);
  // Knowing of a paired browser is not a pairing: the Chrome row of the Add source menu says "Paired · idle" for that.
  for (const sharing of [false, true]) for (const connecting of [false, true]) assert.equal(chromePairedConfirmed(false, sharing, connecting), false);
});

test('the page says it when a pairing completes, and stops saying it at the next thing done with a source', () => {
  // app/ScreenShare.tsx has no component harness here, so its wiring is pinned at the source. The desktop checks named
  // in the last test read the sentence in the window.
  const page = read('app/ScreenShare.tsx');
  // The pairing dialog's poll learns that the extension took the code. Its own stop closes the dialog and clears the
  // bar, so the confirmation is set after it, and not when a dialog or another chat was opened while the stop ran.
  assert.match(page, new RegExp(String.raw`if \(status\.state === "paired" && !automatic\) \{[^}]*?const closing = revision\.current \+ 1;\s*await stop\(\);\s*`
    + String.raw`if \(mounted\.current\) setChromeBrowserPaired\(true\);\s*if \(mounted\.current && revision\.current === closing\) setJustPaired\(true\);\s*return;\s*\}`));
  assert.equal(page.split('setJustPaired(true)').length - 1, 1, 'only a completed pairing is confirmed: learning of a paired browser from a dialog is not one');
  // stop() is where a source dialog opens, a chat or bot is left and a share ends. It clears the confirmation before
  // its first await: an earlier stop still waiting for Relay must not take away the confirmation of a later pairing.
  const stop = page.slice(page.indexOf('const stop = useCallback(async ('), page.indexOf('const closePicker = () => {'));
  const cleared = stop.indexOf('if (mounted.current) setJustPaired(false);');
  assert.ok(cleared > 0, 'stop() clears it');
  assert.ok(cleared < stop.indexOf('await '), 'before anything is awaited');
  assert.equal(page.split('setJustPaired(false)').length - 1, 1);
  // Forgetting the browsers is a button of the Chrome dialog, and opening any source dialog stops first.
  const open = page.slice(page.indexOf('const open = async (mode: "chrome" | "snapshot" | "live") => {'), page.indexOf('const refreshSources = useCallback('));
  assert.match(open, /const stopping = stop\(\);/);
});

test('the confirmation is a status line of the sources bar, shown without a click', () => {
  const page = read('app/ScreenShare.tsx');
  const line = /\{chromePairedConfirmed\(justPaired, Boolean\(sharing\), automaticPending\)\s*&& <span className="rs-screen-paired" role="status">\{CHROME_PAIRED_CONFIRMATION\}<\/span>\}/.exec(page);
  assert.ok(line, 'the line was not found in app/ScreenShare.tsx');
  const bar = page.indexOf('<div className="rs-screen-actions">'), dialog = page.indexOf('{picker && <div className="rs-screen-overlay">');
  assert.ok(bar > 0 && line.index > bar && line.index < dialog, 'it stands in the bar, which is drawn with no dialog and no menu open');
  assert.ok(page.indexOf('{sharing && <div className="rs-screen-live"') < line.index && line.index < page.indexOf('{extensionOutdated && <span role="alert">'),
    'after the shared source, which it never stands beside, and before the warning about an old extension');
  // The interface has no tooltips.
  assert.doesNotMatch(line[0], /title=/);
  // The bar is hidden only while it is empty, and the line has a rule of its own among the bar's.
  const styles = read('app/screenShare.css');
  assert.match(styles, /^\.rs-screen-actions:empty \{ display: none; \}\r?$/m);
  assert.match(styles, /^\.rs-screen-actions > \.rs-screen-paired \{[^}]+\}\r?$/m);
  // What is known of a paired browser, with no pairing just made, stays where the redesign put it.
  assert.ok(read('app/SourceMenu.tsx').includes('Chrome{paired && <small>Paired · idle</small>}'), 'the Chrome row of the Add source menu');
});

test('the desktop checks that pair a browser wait for the sentence the page says', () => {
  // Three checks complete a pairing through the app's window. Each waits for the sentence as soon as the pairing dialog
  // has closed, before it opens the Add source menu or another dialog, so the words here and there cannot part.
  const sentence = CHROME_PAIRED_CONFIRMATION.replaceAll('.', String.raw`\.`);
  for (const check of ['scripts/ui-chrome-browser-pairing.mjs', 'scripts/ui-shared-screen.mjs', 'scripts/ui-chrome-primary.mjs']) {
    assert.match(read(check), new RegExp(String.raw`const confirmation ?= ?page\.getByText\(['"]${sentence}['"], ?\{ ?exact: ?true ?\}\);\s*await confirmation\.waitFor\(\);`), check);
  }
});
