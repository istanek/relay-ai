import assert from "node:assert/strict";

// Run through scripts/ui-design.mjs against its isolated production app.
export async function checkSidebarResize({ page, app, preferences, saveAction, shot }) {
  const divider = page.getByRole("separator", { name: "Conversation sidebar width" });
  const sidebar = page.getByRole("navigation", { name: "Chats" });
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const renderedWidth = async () => Math.round((await sidebar.boundingBox()).width);
  // Windows display scaling can round Electron content sizes by one CSS pixel.
  const waitWidth = width => page.waitForFunction(expected => Math.abs(document.querySelector(".sp-sidebar").getBoundingClientRect().width - expected) <= 1, width);
  const resizeWindow = async width => {
    await app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].setContentSize(value, 820), width);
  };
  async function dragTo(width) {
    const box = await divider.boundingBox();
    await page.mouse.move(box.x + box.width / 2, 250);
    await page.mouse.down();
    await page.mouse.move(width, 250, { steps: 8 });
  }

  await waitWidth(222);
  await input.fill("Keep this draft while resizing conversations.");
  await dragTo(320);
  await waitWidth(320);
  assert.equal((await preferences()).sidebarWidth, 222, "moving the divider does not write on every pointer event");
  await saveAction(() => page.mouse.up());
  assert.equal((await preferences()).sidebarWidth, 320);
  assert.equal(await input.inputValue(), "Keep this draft while resizing conversations.");
  await page.mouse.move(650, 250);
  await shot("sidebar-wide.png");

  await dragTo(440);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await waitWidth(320);
  assert.equal((await preferences()).sidebarWidth, 320, "Escape cancels an unfinished drag");
  assert.equal(await page.locator(".sp-sidebar-dragging").count(), 0);

  await divider.focus();
  await saveAction(() => divider.press("ArrowRight"));
  await waitWidth(330);
  await saveAction(() => divider.press("Home"));
  await waitWidth(222);
  await saveAction(() => divider.press("End"));
  await waitWidth(360);
  // The new 222px history becomes a drawer below 900. Check the width clamp just above that breakpoint.
  await resizeWindow(930);
  await waitWidth(310);
  await resizeWindow(760);
  assert.equal(await sidebar.isVisible(), false);
  assert.equal((await preferences()).sidebarWidth, 360, "a small window must not overwrite the preferred width");
  await shot("sidebar-narrow.png");
  await resizeWindow(520);
  assert.equal(await sidebar.isVisible(), false);
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await waitWidth(280);
  await page.getByRole("button", { name: "Close navigation", exact: true }).click();
  assert.equal(await divider.isVisible(), false);
  assert.equal((await preferences()).sidebarWidth, 360);
  await resizeWindow(1100);
  await waitWidth(360);
  await saveAction(() => divider.dblclick());
  await waitWidth(222);

  await dragTo(352);
  await saveAction(() => page.mouse.up());
  await input.fill("");
  await page.reload();
  await divider.waitFor();
  await waitWidth(352);
  assert.equal((await preferences()).sidebarWidth, 352);
  assert.equal(await renderedWidth(), 352);
  // Leave the regular design checks at their default width.
  await saveAction(() => divider.dblclick());
  await waitWidth(222);
  console.log("Sidebar: mouse resize, draft preservation, save on release, Escape, keyboard bounds, double-click reset, reload persistence and responsive width passed.");
}
