import { createRelayTabClient, connectionErrorMessage } from './client.js';
import { createAutomaticTabWatcher } from './watcher.js';

const client = createRelayTabClient({ chromeApi: chrome });
const watcher = createAutomaticTabWatcher({ chromeApi: chrome, client });
watcher.start();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) return false;
  const action = message?.action === 'status' ? client.ready() : message?.action === 'pairBrowser' ? client.pairBrowser(message.code, { allowAutomatic: message.allowAutomatic === true })
    : message?.action === 'automatic' && typeof message.enabled === 'boolean' ? client.setAutomatic(message.enabled)
    : message?.action === 'forget' ? client.forget() : null;
  if (!action) return false;
  void action.then(() => respond(client.status()), cause => respond({ ...client.status(), error: connectionErrorMessage(cause) })).finally(() => watcher.wake());
  return true;
});
