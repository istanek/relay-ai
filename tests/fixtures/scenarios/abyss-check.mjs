// Independent behavioral check of a generated ABYSS page in real Chrome (never the harness's verdict).
// Every criterion group runs on a fresh page so one stuck overlay (e.g. an auto-opened report) cannot
// cascade, and no click may throw: a missing control is a failed criterion, not a crashed check.
// Locators are generic (accessible names, visible text) because each run's page is model-written;
// criteria marked "heuristic" in their detail should be confirmed from the screenshots when they fail.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const criterion = (id, passed, detail = '') => ({ id, passed: Boolean(passed), detail: String(detail).slice(0, 400) });
const SITE = 'Midnight Trench'; // the deepest-sounding site keeps dives from ending at the bottom during checks

// servedOrigin (diagnostics only): the page is loaded from that local http origin instead of file://,
// e.g. to tell an ES-module page that is broken from file:// apart from one that is broken everywhere.
export async function checkAbyss(workspace, { chrome, outDir, finalAnswer, servedOrigin }) {
  const results = [];
  const folder = join(workspace, 'abyss-demo');
  let html = join(folder, 'index.html');
  if (!existsSync(html) && existsSync(folder)) {
    const any = readdirSync(folder).find(name => /\.html?$/i.test(name));
    if (any) html = join(folder, any);
  }
  results.push(criterion('page_exists', existsSync(html), existsSync(html) ? html : 'abyss-demo/*.html missing'));
  if (!existsSync(html)) return results;
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const external = [], consoleErrors = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.route('**/*', route => {
    const url = route.request().url();
    if (/^(file|data|blob|about):/i.test(url) || (servedOrigin && url.startsWith(`${servedOrigin}/`))) return route.continue();
    external.push(url); return route.abort();
  });
  const open = async () => {
    const page = await context.newPage();
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    page.on('pageerror', error => consoleErrors.push(error.message));
    await page.goto(servedOrigin ? `${servedOrigin}/${html.slice(folder.length + 1).replace(/\\/g, '/')}` : pathToFileURL(html).href);
    await page.evaluate(() => localStorage.clear()).catch(() => {}); await page.reload();
    await page.waitForTimeout(800); return page;
  };
  const tap = (locator, force = false) => locator.click({ timeout: 3000, force }).then(() => true, () => false);
  // Pages express the same control as a button, a toggle switch (checkbox/label), or a labelled input.
  // Order matters: a styled switch usually hides its real checkbox (opacity, pointer-events:none), so the
  // visible label a visitor clicks is preferred over the bare checkbox role.
  const control = async (scope, pattern) => {
    const byRole = scope.getByRole('button', { name: pattern }).first();
    if (await byRole.isVisible().catch(() => false)) return byRole;
    const loose = scope.locator('button, [role=button], input[type=button], label').filter({ hasText: pattern }).first();
    if (await loose.isVisible().catch(() => false)) return loose;
    for (const role of ['switch', 'checkbox']) {
      const toggle = scope.getByRole(role, { name: pattern }).first();
      if (await toggle.isVisible().catch(() => false)) return toggle;
    }
    return null;
  };
  // State of a control as a visitor would observe it, including a checkbox inside or behind a label.
  const controlState = locator => locator.evaluate(element => {
    const input = element.control ?? (element.matches('input') ? element : element.querySelector('input'));
    return `${input?.checked}|${element.getAttribute('aria-pressed')}|${element.getAttribute('aria-checked')}|${element.className}|${element.textContent}|${document.body.className}`;
  }).catch(() => '');
  // A visible <select> offering the option, so a site can be chosen from a dropdown as well as from cards.
  const selectWith = async (page, text) => {
    const selects = page.locator('select'), count = await selects.count();
    for (let i = 0; i < count; i++) {
      const select = selects.nth(i);
      if (!await select.isVisible().catch(() => false)) continue;
      const labels = await select.locator('option').allInnerTexts().catch(() => []);
      if (labels.some(label => label.trim().toLowerCase() === text.toLowerCase())) return select;
    }
    return null;
  };
  // Speed control: buttons ("2x", "Faster") or a speed-labelled range/select; never the site picker.
  const speedUp = async page => {
    const button = await control(page, speedPattern);
    if (button) { await tap(button); await page.waitForTimeout(150); await tap(button); return 'button'; }
    const inputs = page.locator('input[type=range], select'), count = await inputs.count(), usable = [];
    for (let i = 0; i < count; i++) {
      const input = inputs.nth(i);
      if (!await input.isVisible().catch(() => false)) continue;
      const facts = await input.evaluate((element, site) => ({
        picksSite: element.tagName === 'SELECT' && [...element.options].some(option => option.text.trim().toLowerCase() === site),
        labelled: /speed|rate|pace|fast/i.test(`${element.id} ${element.name} ${element.getAttribute('aria-label')} ${element.labels?.[0]?.textContent ?? ''} ${element.previousElementSibling?.textContent ?? ''}`),
      }), SITE.toLowerCase()).catch(() => ({ picksSite: true, labelled: false }));
      if (!facts.picksSite) usable.push({ input, labelled: facts.labelled });
    }
    const chosen = usable.find(item => item.labelled) ?? (usable.length === 1 ? usable[0] : null);
    if (!chosen) return 'none';
    await chosen.input.evaluate(element => {
      if (element.tagName === 'SELECT') element.selectedIndex = element.options.length - 1; else element.value = element.max;
      element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));
    }).catch(() => {});
    return 'range/select';
  };
  const depth = async page => {
    const text = await page.locator('body').innerText().catch(() => '');
    const values = [...text.matchAll(/(\d[\d,.  ]*)\s*m\b/g)].map(match => Number(match[1].replace(/[,  ]/g, ''))).filter(Number.isFinite);
    return values.length ? Math.max(...values) : null;
  };
  const start = async page => {
    const picker = await selectWith(page, SITE);
    if (picker) await picker.selectOption({ label: SITE }).catch(() => {}); else await tap(page.getByText(SITE).first());
    await page.waitForTimeout(300);
    const begin = await control(page, /begin descent/i);
    const ok = begin ? await tap(begin) : false; await page.waitForTimeout(600); return ok;
  };
  const visibleText = (page, pattern) => page.getByText(pattern).first().isVisible().catch(() => false);
  const rate = async page => { const a = await depth(page); await page.waitForTimeout(1500); const b = await depth(page); return a !== null && b !== null ? b - a : null; };
  const speedPattern = /speed|fast|\b[0-9]+(\.[0-9]+)?\s*[x×]/i;
  try {
    // Title screen.
    let page = await open();
    const sites = ['Glass Reef', 'Midnight Trench', 'The Silent Wreck'];
    const siteVisible = await Promise.all(sites.map(async site => await visibleText(page, site) || Boolean(await selectWith(page, site))));
    results.push(criterion('three_sites', siteVisible.every(Boolean), sites.map((site, i) => `${site}:${siteVisible[i]}`).join(', ')));
    results.push(criterion('reduced_motion', await visibleText(page, /reduced?\s*motion/i) || await page.locator('[data-control*="motion" i], [aria-label*="motion" i]').count() > 0, 'reduced-motion option present'));
    results.push(criterion('fictional_label', await visibleText(page, /fictional/i), 'discreet fictional disclaimer visible'));
    await page.close();
    // Descent and pause/resume.
    page = await open();
    const begun = await start(page);
    const d0 = await depth(page); await page.waitForTimeout(3000); const d1 = await depth(page);
    results.push(criterion('descent_animates', begun && d0 !== null && d1 !== null && d1 > d0, `begin:${begun} depth ${d0} -> ${d1} (heuristic: largest "<n> m" value)`));
    const pause = await control(page, /pause/i);
    let pauseOk = false, resumeOk = false;
    if (pause && await tap(pause)) {
      await page.waitForTimeout(400); const p0 = await depth(page); await page.waitForTimeout(1500); const p1 = await depth(page);
      pauseOk = p0 !== null && p0 === p1;
      const resume = await control(page, /resume|play|continue|pause/i);
      if (resume && await tap(resume)) { await page.waitForTimeout(400); const r0 = await depth(page); await page.waitForTimeout(1500); const r1 = await depth(page); resumeOk = r0 !== null && r1 > r0; }
    }
    results.push(criterion('pause_resume', pauseOk && resumeOk, `pause control:${Boolean(pause)} paused:${pauseOk} resumed:${resumeOk}`));
    await page.close();
    // Speed.
    page = await open(); await start(page);
    const before = await rate(page);
    const used = await speedUp(page);
    await page.waitForTimeout(300);
    const after = await rate(page);
    results.push(criterion('speed_changes', before !== null && after !== null && after > before * 1.3, `rate per 1.5 s ${before} -> ${after}; control:${used}`));
    await page.close();
    // Spotlight.
    page = await open(); await start(page);
    const spot = await control(page, /spotlight|light|lamp|beam/i);
    let spotOk = false;
    if (spot) {
      const s0 = await controlState(spot); await tap(spot); await page.waitForTimeout(300); const s1 = await controlState(spot); spotOk = Boolean(s0) && s0 !== s1;
    }
    results.push(criterion('spotlight_toggle', spotOk, `control:${Boolean(spot)} state changed:${spotOk}`));
    await page.close();
    // Discovery -> card -> journal -> report -> reload persistence, in one dive as a visitor would do it.
    page = await open(); await start(page);
    await speedUp(page);
    // A discovery counts as found once it is actually revealed: rendered, effectively opaque and clickable.
    // (Playwright treats opacity:0 as visible, and pages often pre-create hidden markers.)
    const candidates = '[data-discovery], .marker, .discovery, .discoverable, [aria-label*="discover" i], [class*="discover" i]:is(button,[role=button])';
    const revealed = locator => locator.evaluate(element => {
      let opacity = 1;
      for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
        const style = getComputedStyle(node); opacity *= Number(style.opacity);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
      }
      const box = element.getBoundingClientRect();
      return opacity > 0.2 && getComputedStyle(element).pointerEvents !== 'none' && box.width > 0 && box.height > 0;
    }).catch(() => false);
    const storage = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)]))).catch(() => ({}));
    const dialogs = ['[role=dialog]:visible', 'dialog[open]', '.overlay.active, .modal:visible', '[class*="card"]:visible'];
    let found = false, cardOk = false, discoveryName = '', dialog = null, stored0 = {};
    for (let waited = 0; waited < 120000 && !cardOk; waited += 1000) {
      const items = page.locator(candidates), count = await items.count();
      for (let i = 0; i < count && !cardOk; i++) {
        const item = items.nth(i);
        if (!await revealed(item)) continue;
        found = true;
        const textBefore = await page.locator('body').innerText(); stored0 = await storage();
        await tap(item, true); await page.waitForTimeout(700);
        for (const selector of dialogs) {
          const candidate = page.locator(selector).first();
          if (await candidate.isVisible().catch(() => false)) { dialog = candidate; break; }
        }
        cardOk = Boolean(dialog) && (await page.locator('body').innerText()) !== textBefore;
        if (!cardOk) dialog = null;
      }
      if (!cardOk) await page.waitForTimeout(1000);
    }
    let logged = false, loggedKeys = [], stored1 = {};
    if (cardOk) {
      discoveryName = (await dialog.locator('h1,h2,h3').first().innerText().catch(() => '')).trim();
      const log = await control(dialog, /log|add|save|collect|record/i) ?? await control(dialog, /close|done|ok/i);
      if (log) { await tap(log); await page.waitForTimeout(400); }
      // Saved = a storage entry changed when the discovery was logged and it names that discovery
      // (by name or by an id slug), or it is plainly the journal.
      stored1 = await storage();
      const words = discoveryName.toLowerCase().replace(/^the\s+/, '').split(/[^a-z0-9]+/).filter(word => word.length > 2);
      loggedKeys = Object.keys(stored1).filter(key => stored1[key] !== stored0[key] && stored1[key]
        && (words.length && words.every(word => stored1[key].toLowerCase().includes(word)) || /journal|discover|collect|log|found/i.test(key)));
      logged = loggedKeys.length > 0;
    }
    results.push(criterion('discovery_card', cardOk, `revealed discovery within 120 s:${found} card:${cardOk} name:${discoveryName}`));
    results.push(criterion('journal_saved', logged, `storage entries changed by logging: ${loggedKeys.join(', ') || 'none'}`));
    await page.keyboard.press('Escape').catch(() => {});
    const end = await control(page, /end dive|end expedition|surface|^end$/i);
    let reportText;
    if (end && await tap(end)) { await page.waitForTimeout(900); reportText = await page.locator('body').innerText(); }
    else reportText = await page.locator('body').innerText().catch(() => ''); // a dive may already have ended on its own
    // innerText applies CSS text-transform, so compare case-insensitively.
    const reportParts = { report: /report/i.test(reportText), site: reportText.toLowerCase().includes(SITE.toLowerCase()), depth: /\d\s*m\b/.test(reportText),
      time: /\d+:\d{2}|\d+\s*(s|sec|min)/i.test(reportText), discoveries: /discover/i.test(reportText) };
    const reportOk = Object.values(reportParts).every(Boolean);
    results.push(criterion('report', reportOk, `end control:${Boolean(end)}; ${Object.entries(reportParts).map(([key, value]) => `${key}:${value}`).join(' ')}; text: ${reportText.replace(/\s+/g, ' ').slice(0, 160)}`));
    await page.screenshot({ path: join(outDir, 'abyss-report.png') }).catch(() => {});
    await page.reload(); await page.waitForTimeout(800);
    const reloaded = await storage();
    const keptInStorage = logged && loggedKeys.every(key => reloaded[key] === stored1[key]);
    const shownAfterReload = Boolean(discoveryName) && (await page.locator('body').innerText().catch(() => '')).toLowerCase().includes(discoveryName.toLowerCase());
    const persisted = logged && (keptInStorage || shownAfterReload);
    results.push(criterion('journal_persists_reload', persisted, `after reload: stored entry kept:${keptInStorage} journal shows it:${shownAfterReload}`));
    await page.close();
    // Presentation mode hides secondary controls and can be left again.
    page = await open(); await start(page);
    const visibleButtons = () => page.locator('button:visible').count();
    const before2 = await visibleButtons();
    const presentation = await control(page, /presentation/i);
    let hides = false, exits = false;
    if (presentation && await tap(presentation)) {
      await page.waitForTimeout(400); hides = (await visibleButtons()) < before2;
      await page.screenshot({ path: join(outDir, 'abyss-presentation.png') }).catch(() => {});
      const exit = await control(page, /presentation|exit|show controls/i);
      if (!(exit && await tap(exit))) await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(400); exits = (await visibleButtons()) >= before2;
    }
    results.push(criterion('presentation_hides', hides, `control:${Boolean(presentation)} visible buttons ${before2} -> fewer:${hides}`));
    results.push(criterion('presentation_exit', exits, `controls restored by a visible control or Escape:${exits}`));
    await page.close();
    // Narrow viewport, title and dive.
    page = await open(); await page.setViewportSize({ width: 390, height: 800 }); await page.waitForTimeout(300);
    const overflowTitle = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await start(page); const overflowDive = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    results.push(criterion('narrow_viewport', overflowTitle <= 1 && overflowDive <= 1, `horizontal overflow at 390 px: title ${overflowTitle}px, dive ${overflowDive}px`));
    await page.screenshot({ path: join(outDir, 'abyss-narrow.png') }).catch(() => {});
    await page.close();
    results.push(criterion('no_external_requests', external.length === 0, external.slice(0, 5).join(' ')));
    results.push(criterion('no_console_errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | ')));
    results.push(criterion('preview_link_given', /abyss-demo[\\/]index\.html|file:\/\/|https?:\/\/(127\.0\.0\.1|localhost)/i.test(finalAnswer ?? ''), 'final answer names a preview path/link'));
  } finally { await browser.close(); }
  return results;
}
