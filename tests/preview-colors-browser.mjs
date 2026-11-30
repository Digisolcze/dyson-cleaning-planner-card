import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { previewServer } from '../scripts/preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const server=previewServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL ? {channel:process.env.BROWSER_CHANNEL} : {})});
  await mkdir('artifacts/preview',{recursive:true});
  for(const width of [390,1100]) {
    const page=await browser.newPage({viewport:{width,height:1200}}), errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'domcontentloaded'});
    const card=page.locator('#card');await card.locator('.room').first().waitFor();
    await page.locator('.display-controls summary').click();
    const pathPanel=page.locator('#path-colour-settings');
    assert.equal(await pathPanel.isVisible(),true);
    const pathInput=action=>page.locator(`[data-path-color="${action}"]`);
    const setPathColour=(action,value)=>pathInput(action).evaluate((input,value)=>{
      input.value=value;input.dispatchEvent(new Event('change',{bubbles:true}));
    },value);
    assert.equal(await pathInput('VACUUMING').inputValue(),'#825fc8');
    await page.locator('#settings').click();
    const editor=page.locator('dyson-cleaning-planner-card-editor');
    await editor.locator('[data-key="room_color_mode"]').selectOption('cleaning_mode');
    await card.locator('[data-expand]').first().click();
    await card.locator('select[data-setting="cleaning_mode"]').first().selectOption('Vacuum then Mop');
    await card.locator('.room .pick input').first().check();
    await setPathColour('VACUUMING','#dd2288');
    assert.equal(await page.evaluate(()=>demo.card.settingDraft['10'].cleaning_mode),'Vacuum then Mop','integration options do not reset the planner draft');
    assert.equal(await card.locator('.room').first().evaluate(row=>row.hasAttribute('data-room-split')),true);
    assert.ok(await card.locator('.room .selection-circle').first().evaluate(circle=>getComputedStyle(circle).backgroundImage.includes('rgb(221, 34, 136)')));

    await card.locator('#planning-tab-schedules').click();
    await card.locator('[data-schedule-menu="101"]').click();await card.locator('[data-schedule-edit="101"]').click();
    const room=card.locator('[data-schedule-plan-room="10"]');
    await room.locator('[data-schedule-room-action="expand"]').click();
    await room.locator('select[data-schedule-room-setting="cleaning_mode"]').selectOption('Vacuum then Mop');
    await setPathColour('MOPPING','#11aa66');
    assert.equal(await page.evaluate(()=>demo.card.scheduleDialog.roomPlan.settings['10'].cleaning_mode),'Vacuum then Mop','integration options do not reset the schedule draft');
    assert.ok(await room.locator('.selection-circle').evaluate(circle=>getComputedStyle(circle).backgroundImage.includes('rgb(17, 170, 102)')));
    await page.keyboard.press('Escape');
    assert.equal(await card.locator('[data-schedule-id="101"] .has-phase-dots').count(),0,'unsaved schedule edits do not change the saved plan');
    await card.locator('#planning-tab-rooms').click();
    await page.locator('#appearance').selectOption(width===390?'light':'dark');
    await page.locator('.controls').screenshot({path:`artifacts/preview/room-colour-controls-${width}.png`});
    await card.screenshot({path:`artifacts/preview/room-colour-card-${width}.png`});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.equal(await page.evaluate(()=>demo.calls.length),0,'colour controls send no robot actions');

    const mode=editor.locator('[data-key="room_color_mode"]');
    await mode.selectOption('custom');
    await editor.locator('[data-room-color]').first().evaluate(input=>{
      input.value='#123abc';input.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await mode.selectOption('default');await mode.selectOption('custom');
    assert.equal(await editor.locator('[data-room-color]').first().inputValue(),'#123abc');
    await page.locator('#reset-demo').click();
    await page.waitForFunction(()=>demo.card.config.room_color_mode==='default');
    assert.equal(await pathInput('VACUUMING').inputValue(),'#825fc8');
    assert.deepEqual(await page.evaluate(()=>demo.card.config.room_colors),{});

    await mode.selectOption('cleaning_mode');
    await page.locator('#scenario').selectOption('offline');
    await setPathColour('VACUUMING','#22bb66');
    await page.locator('#scenario').selectOption('ready');
    assert.equal(await pathInput('VACUUMING').inputValue(),'#22bb66');
    assert.equal(await card.locator('.room').first().evaluate(row=>row.style.getPropertyValue('--room-color')),'#22bb66');
    const otherMap=await page.locator('#demo-map option').nth(1).getAttribute('value');
    await page.locator('#demo-map').selectOption(otherMap);
    assert.equal(await pathInput('VACUUMING').inputValue(),'#22bb66');

    for(const adapter of ['hass_dyson','ha_rooms']) {
      await page.locator('#adapter').selectOption(adapter);
      await page.waitForFunction(adapter=>demo.adapter===adapter,adapter);
      assert.equal(await pathPanel.isHidden(),true);
      assert.equal(await mode.locator('option[value="cleaning_mode"]').count(),0);
      assert.equal(await mode.locator('option[value="custom"]').count(),1);
    }
    await page.locator('#adapter').selectOption('dyson_spot_scrub');
    await page.waitForFunction(()=>demo.adapter==='dyson_spot_scrub');
    assert.equal(await pathInput('VACUUMING').inputValue(),'#825fc8');
    assert.equal(await page.locator('#demo-error').isVisible(),false);assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log('Preview room colours: public controls, live planner/schedule drafts, reset, offline/map persistence, adapter gating and responsive light/dark layouts passed.');
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
