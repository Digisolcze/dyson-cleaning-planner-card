import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { previewServer } from '../scripts/preview.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const server = previewServer();
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL ? {channel:process.env.BROWSER_CHANNEL} : {})});
  const page = await browser.newPage({viewport:{width:900,height:1200}}), errors = [];
  page.on('pageerror',error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const card = page.locator('#card'); await card.locator('.room').first().waitFor();
  await page.evaluate(async () => {
    const [spot,hd,ha] = await Promise.all([
      import('/tests/spot-schedules-fixture.mjs'),import('/tests/hass-dyson-fixture.mjs'),import('/tests/ha-rooms-fixture.mjs'),
    ]);
    window.pathFactories = {spot:spot.spotSchedulesFixture,hd:hd.hassDysonFixture,ha:ha.haRoomsFixture};
    window.pathPalette = {VACUUMING:'#825fc8',MOPPING:'#4880d6',VACUUMING_AND_MOPPING:'#2ea885'};
    window.pathEditor = document.createElement('dyson-cleaning-planner-card-editor');
    const host = document.getElementById('editor'); host.hidden = false; host.append(pathEditor);
    pathEditor.addEventListener('config-changed',event => demo.card.setConfig(event.detail.config));
    window.loadPathFixture = async type => {
      window.pathFixture = pathFactories[type]();
      const config = {...pathFixture.config,theme:'modern',language:'en',show_camera:false};
      demo.card.setConfig(config); demo.card.hass = {...pathFixture.hass}; await demo.card.loadRegistry();
      pathEditor.setConfig(demo.card.config); pathEditor.hass = pathFixture.hass; await pathEditor.loadRegistry();
    };
    window.publishPathState = () => {demo.card.hass = {...pathFixture.hass}; pathEditor.hass = {...pathFixture.hass};};
    await loadPathFixture('spot');
  });
  const editor = page.locator('dyson-cleaning-planner-card-editor');
  const mode = editor.locator('[data-key="room_color_mode"]');
  const option = mode.locator('option[value="cleaning_mode"]');
  const optionDisabled = () => option.evaluate(el => el.disabled);
  const plannerColours = () => card.locator('.rooms:not(.schedule-room-list) > .room').evaluateAll(rows => rows.map(row => row.style.getPropertyValue('--room-color')));
  const setPalette = value => page.evaluate(value => {
    const attrs = pathFixture.hass.states[pathFixture.camera].attributes;
    if (value === null) delete attrs.cleaning_path_colors;
    else attrs.cleaning_path_colors = value;
    publishPathState();
  },value);
  const palette = await page.evaluate(() => pathPalette);
  assert.equal(await option.count(),0,'older Spot+Scrub cameras do not offer the mode');
  await setPalette({VACUUMING:'red',MOPPING:'#fff'});
  assert.equal(await option.count(),0,'invalid palettes do not offer the mode');
  await setPalette(palette);
  assert.equal(await option.count(),1);
  assert.equal(await optionDisabled(),false);

  // Keep an existing custom preference through every mode switch.
  await mode.selectOption('custom');
  await editor.locator('[data-room-color]').first().evaluate(input => {
    input.value = '#dd4477'; input.dispatchEvent(new Event('change',{bubbles:true}));
  });
  const custom = await page.evaluate(() => structuredClone(pathEditor.config.room_colors));
  await mode.selectOption('default');
  const standard = await plannerColours();

  await mkdir('artifacts/room-colors',{recursive:true});
  for (const theme of ['modern','classic']) for (const dark of [false,true]) for (const width of [320,900]) {
    await page.setViewportSize({width,height:1200});
    await page.evaluate(({theme,dark}) => {
      document.body.classList.toggle('dark',dark);
      demo.card.setConfig({...pathEditor.config,theme,room_color_mode:'default'}); pathEditor.setConfig(demo.card.config);
    },{theme,dark});
    await mode.selectOption('cleaning_mode');
    assert.equal((await plannerColours())[0],palette.VACUUMING,'colour is available while docked with the camera image hidden');
    await card.locator('[data-expand]').first().click();
    const setting = card.locator('select[data-setting="cleaning_mode"]').first();
    for (const [value,color] of [['Mop',palette.MOPPING],['Vacuum and Mop',palette.VACUUMING_AND_MOPPING],['Vacuum then Mop',standard[0]]]) {
      await setting.selectOption(value);
      assert.equal((await plannerColours())[0],color,'the room follows its local mode draft');
    }
    await setting.selectOption('Mop');
    await card.locator('.room .pick input').first().check();
    if (theme === 'modern') {
      const circle = await card.locator('.room.selected .selection-circle').first().evaluate(el => {
        const css = getComputedStyle(el); return {border:css.borderColor,fg:css.color,bg:css.backgroundColor};
      });
      assert.equal(circle.border,'rgb(72, 128, 214)'); assert.notEqual(circle.fg,circle.bg);
    }
    if (theme === 'modern' && width === 320 && dark) await card.screenshot({path:'artifacts/room-colors/cleaning-mode-planner-dark-mobile.png'});

    await card.locator('#planning-tab-schedules').click();
    const chips = card.locator('[data-schedule-id="101"] .schedule-room-chip');
    assert.deepEqual(await chips.evaluateAll(rows => rows.map(row => row.style.getPropertyValue('--room-color'))),
      [palette.VACUUMING_AND_MOPPING,palette.VACUUMING],'saved schedule modes never inherit the planner draft');
    await card.locator('[data-schedule-menu="101"]').click(); await card.locator('[data-schedule-edit="101"]').click();
    const savedRoom = card.locator('[data-schedule-plan-room="10"]');
    assert.equal(await savedRoom.evaluate(el => el.style.getPropertyValue('--room-color')),palette.VACUUMING_AND_MOPPING);
    await savedRoom.locator('[data-schedule-room-action="expand"]').click();
    await card.locator('select[data-schedule-room-setting="cleaning_mode"]').first().selectOption('Mop');
    assert.equal(await savedRoom.evaluate(el => el.style.getPropertyValue('--room-color')),palette.MOPPING);
    await page.keyboard.press('Escape');
    assert.equal(await chips.first().evaluate(el => el.style.getPropertyValue('--room-color')),palette.VACUUMING_AND_MOPPING,'discarding a schedule draft leaves its saved colours intact');
    if (theme === 'modern' && width === 900 && dark) await card.screenshot({path:'artifacts/room-colors/cleaning-mode-schedules-dark-desktop.png'});
  }

  // Missing schedule settings use the standard palette, not the live room preferences.
  await page.evaluate(() => {
    for (const schedule of pathFixture.hass.states[pathFixture.sensor].attributes.schedules) delete schedule.room_settings;
    publishPathState();
  });
  assert.deepEqual(await card.locator('[data-schedule-id="101"] .schedule-room-chip').evaluateAll(rows => rows.map(row => row.style.getPropertyValue('--room-color'))),standard.slice(0,2));

  // Camera attribute changes immediately update palette-driven colours; no PNG reload is needed.
  await card.locator('#planning-tab-rooms').click();
  await setPalette({VACUUMING:'#c01090'});
  assert.equal((await plannerColours())[1],'#c01090');
  assert.equal((await plannerColours())[0],standard[0],'missing Mop colour falls back only for the affected room');
  await setPalette(null);
  assert.equal(await mode.inputValue(),'cleaning_mode');
  assert.equal(await optionDisabled(),true);
  assert.equal(await editor.locator('.room-colour-fallback').isVisible(),true);
  assert.deepEqual(await plannerColours(),standard);
  assert.equal(await page.evaluate(() => demo.card.config.room_color_mode),'cleaning_mode');
  await setPalette(palette);
  assert.equal(await optionDisabled(),false);
  assert.equal(await editor.locator('.room-colour-fallback').count(),0);
  assert.equal((await plannerColours())[0],palette.MOPPING);
  await page.evaluate(() => {pathFixture.hass.connected=false; publishPathState();});
  assert.equal(await optionDisabled(),true);
  await page.evaluate(() => {pathFixture.hass.connected=true; publishPathState();});
  assert.equal(await optionDisabled(),false);
  await mode.selectOption('custom');
  assert.equal((await plannerColours())[0],'#dd4477');
  assert.deepEqual(await page.evaluate(() => pathEditor.config.room_colors),custom);
  await setPalette(null);
  assert.equal(await option.count(),0,'unsupported mode disappears again when it is not saved');
  assert.deepEqual(await page.evaluate(() => pathFixture.calls),[],'appearance changes do not call robot services');

  // Other adapters cannot gain this capability by exposing an unrelated palette attribute.
  for (const type of ['hd','ha']) {
    await page.evaluate(async type => {
      await loadPathFixture(type);
      for (const state of Object.values(pathFixture.hass.states)) state.attributes.cleaning_path_colors = pathPalette;
      publishPathState();
    },type);
    assert.equal(await option.count(),0);
    await page.evaluate(() => {
      const config = {...pathEditor.config,room_color_mode:'cleaning_mode'};
      demo.card.setConfig(config); pathEditor.setConfig(config);
    });
    assert.equal(await mode.inputValue(),'cleaning_mode','previous YAML configuration is preserved on unsupported adapters');
    assert.equal(await optionDisabled(),true);
    assert.equal(await editor.locator('.room-colour-fallback').isVisible(),true);
    await mode.selectOption('default'); assert.equal(await option.count(),0);
    assert.deepEqual(await page.evaluate(() => pathFixture.calls),[]);
  }
  assert.deepEqual(errors,[]);
  console.log('Cleaning colours: capability-gated editor, idle/hidden-camera palette, planner and schedule drafts, missing settings/partial palettes, loss/recovery, custom retention and unsupported adapters passed in both themes at 320/900px in light/dark appearance.');
} finally { await browser?.close(); server.close(); }
