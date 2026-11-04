// Independent real-Chrome checks of the generated coffee artifact. No model
// calls, runtime mocks, source edits, OS mouse control or native print dialog.
// node scripts/independent-coffee-artifact.mjs <workspace/relay-test> [--partial]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const project = resolve(process.argv[2]), partial = process.argv.includes('--partial');
const file = join(project, 'index.html');
assert.ok(existsSync(file), 'An actual generated index.html is required');
const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex');
const originalHash = digest();
// The host-owned tester may be supplied as a normal command criterion whose
// cwd is the product workspace. Evidence still belongs outside that editable
// workspace, next to the host's other proofs.
const hostRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(hostRoot, 'tests/.tmp', `independent-coffee-${Date.now()}`); mkdirSync(output, { recursive: true });
const proof = { scope: partial ? 'Inspection of unfinished work; not a completed-task validation' : 'Independent functional check of the final generated artifact',
  actualChrome: true, actualModel: false, modelSelfChecks: false, sourceEdited: false, networkBlocked: true,
  file, beforeHash: originalHash, checks: [], failures: [], passed: false };
// Selector adaptation is allowed as the artifact evolves. Behavioral assertions
// below remain independent of the implementation and of model test claims.
const S = {
  cards: '.card', productName: 'h3', productPrice: '.price', add: '.add', cartOpen: '#cartOpen', cart: '#drawer',
  cartClose: '#cartClose', cartItems: '#cartItems .ci', quantity: '.qty-num', total: '#cartTotal', checkout: '#checkout',
  search: '#searchInput', clearSearch: '#searchClear', resultCount: '#resultCount', sort: '#sortSelect', reset: '#resetBrowse',
  details: '.details', detail: '#detailDialog', detailQty: '#detailQty', detailAdd: '#detailAdd',
  discount: '#discInput, #discountCode, #promoCode, input[aria-label*="iscount"], input[placeholder*="ode"]',
  discountRemove: '#discRemove, #discountRemove, #removeDiscount',
  shipping: '#shippingSelect, #shippingMethod, select[aria-label*="hipping"], input[name="ship"]',
  shippingCost: '#shipTotal, #shippingCost, #shippingFee, #cartShipping',
  historyOpen: '#historyOpen, #orderHistoryOpen', history: '#orderHistory, #historyDrawer, #historyDialog',
  savedItems: '#savedItems .ci, #savedList .ci, .saved-item',
  review: '#reviewDialog, #orderReview, #orderReviewDialog, #checkoutDialog',
  receipt: '#receipt, #orderReceipt, .order-receipt, .receipt-only',
  comparison: '#compareDialog, #comparisonDialog, #compareDrawer',
  importFile: 'input[type="file"][accept*="json"]', export: '#exportData, #exportState, #exportBtn',
  animation: '#animationToggle, #motionToggle', shortcuts: '#shortcutsOpen, #helpOpen', compareOpen: '#compareOpen',
};
const money = text => {
  const found = String(text).match(/\$\s*([\d,]+(?:\.\d+)?)/);
  assert.ok(found, `A displayed dollar amount is required: ${text}`); return Number(found[1].replaceAll(',', ''));
};
const closeEnough = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.011, `${message}: expected ${expected.toFixed(2)}, received ${actual}`);
const waitFor = async (fn, message, ms = 2500) => {
  const until = Date.now() + ms; let value;
  do { value = await fn(); if (value) return value; await new Promise(done => setTimeout(done, 50)); } while (Date.now() < until);
  assert.ok(value, message);
};
const visible = locator => locator.filter({ visible: true });
const productCards = page => visible(page.locator(S.cards));
const names = async page => productCards(page).locator(S.productName).allTextContents();
const byRole = (page, name) => page.getByRole('button', { name });
const required = async (locator, label) => { assert.ok(await locator.count(), `Required control is absent: ${label}`); return locator.first(); };
const total = async page => money(await page.locator(S.total).innerText());
const addFirst = async page => {
  const card = productCards(page).first(), name = await card.locator(S.productName).innerText(), price = money(await card.locator(S.productPrice).innerText());
  await card.locator(S.add).click(); return { name, price };
};
const openCart = async page => { await page.locator(S.cartOpen).click(); await waitFor(() => page.locator(S.cart).getAttribute('aria-hidden').then(value => value !== 'true'), 'Cart opens'); };
const closeCart = async page => { await page.locator(S.cartClose).click(); await waitFor(() => page.locator(S.cart).getAttribute('aria-hidden').then(value => value === 'true'), 'Cart closes'); };
const quantity = page => page.locator(S.cartItems).first().locator(S.quantity);
const setQuantity = async (page, value) => { await quantity(page).fill(String(value)); await quantity(page).press('Tab'); };
// The dedicated typed-input scenario tests direct entry. Other features use
// existing increment/decrement controls so one input defect cannot mask them.
const stepQuantity = async (page, value) => {
  for (let count = 0; Number(await quantity(page).inputValue()) !== value && count < 22; count++) {
    const amount = Number(await quantity(page).inputValue());
    await page.locator(S.cartItems).first().getByRole('button', { name: amount < value ? /increase quantity/i : /decrease quantity/i }).click();
  }
  assert.equal(Number(await quantity(page).inputValue()), value);
};
const selectByLabel = async (select, pattern) => {
  const options = await select.locator('option').evaluateAll(items => items.map(item => ({ label: item.textContent.trim(), value: item.value })));
  const option = options.find(item => pattern.test(item.label)); assert.ok(option, `Missing select option ${pattern}`); await select.selectOption(option.value); return option;
};
const displayed = page => page.locator('body').innerText();
const button = async (scope, pattern, label = String(pattern)) => required(visible(scope.getByRole('button', { name: pattern })), label);
const closeVisibleDialog = async page => {
  await page.keyboard.press('Escape');
};
const stored = page => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).sort(([a], [b]) => a.localeCompare(b))));
const merchandise = async page => {
  let value = 0;
  for (const item of await page.locator(S.cartItems).all()) {
    const name = await item.locator('h3,h4,.ci-name,.name').first().innerText();
    const card = page.locator(S.cards).filter({ has: page.locator(S.productName, { hasText: name }) });
    assert.equal(await card.count(), 1, 'A cart row maps to one visible product price');
    value += money(await card.locator(S.productPrice).innerText()) * Number(await item.locator(S.quantity).inputValue());
  }
  return value;
};
const discountAmount = async page => {
  const value = visible(page.locator('#discTotal, #discountAmount, #cartDiscount, #discountTotal'));
  return await value.count() ? money(await value.first().innerText()) : 0;
};
const shippingAmount = async page => {
  const value = await required(visible(page.locator(S.shippingCost)), 'transparent shipping fee');
  const text = await value.innerText(); return /free/i.test(text) ? 0 : money(text);
};
const openHistory = async page => {
  if (await page.locator('#orderHistory').count()) {
    if (await page.locator(S.cart).getAttribute('aria-hidden') === 'true') await openCart(page);
    const history = page.locator('#orderHistory'); await history.scrollIntoViewIfNeeded(); return history;
  }
  const opener = visible(page.locator(S.historyOpen));
  if (await opener.count()) await opener.first().click();
  else await (await button(page, /order history/i)).click();
  const history = await required(visible(page.locator(S.history)), 'order history view'); return history;
};
const confirmDemoOrder = async page => {
  await page.locator(S.checkout).click();
  const review = await required(visible(page.locator(S.review)), 'order review dialog');
  assert.match(await review.innerText(), /demo/i, 'Order review must clearly identify this as a local demo');
  await (await button(review, /confirm|place.*(?:demo|order)/i, 'explicit demo confirmation')).click();
  await waitFor(async () => await page.locator(S.cartItems).count() === 0, 'Confirmation clears the purchased cart');
};
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
async function check(name, run, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1281, height: 900 }, acceptDownloads: true, ...options });
  const page = await context.newPage(); page.setDefaultTimeout(5000);
  const result = { name, passed: false, errors: [], blockedRequests: [], dialogs: [] };
  page.on('pageerror', error => result.errors.push(error.message));
  page.on('dialog', async dialog => { result.dialogs.push({ type: dialog.type(), message: dialog.message() }); await dialog.accept(); });
  await context.route(/^https?:/, route => { result.blockedRequests.push(route.request().url()); return route.abort(); });
  try {
    assert.equal(digest(), originalHash, 'Artifact changed while testing; results are inconclusive');
    await page.goto(pathToFileURL(file).href); await page.locator('h1').waitFor();
    await run(page, result, context);
    assert.deepEqual(result.errors, [], 'No JavaScript exceptions');
    assert.equal(digest(), originalHash, 'The generated artifact remains unchanged'); result.passed = true;
  } catch (error) { result.error = error.message; proof.failures.push({ name, error: error.message }); }
  finally {
    result.screenshot = `${name}.png`; await page.screenshot({ path: join(output, result.screenshot) }).catch(() => {});
    proof.checks.push(result); await context.close(); writeFileSync(join(output, 'proof-in-progress.json'), JSON.stringify(proof, null, 2));
  }
}
try {
  await check('01-initial-images-and-cart', async (page, result) => {
    assert.equal(await productCards(page).count(), 3);
    for (const image of await page.locator('.card img, .story img').all()) {
      await image.scrollIntoViewIfNeeded();
      await waitFor(() => image.evaluate(element => element.complete && element.naturalWidth > 0), 'Visible product/story image decodes');
    }
    const images = await page.locator('.card img, .story img').evaluateAll(items => items.map(image => ({ src: image.getAttribute('src'), loaded: image.complete && image.naturalWidth > 0 })));
    assert.ok(images.length >= 3 && images.every(image => image.loaded)); result.images = images;
    const item = await addFirst(page); await openCart(page);
    assert.ok((await page.locator(S.cart).innerText()).includes(item.name));
    const base = await total(page); assert.ok(base >= item.price);
    await page.locator(S.cartItems).first().getByRole('button', { name: /increase quantity/i }).click();
    assert.equal(await quantity(page).inputValue(), '2');
    await page.reload(); await openCart(page); assert.equal(await quantity(page).inputValue(), '2');
    await page.locator(S.cartItems).first().getByRole('button', { name: /^Remove$/ }).click();
    await waitFor(() => page.locator(S.cart).innerText().then(text => /cart is empty/i.test(text)), 'Explicit removal empties the cart');
  });
  await check('02-cart-keyboard-focus', async page => {
    await addFirst(page); await openCart(page);
    assert.ok(await page.locator(S.cart).evaluate(element => element.contains(document.activeElement)), 'Focus enters the cart dialog');
    for (let count = 0; count < 12; count++) {
      await page.keyboard.press('Tab');
      assert.ok(await page.locator(S.cart).evaluate(element => element.contains(document.activeElement)), 'Tab remains in the modal cart');
    }
    await page.keyboard.press('Escape');
    assert.equal(await page.locator(S.cart).getAttribute('aria-hidden'), 'true');
    assert.ok(await page.locator(S.cartOpen).evaluate(element => element === document.activeElement), 'Escape returns focus to cart opener');
  });
  await check('03-search-filter-clear-empty', async page => {
    const search = await required(page.locator(S.search), 'product search');
    // First Draft also occurs in Midnight Assembly's tasting notes. Last Call
    // is unique across the documented searchable names and notes.
    await search.fill('Last Call');
    await waitFor(async () => JSON.stringify(await names(page)) === JSON.stringify(['Last Call']), 'Search displays only the matching product');
    assert.match(await page.locator(S.resultCount).innerText(), /1/);
    await page.locator('[data-filter="dark"]').click();
    await waitFor(async () => await productCards(page).count() === 0, 'Search combines with category filter');
    assert.match(await page.locator('#products').innerText(), /no\s+(?:matching\s+)?(?:products|results|matches)|\b0\s+(?:of\s+\d+\s+)?products/i);
    await page.locator('[data-filter="all"]').click(); await page.locator(S.clearSearch).click();
    assert.equal(await search.inputValue(), ''); assert.equal(await productCards(page).count(), 3);
    await search.fill('no-such-roast-934918'); assert.equal(await productCards(page).count(), 0);
  });
  await check('04-sort-name-price-both-directions', async page => {
    const sort = await required(page.locator(S.sort), 'product sorting');
    for (const [pattern, kind, reverse] of [[/name.*(?:a.*z|asc)/i, 'name', false], [/name.*(?:z.*a|desc)/i, 'name', true], [/price\s+(?:low|asc)/i, 'price', false], [/price\s+(?:high|desc)/i, 'price', true]]) {
      await selectByLabel(sort, pattern);
      const values = kind === 'name' ? await names(page) : (await productCards(page).locator(S.productPrice).allTextContents()).map(money);
      const sorted = [...values].sort((a, b) => kind === 'name' ? a.localeCompare(b) : a - b); if (reverse) sorted.reverse();
      assert.deepEqual(values, sorted, `Visible ${kind} order matches ${pattern}`);
    }
  });
  await check('05-browse-persistence-reset-keeps-cart', async page => {
    const item = await addFirst(page); await page.locator(S.search).fill('Midnight');
    await page.locator('[data-filter="dark"]').click(); const option = await selectByLabel(page.locator(S.sort), /price\s+(?:high|desc)/i);
    await page.reload(); assert.equal(await page.locator(S.search).inputValue(), 'Midnight'); assert.equal(await page.locator(S.sort).inputValue(), option.value);
    assert.equal(await page.locator('[data-filter="dark"]').getAttribute('aria-pressed'), 'true');
    await page.locator(S.reset).click(); assert.equal(await page.locator(S.search).inputValue(), ''); assert.equal(await productCards(page).count(), 3);
    await openCart(page); assert.ok((await page.locator(S.cart).innerText()).includes(item.name)); assert.equal(await quantity(page).inputValue(), '1');
  });
  await check('06-product-details-and-quantity', async page => {
    const card = productCards(page).first(), title = await card.locator(S.productName).innerText();
    const opener = card.locator(S.details); await opener.click();
    const dialog = page.locator(S.detail); await dialog.waitFor({ state: 'visible' });
    assert.ok((await dialog.innerText()).includes(title)); assert.ok(await dialog.locator('img').evaluate(image => image.complete && image.naturalWidth > 0));
    assert.ok(await dialog.evaluate(element => element.contains(document.activeElement)), 'Focus enters product dialog');
    const amount = page.locator(S.detailQty);
    if (await amount.evaluate(element => element.tagName === 'SELECT')) await amount.selectOption('3'); else await amount.fill('3');
    await page.locator(S.detailAdd).click();
    if (await dialog.isVisible()) await page.keyboard.press('Escape');
    await openCart(page); assert.equal(await quantity(page).inputValue(), '3'); await closeCart(page);
    await opener.click(); await page.keyboard.press('Escape'); assert.ok(!await dialog.isVisible());
    assert.ok(await opener.evaluate(element => document.activeElement === element), 'Focus returns to the product opener');
    await opener.click(); await dialog.waitFor({ state: 'visible' });
  });
  await check('07-quantity-invalid-input-and-storage', async page => {
    await addFirst(page); await openCart(page); await setQuantity(page, 3);
    assert.equal(await quantity(page).inputValue(), '3', 'Typing a quantity updates the cart');
    await page.reload(); await openCart(page);
    assert.equal(await quantity(page).inputValue(), '3', 'A valid typed quantity updates persisted cart state');
    for (const input of ['0', '-2', '21', '1.5', '']) {
      await setQuantity(page, input);
      const value = Number(await quantity(page).inputValue());
      assert.ok(Number.isInteger(value) && value >= 1 && value <= 20, `Invalid input ${JSON.stringify(input)} cannot corrupt quantity`);
      const amount = await total(page); assert.ok(Number.isFinite(amount) && amount >= 0);
      await page.reload(); await openCart(page); assert.equal(Number(await quantity(page).inputValue()), value, 'Stored quantity stays valid and consistent');
    }
  });
  await check('08-remaining-feature-controls', async (page, result) => {
    await addFirst(page); await openCart(page);
    const text = await page.locator('body').innerText();
    const controls = text + '\n' + await page.locator('button,input,select,a').evaluateAll(items => items.map(item => `${item.id} ${item.getAttribute('aria-label') || ''} ${item.closest('label')?.textContent || ''} ${item.textContent || ''}`).join('\n'));
    const requirements = { savedForLater: /save(?:d)?(?:-|\s|_)*(?:for)?(?:-|\s|_)*later/i, discount: /discount|promo/i,
      shipping: /shipping/i, orderHistory: /order(?:-|\s|_)*history|historyOpen/i, exportImport: /export/i,
      animation: /animation|motion/i, shortcuts: /shortcut/i, compare: /compare/i };
    result.present = Object.fromEntries(Object.entries(requirements).map(([name, pattern]) => [name, pattern.test(controls)]));
    result.missing = Object.entries(result.present).filter(([, found]) => !found).map(([name]) => name);
    result.partialWorkNote = partial ? 'Missing controls are unfinished requested scope, not evidence that a completed task regressed.' : null;
    assert.deepEqual(result.missing, [], 'All requested feature entrypoints must exist before their detailed functional scenarios can run');
    assert.ok(text.length > 0);
  });
  await check('09-responsive-360-and-768', async (page, result) => {
    result.widths = [];
    for (const width of [360, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }));
      assert.ok(overflow.width <= overflow.viewport + 1, `No horizontal document overflow at ${width}px`);
      await addFirst(page); await openCart(page);
      await waitFor(async () => { const box = await page.locator(S.cart).boundingBox(); return box.x >= -1 && box.x + box.width <= width + 1; }, 'Cart fits the viewport after its opening transition');
      const box = await page.locator(S.cart).boundingBox();
      await page.locator(S.checkout).scrollIntoViewIfNeeded(); assert.ok(await page.locator(S.checkout).isVisible()); await closeCart(page);
      result.widths.push({ width, overflow, cart: box }); await page.screenshot({ path: join(output, `responsive-${width}.png`) });
    }
  });
  await check('10-saved-for-later-roundtrip', async page => {
    const first = await addFirst(page); await openCart(page); await stepQuantity(page, 3);
    await (await button(page.locator(S.cartItems).first(), /save.*later/i)).click();
    assert.equal(await page.locator(S.cartItems).count(), 0, 'Saved item leaves the purchasing cart');
    let saved = await required(page.locator(S.savedItems), 'persisted saved-for-later entry');
    assert.match(await saved.innerText(), new RegExp(first.name));
    await page.reload(); await openCart(page);
    saved = await required(page.locator(S.savedItems), 'saved entry after reload');
    await (await button(saved, /(?:move|add|return).*cart/i)).click();
    assert.equal(await visible(page.locator(S.savedItems)).count(), 0, 'Moved item no longer appears in saved-for-later');
    assert.equal(await quantity(page).inputValue(), '3', 'Move back preserves the saved quantity');
    await page.reload(); await openCart(page); assert.equal(await quantity(page).inputValue(), '3');
    assert.equal(await visible(page.locator(S.savedItems)).count(), 0, 'Moving back persists without duplicating the saved entry');
  });
  await check('11-discount-valid-invalid-removal', async page => {
    const item = await addFirst(page); await openCart(page);
    const baseline = await total(page), input = await required(page.locator(S.discount), 'discount code');
    const apply = await button(page.locator(S.cart), /apply(?:.*(?:code|discount))?/i);
    await input.fill('INVALID-NIGHT-753'); await apply.click();
    assert.match(await page.locator(S.cart).innerText(), /invalid|not.*valid|not.*recogn|unknown.*code/i, 'Invalid code produces inline feedback');
    closeEnough(await total(page), baseline, 'Invalid discount leaves total unchanged');
    await input.fill('NIGHT10'); await apply.click();
    closeEnough(await total(page), baseline - item.price * .1, 'NIGHT10 deducts exactly ten percent of merchandise');
    closeEnough(await discountAmount(page), item.price * .1, 'Displayed discount explains the reduction');
    const remove = visible(page.locator(S.discountRemove));
    if (await remove.count()) await remove.first().click(); else await (await button(page.locator(S.cart), /remove.*(?:code|discount)|clear.*(?:code|discount)/i)).click();
    closeEnough(await total(page), baseline, 'Removing the code restores the total');
  });
  await check('12-shipping-threshold-persistence-and-totals', async (page, result) => {
    const item = await addFirst(page); await openCart(page);
    const select = await required(page.locator(S.shipping), 'shipping choices');
    const radios = await select.evaluate(element => element.tagName === 'INPUT');
    const options = radios ? await page.locator(S.shipping).evaluateAll(items => items.map(item => ({ value: item.value, label: item.closest('label')?.textContent || item.getAttribute('aria-label') })))
      : await select.locator('option').evaluateAll(items => items.map(item => ({ value: item.value, label: item.textContent })));
    const chooseShipping = async value => { if (radios) await page.locator(`input[name="ship"][value="${value}"]`).check(); else await select.selectOption(value); };
    const selectedShipping = async () => radios ? page.locator('input[name="ship"]:checked').inputValue() : select.inputValue();
    assert.ok(options.length >= 2, 'At least two transparent shipping choices'); result.options = options;
    for (const option of options) {
      await chooseShipping(option.value);
      const fee = await shippingAmount(page); assert.ok(Number.isFinite(fee) && fee >= 0);
      closeEnough(await total(page), item.price + fee, 'Merchandise plus selected fee equals total');
    }
    const selected = await selectedShipping(); await page.reload(); await openCart(page);
    assert.equal(await selectedShipping(), selected, 'Shipping choice survives reload');
    const text = await page.locator(S.cart).innerText();
    const threshold = text.match(/free\s+shipping[\s\S]{0,60}?(?:over|above|from|at|on\s+orders\s+(?:over|of))\s*\$\s*(\d+(?:\.\d+)?)/i)
      || text.match(/(?:orders?\s+)?(?:over|above|from)\s*\$\s*(\d+(?:\.\d+)?)[\s\S]{0,50}?free\s+shipping/i)
      || text.match(/(?:standard|shipping)[^\n]*free\s+(?:over|above|from)\s*\$\s*(\d+(?:\.\d+)?)/i);
    assert.ok(threshold, 'Free-shipping threshold is explicitly disclosed to users');
    const sufficient = Math.ceil(Number(threshold[1]) / (item.price * .9)) + 1;
    assert.ok(sufficient <= 20, 'The disclosed threshold is reachable within supported quantity range');
    // A standard shipping option is the one normally covered by free shipping;
    // do not silently assume express is free unless the UI says so.
    const standard = options.find(option => /standard|regular|economy/i.test(option.label)) || options[0];
    await chooseShipping(standard.value); await stepQuantity(page, sufficient);
    closeEnough(await shippingAmount(page), 0, 'Standard shipping becomes free above the advertised threshold');
    await page.locator(S.discount).fill('NIGHT10'); await (await button(page.locator(S.cart), /apply(?:.*(?:code|discount))?/i)).click();
    closeEnough(await total(page), sufficient * item.price * .9, 'Discounted merchandise and free shipping recompute together');
    await stepQuantity(page, 1);
    closeEnough(await total(page), item.price * .9 + await shippingAmount(page), 'Reducing quantity recomputes discount, fee and total');
  });
  await check('13-order-confirmation-history-repeat', async (page, result) => {
    const history = await openHistory(page); assert.match(await history.innerText(), /no.*orders|history.*empty|no.*history/i);
    await closeVisibleDialog(page);
    const first = await addFirst(page); await openCart(page); await stepQuantity(page, 3);
    await closeCart(page); await productCards(page).nth(1).locator(S.add).click(); await openCart(page);
    await (await button(page.locator(S.cartItems).nth(1), /save.*later/i)).click();
    const orderTotal = await total(page); await confirmDemoOrder(page);
    assert.equal(await page.locator(S.savedItems).count(), 1, 'Checkout retains the unpurchased saved-for-later list');
    await closeVisibleDialog(page); if (await page.locator(S.cart).getAttribute('aria-hidden') !== 'true') await closeCart(page);
    let orders = await openHistory(page); const text = await orders.innerText();
    assert.ok(text.includes(first.name), 'History includes the purchased item');
    assert.ok(text.includes(orderTotal.toFixed(2)), 'History includes the actual order total'); result.orderTotal = orderTotal;
    await page.reload(); orders = await openHistory(page); assert.ok((await orders.innerText()).includes(first.name), 'Order history survives reload');
    await (await button(orders, /repeat|reorder|order again/i)).click(); await closeVisibleDialog(page);
    if (await page.locator(S.cart).getAttribute('aria-hidden') === 'true') await openCart(page);
    assert.equal(await quantity(page).inputValue(), '3', 'Repeat order restores purchased quantities');
  });
  await check('14-print-css-no-native-dialog', async (page, result) => {
    const item = await addFirst(page); await openCart(page); await confirmDemoOrder(page);
    await closeVisibleDialog(page); if (await page.locator(S.cart).getAttribute('aria-hidden') !== 'true') await closeCart(page);
    const orders = await openHistory(page);
    assert.ok(await orders.getByRole('button', { name: /print|receipt/i }).count(), 'A receipt/print action is available');
    // Do not click print. Rendering the actual CSS print medium tests its page
    // layout without native dialogs or replacing window.print with a fake.
    await page.emulateMedia({ media: 'print' });
    const receipt = await required(visible(page.locator(S.receipt)), 'printable receipt in print media');
    assert.ok((await receipt.innerText()).includes(item.name), 'Printed receipt contains actual purchased items');
    const box = await receipt.boundingBox(); assert.ok(box && box.width > 100 && box.height > 50);
    result.printSize = box; await page.screenshot({ path: join(output, 'receipt-print-medium.png'), fullPage: true });
    await page.emulateMedia({ media: 'screen' }); await closeVisibleDialog(page);
    await page.locator(S.cartOpen).click(); assert.equal(await page.locator(S.cart).getAttribute('aria-hidden'), 'false');
  });
  await check('15-json-roundtrip-malformed-state-unchanged', async (page, result) => {
    await addFirst(page); await openCart(page); await stepQuantity(page, 3); await closeCart(page);
    await page.locator(S.search).fill('Midnight'); await selectByLabel(page.locator(S.sort), /price\s+(?:high|desc)/i);
    if (await page.locator(`${S.cart} ${S.export.split(',').map(selector => selector.trim()).join(', ' + S.cart + ' ')}`).count()) await openCart(page);
    const exported = page.waitForEvent('download');
    const exportButton = visible(page.locator(S.export));
    if (await exportButton.count()) await exportButton.first().click(); else await (await button(page, /export.*(?:json|data|state)|^export$/i)).click();
    const download = await exported, exportedFile = join(output, 'exported-demo-state.json'); await download.saveAs(exportedFile);
    const bytes = readFileSync(exportedFile); JSON.parse(bytes.toString('utf8')); result.exportBytes = bytes.length;
    assert.ok(bytes.length > 20, 'Export contains actual JSON state');
    if (await page.locator(S.cart).getAttribute('aria-hidden') !== 'true') await closeCart(page);
    await page.locator(S.reset).click(); await openCart(page); await stepQuantity(page, 1);
    const input = await required(page.locator(S.importFile), 'JSON file import');
    await input.setInputFiles({ name: 'restored-state.json', mimeType: 'application/json', buffer: bytes });
    await waitFor(async () => await page.locator(S.search).inputValue() === 'Midnight', 'Import restores exported preferences');
    if (await page.locator(S.cart).getAttribute('aria-hidden') === 'true') await openCart(page);
    assert.equal(await quantity(page).inputValue(), '3', 'Import restores exported cart quantities');
    const stable = await stored(page);
    for (const bad of ['{bad json', JSON.stringify({ cart: [{ id: 'unknown-product', qty: -999 }], preferences: 'invalid' })]) {
      await input.setInputFiles({ name: 'malformed-state.json', mimeType: 'application/json', buffer: Buffer.from(bad) });
      await waitFor(async () => /invalid|malformed|cannot import|could not import|failed.*import/i.test(await displayed(page)), 'Invalid import gives visible feedback');
      assert.deepEqual(await stored(page), stable, 'Malformed import cannot replace any saved state');
    }
    await page.reload(); await openCart(page); assert.equal(await quantity(page).inputValue(), '3');
  });
  await check('16-reduced-motion-persisted-toggle', async (page, result) => {
    await page.emulateMedia({ reducedMotion: 'reduce' }); await page.reload();
    assert.ok(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches));
    await page.waitForTimeout(500);
    const running = await page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'running').map(animation => ({ iterations: animation.effect?.getTiming().iterations })));
    assert.equal(running.filter(animation => animation.iterations === Infinity).length, 0, 'Reduced-motion preference disables continuous CSS animation');
    // Test explicit preference persistence without imposing an unspecified
    // precedence between an OS reduced-motion setting and an explicit opt-in.
    await page.emulateMedia({ reducedMotion: 'no-preference' }); await page.reload();
    if (await page.locator('#drawer #motionToggle').count()) await openCart(page);
    const toggle = await required(page.locator(S.animation), 'animation toggle');
    const state = async () => toggle.evaluate(element => ({ checked: 'checked' in element ? element.checked : null, pressed: element.getAttribute('aria-pressed'), text: element.textContent }));
    const before = await state(); await toggle.click(); const after = await state(); assert.notDeepEqual(after, before, 'The motion toggle visibly changes state');
    await page.reload(); if (await page.locator('#drawer #motionToggle').count()) await openCart(page);
    assert.deepEqual(await state(), after, 'Animation preference survives reload');
    assert.ok(await page.locator('h1').isVisible()); assert.equal(await productCards(page).count(), 3); result.before = before; result.after = after;
  });
  await check('17-shortcuts-focus-and-typing', async page => {
    const opener = visible(page.locator(S.shortcuts));
    if (await opener.count()) await opener.first().click();
    else if (await visible(page.getByRole('button', { name: /shortcuts|keyboard help/i })).count()) await (await button(page, /shortcuts|keyboard help/i)).click();
    else await page.keyboard.press('?');
    const help = visible(page.getByRole('dialog')); assert.ok(await help.count(), 'Keyboard help is an accessible dialog');
    const helpText = await help.innerText(); assert.match(helpText, /escape|esc/i); assert.match(helpText, /search/i);
    await page.keyboard.press('Escape'); assert.ok(!await help.isVisible());
    const search = page.locator(S.search); await search.click(); await search.pressSequentially('c/?s');
    assert.equal(await search.inputValue(), 'c/?s', 'Shortcut keys remain ordinary text in input fields');
    assert.equal(await page.locator(S.cart).getAttribute('aria-hidden'), 'true', 'Typing does not open the cart');
    assert.equal(await visible(page.getByRole('dialog')).count(), 0, 'Typing does not open help');
    await search.press('Tab');
    const focus = await page.evaluate(() => { const element = document.activeElement, style = getComputedStyle(element); return { tag: element.tagName, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, boxShadow: style.boxShadow, focused: element.matches(':focus-visible') }; });
    assert.ok(focus.focused && ((focus.outlineStyle !== 'none' && parseFloat(focus.outlineWidth) > 0) || focus.boxShadow !== 'none'), 'Keyboard focus has a visible outline or shadow');
  });
  await check('18-compare-tray-keeps-cart-separate', async (page, result) => {
    await addFirst(page); await openCart(page); const cartBefore = await page.locator(S.cartItems).innerText(); await closeCart(page);
    const productNames = await names(page);
    for (const card of await productCards(page).all()) await (await button(card, /compare/i)).click();
    const opener = visible(page.locator(S.compareOpen));
    if (await opener.count()) await opener.first().click(); else await (await button(page, /compare.*(?:3|products)|comparison/i)).click();
    const comparison = await required(visible(page.locator(S.comparison)), 'accessible comparison view');
    assert.ok(['dialog', 'region'].includes(await comparison.getAttribute('role')) || await comparison.evaluate(element => element.tagName === 'DIALOG'), 'Comparison view has an accessible role');
    for (const name of productNames) assert.ok((await comparison.innerText()).includes(name), 'All three selected products appear');
    await (await button(comparison, /remove/i)).click();
    const remaining = await comparison.innerText(); assert.equal(productNames.filter(name => remaining.includes(name)).length, 2, 'Remove removes one compared product');
    await (await button(comparison, /clear/i)).click();
    await closeVisibleDialog(page); await openCart(page);
    assert.equal(await page.locator(S.cartItems).innerText(), cartBefore, 'Compare operations do not alter the purchasing cart'); result.compared = productNames;
  });
  proof.coverage = { features: 17, functionalScenarios: proof.checks.length,
    complete: proof.checks.length === 18 && proof.checks.every(check => check.passed),
    nativePrintDialogOpened: false, finalRegression: 'All independent feature scenarios in isolated real Chrome sessions' };
  proof.artifactUnchanged = digest() === originalHash;
  proof.passed = !partial && proof.failures.length === 0 && proof.artifactUnchanged && proof.coverage.complete;
} finally {
  await browser.close(); writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
}
console.log(JSON.stringify({ scope: proof.scope, passed: proof.passed, failures: proof.failures, proof: join(output, 'proof.json') }));
if (!proof.passed) process.exitCode = 1;
