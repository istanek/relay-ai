/**
 * What the page says by itself once a Chrome browser has been paired (app/ScreenShare.tsx).
 *
 * The pairing dialog closes by itself when the extension has taken the code, while the person is looking at Chrome.
 * Back in Relay nothing is left of the dialog, so the page says what happened and what to do next. Until the redesign
 * of 3.3.0 this sentence stood beside the Chrome, Screenshot and Share screen buttons above the message box for as
 * long as the page knew of a paired browser. Those three are rows of the Add source menu now, where Chrome says
 * "Paired · idle", and the bar they stood in holds only what is going on with a source. So the sentence is a
 * confirmation there: it follows a pairing and stands until the next thing is done with a source or the chat.
 */
export const CHROME_PAIRED_CONFIRMATION = "Chrome paired. Ask about your current page in chat.";

/**
 * Whether the confirmation stands. `justPaired`: a browser was paired and nothing has been stopped or opened since.
 * A tab that is connecting and a shared source have the bar to themselves: each says more than "paired" does.
 */
export const chromePairedConfirmed = (justPaired: boolean, sharing: boolean, connecting: boolean) => justPaired && !sharing && !connecting;
