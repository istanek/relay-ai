// Real interaction with the header's agent menu and with the Agents page. Selecting a bot closes the
// popover; the header remains the visible source of active-bot identity. The menu only chooses since 2026-12-25:
// every agent's settings open from its row of the Agents page (app/AgentsPage.tsx), which stands in the chat's place.
export const activeBot = (page, name) => page.getByRole('button', { name: `Choose bot: ${name}`, exact: true });

const agentsPage = page => page.getByRole('region', { name: 'All agents', exact: true });

/** Leaves the Agents page, where the chat and the header's agent menu are not shown. */
export async function backToChat(page) {
  const agents = agentsPage(page);
  if (!await agents.isVisible()) return;
  await agents.getByRole('button', { name: 'Back to chat', exact: true }).click();
  await agents.waitFor({ state: 'hidden' });
}

export async function openBotMenu(page) {
  await backToChat(page);
  const menu = page.getByRole('region', { name: 'Agents', exact: true });
  if (!await menu.isVisible()) await page.getByRole('button', { name: /^Choose bot: / }).click();
  await menu.waitFor();
  return menu.getByRole('navigation', { name: 'Bots', exact: true });
}

export async function selectBot(page, name) {
  const menu = await openBotMenu(page);
  await menu.getByRole('button', { name, exact: true }).click();
  await activeBot(page, name).waitFor();
}

/** The header's way to the page: it is there in a narrow window too, where the sidebar is closed. */
export async function openAgents(page) {
  const agents = agentsPage(page);
  if (!await agents.isVisible()) {
    await openBotMenu(page);
    await page.getByRole('button', { name: 'Manage agents', exact: true }).click();
    await agents.waitFor();
  }
  return agents;
}

/** Opens a bot's settings. The Agents page stays open under them: backToChat() after they close, for a check of the chat. */
export async function configureBot(page, name) {
  const agents = await openAgents(page);
  await agents.getByRole('button', { name: `Settings · ${name}`, exact: true }).click();
}
