import { createRequire } from 'node:module';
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
  await page.evaluate(() => demo.card.setConfig({ ...demo.card.config, language: 'en', show_camera: false }));
  const notice = page.locator('#card .header-notice');

  for (const ending of ['home', 'last-room-skip']) {
    await page.evaluate(async ending => {
      demo.setScenario('ready');
      demo.card.resetDraft();
      demo.card.selected = ending === 'home' ? [demo.ids[1], demo.ids[0]] : [demo.ids[0]];
      demo.card.updateDirty();
      demo.card.render();
      window.submittedOrder = [...demo.card.selected];
      await demo.card.start();
      // Normal delayed readback of the job's own room selections and preferences.
      demo.hass.states[demo.ids[0]].state = 'on';
      demo.hass.states[demo.fields['10'].cleaning_strategy].state = 'Boost';
      demo.card.hass = { ...demo.hass };
      await demo.card.control(ending === 'home' ? 'return_to_base' : 'skip_current_room');
      if (ending === 'home') demo.setScenario('ready');
    }, ending);
    assert.equal(await notice.isVisible(), false, ending + ': submitted job readback is not an outside edit');
    assert.deepEqual(await page.evaluate(() => demo.card.selected), await page.evaluate(() => submittedOrder), ending + ': retain room order');
    assert.deepEqual(await page.evaluate(() => demo.card.settingDraft), {});
    assert.equal(await page.locator('#card .room').count(), 5);

    await page.evaluate(() => {
      const field = demo.fields['10'].water_level;
      demo.card.onChange({ target: { dataset: { setting: 'water_level', roomId: '10' }, value: 'High', type: 'select-one', blur() {} } });
      window.editedDraft = structuredClone(demo.card.settingDraft);
      // A fresh edit must not warn about readback that preceded that edit.
      demo.card.hass = { ...demo.hass };
    });
    assert.equal(await notice.isVisible(), false, 'fresh draft begins with current HA values');
    await page.evaluate(() => {
      demo.hass.states[demo.fields['10'].cleaning_strategy].state = 'Quiet';
      demo.card.hass = { ...demo.hass };
    });
    assert.equal(await notice.isVisible(), true, 'a subsequent external edit still warns');
    assert.match(await notice.innerText(), /Settings changed outside/);
    assert.deepEqual(await page.evaluate(() => demo.card.settingDraft), await page.evaluate(() => editedDraft));
  }

  await page.evaluate(() => {
    demo.setScenario('ready'); demo.card.resetDraft();
    demo.card.onChange({ target: { dataset: { setting: 'water_level', roomId: '10' }, value: 'High', type: 'select-one', blur() {} } });
    window.externalSessionDraft = structuredClone(demo.card.settingDraft);
    demo.setScenario('vacuuming');
    demo.hass.states[demo.fields['10'].cleaning_strategy].state = 'Auto';
    demo.card.hass = { ...demo.hass };
    demo.setScenario('ready');
  });
  assert.equal(await notice.isVisible(), true, 'an external session cannot consume an unsubmitted draft');
  assert.deepEqual(await page.evaluate(() => demo.card.settingDraft), await page.evaluate(() => externalSessionDraft));
  assert.deepEqual(errors, []);
  console.log('Draft feedback passed: delayed own-job readback after Home/Skip, retained order, fresh edit baselines and protected external-session drafts.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
