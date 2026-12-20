/**
 * What a link in the start-failure window asks for.
 *
 * The window that reports a failed start (showFailure in main.js) is a page that runs no script. Its two links are
 * addresses, and the main process acts when the page is about to go to one: its will-navigate listener prevents every
 * navigation of that window and asks here what the address means.
 *
 * So a link's address must be one whose click raises will-navigate. A link to about:blank does not: Chromium commits
 * it without a request, Electron raises did-navigate only, and the window ends on a blank page with nothing done
 * (Electron 44.4.1). An address in a scheme that nothing serves raises the event and, prevented, goes nowhere: the
 * page keeps its text. The scheme is the window's own, so no other address can mean an action.
 */
export const failureLinks = Object.freeze({ retry: "relay-failure:retry", copy: "relay-failure:copy" });

/**
 * @param {unknown} address where the window was about to go
 * @returns {"retry" | "copy" | null} null for every other address: the navigation is prevented and nothing is done
 */
export function failureAction(address) {
  if (address === failureLinks.retry) return "retry";
  if (address === failureLinks.copy) return "copy";
  return null;
}
