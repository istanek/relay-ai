/** Test/setup driver only: fetch an actual revision before a deliberate complete settings replacement. */
export async function saveAgentSettings(page, patch) {
  return page.evaluate(async patch => {
    const response = await fetch('/api/agent-settings', { cache: 'no-store' }), current = await response.json();
    if (!response.ok) throw new Error(current.error || 'Cannot load agent settings');
    const saved = await fetch('/api/agent-settings', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...current.settings, ...patch, revision: current.revision }) });
    const data = await saved.json();
    if (!saved.ok) throw new Error(data.error || 'Cannot save agent settings');
    return data;
  }, patch);
}

export async function saveGoogleSettings(page, body) {
  return page.evaluate(async body => {
    const response = await fetch('/api/accounts', { cache: 'no-store' }), current = await response.json();
    if (!response.ok) throw new Error(current.error || 'Cannot load account settings');
    const saved = await fetch('/api/accounts', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, revision: current.revision }) });
    const data = await saved.json();
    if (!saved.ok) throw new Error(data.error || 'Cannot save account settings');
    return data;
  }, body);
}
