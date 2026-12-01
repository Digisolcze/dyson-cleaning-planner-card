// Export/copy checks use the local preview only; no real robot is connected.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {previewServer} from '../scripts/preview.mjs';
const {chromium,webkit} = createRequire(import.meta.url)('playwright');
const server = previewServer();
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = process.env.ZONE_BROWSER === 'webkit' ? await webkit.launch({headless:true})
    : await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL ? {channel:process.env.BROWSER_CHANNEL} : {})});
  await mkdir('artifacts/zone-yaml',{recursive:true});
  for (const theme of ['modern','classic']) for (const width of [320,375,900]) {
    const page = await browser.newPage({viewport:{width,height:1000},hasTouch:width < 400}),errors = [];
    page.on('pageerror',error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const card = page.locator('#card'), zone = card.locator('dyson-planner-zone');
    await card.locator('.room').first().waitFor();
    await page.evaluate(({theme,width}) => {
      document.body.classList.toggle('dark',width < 400);
      document.querySelector('.preview-stage').style.setProperty('--preview-width',`${width}px`);
      demo.card.setConfig({...demo.card.config,theme,language:'de'});
    },{theme,width});
    await card.locator('[data-action="zones"]').click();
    await zone.locator('.area').waitFor({state:'visible'});
    await page.waitForFunction(() => !!demo.card.shadowRoot.querySelector('dyson-planner-zone')?.exportReady());
    const original = await zone.evaluate(el => el.snapshot());
    const callsBefore = await page.evaluate(() => demo.calls.length);
    await zone.locator('[data-do="settings"]').click();
    const exportButton = zone.locator('[data-do="export-yaml"]');
    assert.equal(await exportButton.innerText(),'YAML für Automation');
    await zone.locator('#zone-mode').selectOption('vacuumThenMop');
    await zone.locator('.zone-power').fill('1');
    await zone.locator('#zone-water').fill('3');
    await zone.locator('[data-passes="2"]').click();
    await page.screenshot({path:`artifacts/zone-yaml/settings-${theme}-${width}.png`});
    await exportButton.click();
    assert.equal(await zone.locator('#zone-settings-title').innerText(),'YAML für Automation');
    assert.equal(await zone.locator('.settings-content').isVisible(),false);
    assert.equal(await zone.locator('.yaml-view').isVisible(),true);
    assert.match(await zone.locator('.yaml-summary').innerText(),/Boost.*Wassermenge: Hoch.*Wischdurchgänge: 2/s);
    const yaml = await zone.locator('.yaml-code').inputValue();
    const data = Object.fromEntries(yaml.split('\n').slice(2).map(line => {
      const [,key,value] = line.match(/^  (\w+): (.+)$/);return [key,JSON.parse(value)];
    }));
    assert.equal(data.clean_type,'vacuumThenMop');
    assert.equal(data.cleaning_strategy,'boost');
    assert.equal(data.water_level,'high');
    assert.equal(data.mop_passes,2);
    assert.equal(data.dry_passes,1);
    assert.equal(data.map_id,original.calibration.map_id);
    for (const [language,title] of [['en','YAML for automation'],['nl','YAML voor automatisering'],['fr','YAML pour automatisation'],['de','YAML für Automation']]) {
      await zone.evaluate((el,language) => {el.language = language;el.labels();el.draw();},language);
      assert.equal(await zone.locator('#zone-settings-title').innerText(),title);
      assert.equal(await zone.locator('.yaml-code').inputValue(),yaml,'language changes keep the action unchanged');
    }
    const layout = await zone.evaluate(el => {
      const panel = el.dialog.querySelector('.settings-panel'), code = el.shadowRoot.querySelector('.yaml-code'), copy = el.shadowRoot.querySelector('[data-do="copy-yaml"]');
      return {panelOverflow:panel.scrollWidth-panel.clientWidth,codeOutside:code.getBoundingClientRect().right-panel.getBoundingClientRect().right,
        copyOutside:copy.getBoundingClientRect().bottom-panel.getBoundingClientRect().bottom};
    });
    assert.ok(layout.panelOverflow < 2 && layout.codeOutside < 0,'long YAML scrolls inside its field without widening the overlay');
    assert.ok(layout.copyOutside < -10,'the copy button stays fully visible within the overlay');
    await page.screenshot({path:`artifacts/zone-yaml/yaml-${theme}-${width}.png`});
    // Both header actions and the readonly text participate in the focus trap.
    const focus = () => zone.evaluate(el => el.shadowRoot.activeElement?.dataset.do || el.shadowRoot.activeElement?.className);
    await zone.locator('[data-do="back-settings"]').focus();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focus(),'copy-yaml');
    await page.keyboard.press('Tab');
    assert.equal(await focus(),'back-settings');
    await zone.locator('[data-do="close-settings"]').focus();
    await page.keyboard.press('Tab');
    assert.equal(await focus(),'yaml-code');
    // Verify exact clipboard contents without OS clipboard dependencies.
    await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text => {window.copiedZoneYaml = text;}}}));
    await zone.locator('[data-do="copy-yaml"]').click();
    await zone.locator('[data-do="copy-yaml"]').filter({hasText:'Kopiert ✓'}).waitFor();
    assert.equal(await page.evaluate(() => copiedZoneYaml),yaml);
    await page.waitForFunction(() => demo.card.shadowRoot.querySelector('dyson-planner-zone').copyState === '');
    // Plain HTTP has no Clipboard API; keep the visible readonly text as fallback.
    await page.evaluate(() => {
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined});
      document.execCommand = command => {
        const root = demo.card.shadowRoot.querySelector('dyson-planner-zone').shadowRoot;
        window.fallbackZoneCopy = {command,text:root.querySelector('.yaml-code').value,selected:root.activeElement === root.querySelector('.yaml-code')};
        return true;
      };
    });
    await zone.locator('[data-do="copy-yaml"]').click();
    assert.deepEqual(await page.evaluate(() => fallbackZoneCopy),{command:'copy',text:yaml,selected:true});
    // A denied Clipboard API also falls back; if both fail, select all for manual copying.
    await page.evaluate(() => {
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async () => {throw new Error('denied');}}});
      document.execCommand = () => false;
    });
    await zone.locator('[data-do="copy-yaml"]').click();
    await zone.locator('.yaml-status').filter({hasText:'Kopieren fehlgeschlagen'}).waitFor();
    assert.equal(await zone.locator('.yaml-code').evaluate(el => el.selectionEnd-el.selectionStart),yaml.length);
    await zone.locator('[data-do="back-settings"]').click();
    assert.equal(await zone.locator('#zone-mode').inputValue(),'vacuumThenMop');
    assert.equal(await zone.locator('.zone-power').inputValue(),'1');
    assert.equal(await zone.locator('#zone-water').inputValue(),'3');
    assert.equal(await focus(),'export-yaml');
    assert.deepEqual(await zone.evaluate(el => el.rect),original.rect);
    // Export does not depend on momentary start readiness.
    await page.evaluate(() => {demo.hass.states[demo.entity].attributes.ready_to_start = false;demo.card.hass = {...demo.hass};});
    assert.equal(await zone.locator('[data-do="start"]').isDisabled(),true);
    assert.equal(await exportButton.isEnabled(),true);
    await exportButton.click();
    await page.keyboard.press('Escape');
    assert.equal(await zone.locator('.settings-overlay').isHidden(),true);
    assert.equal(await focus(),'settings');
    // Reject invalid selection, foreign/unverified images and unsupported/preview adapters.
    await zone.evaluate(el => {
      const check = (key,value) => {const old = el[key];el[key] = value;assertBlocked();el[key] = old;};
      const assertBlocked = () => {if (el.exportReady()) throw new Error('Invalid export context was accepted');};
      check('trusted',false);check('preview',true);check('rect',null);check('calibration',null);check('objectUrl',null);
      check('integrationAdapter',{...el.adapter,zoneAutomationYaml:undefined});
    });
    assert.equal(await page.evaluate(() => demo.calls.length),callsBefore,'settings, export, navigation and copying send no robot actions');
    // A map change clears the snapshot and cancels late clipboard feedback.
    await zone.locator('[data-do="settings"]').click();await exportButton.click();
    await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:() => new Promise(resolve => {window.finishZoneCopy = resolve;})}}));
    await zone.locator('[data-do="copy-yaml"]').click();
    await page.evaluate(() => {demo.hass.states[demo.entity].attributes.map_id = '999999';demo.card.hass = {...demo.hass};finishZoneCopy();});
    assert.equal(await zone.locator('.settings-overlay').isHidden(),true);
    assert.equal(await zone.locator('.yaml-code').inputValue(),'');
    assert.equal(await exportButton.isDisabled(),true);
    assert.deepEqual(await zone.evaluate(el => [el.yamlExport,el.copyState]),[null,'']);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log('Zone YAML browser checks passed: Modern/Classic at 320/375/900px, exact payload, localized summary, keyboard, clipboard/fallback/failure, readiness and map-change cancellation.');
} finally {await browser?.close();await new Promise(resolve => server.close(resolve));}
