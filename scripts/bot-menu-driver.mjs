// Real interaction with the compact team menu. Selecting a bot closes the
// popover; the header remains the visible source of active-bot identity.
export const activeBot = (page, name) => page.getByRole('button', { name: `Choose bot: ${name}`, exact: true });

export async function openBotMenu(page) {
  // Agents manages the roster. Activity is scoped to the current run.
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

export async function configureBot(page, name) {
  const menu = await openBotMenu(page);
  await menu.getByRole('button', { name: `Configure ${name}`, exact: true }).click();
}
