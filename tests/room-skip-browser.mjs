import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { previewServer } from '../scripts/preview.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const server = previewServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.address().port + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.locator('#card .room').first().waitFor();
  await mkdir('artifacts', { recursive: true });
  const labels = { en: 'Skip current room', de: 'Aktuellen Raum überspringen', nl: 'Huidige kamer overslaan', fr: 'Passer la pièce en cours' };
  for (const theme of ['modern', 'classic']) {
    for (const [language, label] of Object.entries(labels)) {
      for (const [viewport, width] of [[340, 300], [940, 300], [940, 900]]) {
        await page.setViewportSize({ width: viewport, height: 1100 });
        await page.evaluate(({ theme, language, width }) => {
          document.querySelector('.preview-stage').style.width = width + 'px';
          demo.card.setConfig({ ...demo.card.config, theme, language, show_camera: false });
          demo.setScenario('paused');
        }, { theme, language, width });
        const skip = page.locator('#card .skip');
        assert.equal(await skip.isEnabled(), true);
        assert.equal(await skip.getAttribute('aria-label'), label);
        assert.equal(await skip.getAttribute('title'), label);
        assert.equal((await skip.textContent()).trim(), '', 'skip has no visible text');
        assert.equal(await skip.locator('ha-icon').getAttribute('icon'), 'mdi:skip-next');
        const geometry = await page.locator('#card').evaluate(card => {
          const root = card.shadowRoot, box = selector => root.querySelector(selector).getBoundingClientRect();
          const left = box('.session-secondary-actions'), right = box('.home'), skip = box('.skip'), toggle = box('.session-toggle');
          return {
            leftWidth: left.width, rightWidth: right.width, skipWidth: skip.width,
            skipLeft: skip.left, groupLeft: left.left, toggleRight: toggle.right, groupRight: left.right,
            skipHeight: skip.height, toggleHeight: toggle.height, homeHeight: right.height,
            overflow: [...root.querySelectorAll('.session-actions button')].some(el => el.scrollWidth > el.clientWidth + 1)
          };
        });
        const context = theme + '/' + language + '/' + viewport + '/' + width;
        assert.ok(Math.abs(geometry.leftWidth - geometry.rightWidth) < 1, context + ': equal halves');
        assert.ok(Math.abs(geometry.skipWidth - 38) < 1, context + ': compact icon button');
        assert.ok(Math.abs(geometry.skipLeft - geometry.groupLeft) < 1, context + ': skip is first');
        assert.ok(geometry.toggleRight <= geometry.groupRight + 1, context + ': left controls fit');
        assert.ok(Math.abs(geometry.skipHeight - geometry.homeHeight) < 1, context + ': equal button heights');
        assert.ok(Math.abs(geometry.toggleHeight - geometry.homeHeight) < 1, context + ': pause height');
        assert.equal(geometry.overflow, false, context + ': readable controls');
        if (language === 'de' && viewport !== 340) {
          await page.locator('#card .session-footer').screenshot({ path: 'artifacts/room-skip-' + theme + '-' + width + '.png' });
        }
      }
    }
  }
  await page.evaluate(() => {
    demo.card.setConfig({ ...demo.card.config, theme: 'modern', language: 'en' });
    demo.setScenario('vacuuming');
    demo.calls.length = 0;
    demo.originalSkipService = demo.hass.callService;
    demo.hass.callService = (domain, service, data) => {
      demo.calls.push({ domain, service, data });
      return new Promise(resolve => { demo.releaseSkip = resolve; });
    };
    demo.card.hass = { ...demo.hass };
  });
  await page.locator('#card .skip').click();
  await page.evaluate(() => { void demo.card.control('skip_current_room'); });
  assert.deepEqual(await page.evaluate(() => demo.calls), [{
    domain: 'dyson_spot_scrub', service: 'skip_current_room', data: { entity_id: 'vacuum.kuche_dyson_spot_scrub' }
  }]);
  for (const selector of ['.skip', '.session-toggle', '.home']) assert.equal(await page.locator('#card ' + selector).isDisabled(), true);
  assert.equal(await page.evaluate(() => demo.hass.states[demo.entity].state), 'cleaning');
  await page.evaluate(() => { demo.releaseSkip(); });
  await page.waitForFunction(() => !demo.card.shadowRoot.querySelector('.skip').disabled);
  assert.equal(await page.evaluate(() => demo.calls.length), 1);
  assert.equal(await page.evaluate(() => demo.hass.states[demo.entity].state), 'cleaning', 'service completion is not robot readback');
  await page.evaluate(() => {
    demo.calls.length = 0;
    demo.hass.callService = async (domain, service, data) => {
      demo.calls.push({ domain, service, data });
      throw new Error('The selected Dyson vacuum is not cleaning rooms');
    };
    demo.card.hass = { ...demo.hass };
  });
  await page.locator('#card .skip').click();
  assert.match(await page.locator('#card .header-notice-copy').innerText(), /not cleaning rooms/);
  assert.equal(await page.evaluate(() => demo.calls.length), 1);
  assert.equal(await page.evaluate(() => demo.hass.states[demo.entity].state), 'cleaning');
  await page.evaluate(() => { demo.hass.callService = demo.originalSkipService; });
  for (const scenario of ['returning', 'fault', 'offline', 'emptying', 'washing', 'drying']) {
    await page.evaluate(scenario => demo.setScenario(scenario), scenario);
    const skip = page.locator('#card .skip');
    if (await skip.count()) assert.equal(await skip.isDisabled(), true, scenario);
  }
  await page.evaluate(() => {
    demo.setScenario('vacuuming');
    delete demo.hass.services.dyson_spot_scrub.skip_current_room;
    demo.card.hass = { ...demo.hass };
  });
  assert.equal(await page.locator('#card .skip').count(), 0);
  assert.equal(await page.locator('#card .session-secondary-actions').count(), 0);
  const originalLayout = await page.locator('#card .session-actions').evaluate(row => [...row.children].map(el => el.getBoundingClientRect().width));
  assert.equal(originalLayout.length, 2);
  assert.ok(Math.abs(originalLayout[0] - originalLayout[1]) < 1);
  await page.evaluate(() => {
    demo.hass.services.dyson_spot_scrub.skip_current_room = {};
    demo.card.setConfig({ ...demo.card.config, integration: 'hass_dyson' });
  });
  assert.equal(await page.locator('#card .skip').count(), 0, 'foreign adapter cannot inherit the Spot+Scrub action');
  assert.deepEqual(errors, []);
  console.log('Room skip browser checks passed: icon-only translations, 50/50 layout in both themes at 300–900px, command lock, backend errors and unsupported backends.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
