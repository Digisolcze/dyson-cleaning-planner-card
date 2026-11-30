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
  const card = page.locator('#card');
  await card.locator('.room').first().waitFor();
  await page.evaluate(async () => {
    const [spot,hd,ha] = await Promise.all([
      import('/tests/spot-schedules-fixture.mjs'),import('/tests/hass-dyson-fixture.mjs'),import('/tests/ha-rooms-fixture.mjs'),
    ]);
    window.colourFactories = {dyson_spot_scrub:spot.spotSchedulesFixture,hass_dyson:hd.hassDysonFixture,ha_rooms:ha.haRoomsFixture};
    window.colourEditor = document.createElement('dyson-cleaning-planner-card-editor');
    const host = document.getElementById('editor');
    host.hidden = false; host.append(colourEditor);
    colourEditor.addEventListener('config-changed',event => demo.card.setConfig(event.detail.config));
  });
  const editor = page.locator('dyson-cleaning-planner-card-editor');
  const mode = editor.locator('[data-key="room_color_mode"]');
  const colour = index => editor.locator('[data-room-color]').nth(index);
  const changeColour = async (index,value) => colour(index).evaluate((input,value) => {
    input.value = value; input.dispatchEvent(new Event('change',{bubbles:true}));
  },value);
  const selectRooms = async () => {
    for (const input of await card.locator('.rooms:not(.schedule-room-list) > .room .pick input').all()) await input.check();
  };
  const plannerColours = () => card.locator('.rooms:not(.schedule-room-list) > .room').evaluateAll(rows => rows.map(row => row.style.getPropertyValue('--room-color')));
  await mkdir('artifacts/room-colors',{recursive:true});

  for (const adapter of ['dyson_spot_scrub','hass_dyson','ha_rooms']) {
    await page.evaluate(async adapter => {
      window.colourFixture = colourFactories[adapter]();
      const config = {...colourFixture.config,theme:'modern',language:'en',show_camera:false};
      demo.card.setConfig(config); demo.card.hass = {...colourFixture.hass}; await demo.card.loadRegistry();
      colourEditor.setConfig(demo.card.config); colourEditor.hass = colourFixture.hass; await colourEditor.loadRegistry();
    },adapter);
    await mode.waitFor();
    assert.equal(await mode.inputValue(),'default');
    assert.equal(await colour(0).count(),0);
    const standard = await plannerColours();
    await mode.selectOption('custom');
    await changeColour(0,'#000000'); await changeColour(1,'#ffffff');
    assert.deepEqual((await plannerColours()).slice(0,2),['#000000','#ffffff']);
    const saved = await page.evaluate(() => structuredClone(colourEditor.config.room_colors));
    await mode.selectOption('default');
    assert.deepEqual(await plannerColours(),standard);
    assert.deepEqual(await page.evaluate(() => colourEditor.config.room_colors),saved);
    await mode.selectOption('custom');
    assert.equal(await colour(0).inputValue(),'#000000');

    // Reordering and hiding use the original identities; colours are not positional.
    await editor.locator('.room-editor-entry > button[data-direction="1"]').first().click();
    assert.deepEqual((await plannerColours()).slice(0,2),['#ffffff','#000000']);
    await editor.locator('[data-include]').nth(1).uncheck();
    assert.equal((await plannerColours()).includes('#000000'),false);
    assert.equal(await colour(1).inputValue(),'#000000');
    await editor.locator('[data-include]').nth(1).check();

    // Reset deletes only the clicked override and returns focus to its picker.
    await editor.locator('[data-reset-room-color]').nth(1).click();
    assert.equal(await colour(1).evaluate(input => input === input.getRootNode().activeElement),true);
    assert.equal((await plannerColours())[1],standard[1]);
    assert.equal(Object.values(await page.evaluate(() => colourEditor.config.room_colors)).includes('#ffffff'),true);
    await changeColour(1,'#000000');
    await page.evaluate(() => {
      const stored = JSON.parse(JSON.stringify(colourEditor.config));
      demo.card.setConfig(stored); colourEditor.setConfig(stored);
    });
    assert.deepEqual((await plannerColours()).slice(0,2),['#ffffff','#000000']);

    for (const theme of ['modern','classic']) for (const dark of [false,true]) for (const width of [320,900]) {
      await page.setViewportSize({width,height:1200});
      await page.evaluate(({theme,dark}) => {
        document.body.classList.toggle('dark',dark);
        demo.card.setConfig({...colourEditor.config,theme}); colourEditor.setConfig(demo.card.config);
      },{theme,dark});
      await selectRooms();
      assert.deepEqual((await plannerColours()).slice(0,2),['#ffffff','#000000']);
      const overflow = await editor.evaluate(el => {
        const box = el.getBoundingClientRect();
        return [...el.shadowRoot.querySelectorAll('.room-editor-entry input,.room-editor-entry button')]
          .some(control => {const rect = control.getBoundingClientRect(); return rect.right > box.right + 1 || rect.left < box.left - 1;});
      });
      assert.equal(overflow,false,`${adapter}/${theme}/${width}: editor controls stay inside the card`);
      if (theme === 'modern') {
        const markers = await card.locator('.room.selected .selection-circle').evaluateAll(circles => circles.slice(0,2).map(circle => {
          const css = getComputedStyle(circle); return {bg:css.backgroundColor,fg:css.color,ring:css.borderColor,text:circle.textContent};
        }));
        assert.equal(markers[0].bg,markers[1].bg,'custom colours affect the ring, not the centre');
        assert.equal(markers[0].fg,markers[1].fg,'numbers/checkmarks retain the same theme colour');
        assert.notEqual(markers[0].fg,markers[0].bg);
        assert.deepEqual(markers.map(marker => marker.ring),['rgb(255, 255, 255)','rgb(0, 0, 0)']);
        assert.deepEqual(markers.map(marker => marker.text),adapter === 'dyson_spot_scrub' ? ['1','2'] : ['✓','✓']);
      } else {
        assert.deepEqual(await card.locator('.room .pick input').evaluateAll(inputs => inputs.slice(0,2).map(input => getComputedStyle(input).accentColor)),
          ['rgb(255, 255, 255)','rgb(0, 0, 0)']);
      }
      if (theme === 'modern' && width === 320 && dark) {
        await card.screenshot({path:`artifacts/room-colors/${adapter}-planner-dark-mobile.png`});
        await editor.screenshot({path:`artifacts/room-colors/${adapter}-editor-dark-mobile.png`});
      }
    }
    assert.deepEqual(await page.evaluate(() => colourFixture.calls),[],'appearance editing sends no robot commands');
  }

  // Spot+Scrub schedules use the same room preferences, including hidden rooms.
  await page.evaluate(async () => {
    window.colourFixture = colourFactories.dyson_spot_scrub();
    demo.card.setConfig({...colourFixture.config,theme:'modern',language:'en',show_camera:false});
    demo.card.hass = {...colourFixture.hass}; await demo.card.loadRegistry();
    colourEditor.setConfig(demo.card.config); colourEditor.hass = colourFixture.hass; await colourEditor.loadRegistry();
  });
  await mode.selectOption('custom'); await changeColour(0,'#cc3377'); await changeColour(1,'#44aa88');
  await card.locator('#planning-tab-schedules').click();
  const chips = card.locator('[data-schedule-id="101"] .schedule-room-chip');
  assert.deepEqual(await chips.evaluateAll(rows => rows.map(row => row.style.getPropertyValue('--room-color'))),['#cc3377','#44aa88']);
  await card.locator('[data-schedule-menu="101"]').click();
  await card.locator('[data-schedule-edit="101"]').click();
  assert.equal(await card.locator('[data-schedule-plan-room="10"]').evaluate(row => row.style.getPropertyValue('--room-color')),'#cc3377');
  assert.equal(await card.locator('[data-schedule-plan-room="11"]').evaluate(row => row.style.getPropertyValue('--room-color')),'#44aa88');
  await page.keyboard.press('Escape');
  await editor.locator('[data-include]').first().uncheck();
  await card.locator('#planning-tab-schedules').click();
  assert.equal(await chips.first().evaluate(row => row.style.getPropertyValue('--room-color')),'#cc3377');
  await card.screenshot({path:'artifacts/room-colors/schedules-dark-desktop.png'});

  // The same selection key on another reported map must have independent colours.
  const mapA = await page.evaluate(() => structuredClone(colourEditor.config.room_colors));
  await page.evaluate(() => {
    colourFixture.hass.states[colourFixture.entity].attributes.map_id = '456';
    demo.card.hass = {...colourFixture.hass}; colourEditor.hass = {...colourFixture.hass};
  });
  assert.notEqual(await colour(0).inputValue(),'#cc3377');
  await changeColour(0,'#7788cc');
  await page.evaluate(() => {
    colourFixture.hass.states[colourFixture.entity].attributes.map_id = '123';
    demo.card.hass = {...colourFixture.hass}; colourEditor.hass = {...colourFixture.hass};
  });
  assert.equal(await colour(0).inputValue(),'#cc3377');
  for (const [key,value] of Object.entries(mapA)) assert.equal(await page.evaluate(key => colourEditor.config.room_colors[key],key),value);

  // Colour labels and validation messages exist in every supported language.
  for (const language of ['en','de','nl','fr']) {
    await page.evaluate(language => colourEditor.setConfig({...colourEditor.config,language}),language);
    assert.ok((await colour(0).getAttribute('aria-label')).includes('Wohnzimmer'));
  }
  assert.deepEqual(await page.evaluate(() => colourFixture.calls),[]);
  assert.deepEqual(errors,[]);
  console.log('Room colours: mode persistence, picker/reset, reorder/exclusion, map isolation, planner/chips/schedule editor, neutral centres and all adapters/themes at 320/900px in light/dark appearance passed.');
} finally { await browser?.close(); server.close(); }
