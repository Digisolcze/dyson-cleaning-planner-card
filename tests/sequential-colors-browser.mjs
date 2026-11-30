import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { previewServer } from '../scripts/preview.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const server = previewServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL ? {channel:process.env.BROWSER_CHANNEL} : {})});
  const page = await browser.newPage({viewport:{width:900,height:1200}}), errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'domcontentloaded',timeout:30000});
  const card = page.locator('#card'); await card.locator('.room').first().waitFor();
  await page.evaluate(async () => {
    const {spotSchedulesFixture} = await import('/tests/spot-schedules-fixture.mjs');
    window.sequence = spotSchedulesFixture();
    sequence.palette = {VACUUMING:'#ff00ff',MOPPING:'#0000ff',VACUUMING_AND_MOPPING:'#ff0000'};
    sequence.config = {...sequence.config,room_color_mode:'cleaning_mode',language:'de',show_camera:false,
      room_order:[sequence.ids[0],sequence.ids[2],sequence.ids[3],sequence.ids[1]],excluded_rooms:[sequence.ids[4]]};
    for (const [id,mode] of [['10','Vacuum and Mop'],['12','Vacuum then Mop'],['13','Mop'],['11','Vacuum']]) {
      sequence.hass.states[sequence.fields[id].cleaning_mode].state = mode;
    }
    const attrs = sequence.hass.states[sequence.sensor].attributes;
    attrs.schedules = [
      {schedule_id:101,time:'04:00',room_ids:['12','13'],rooms:['Schlafzimmer','Flur'],room_settings:{'12':{cleaning_mode:'Vacuum then Mop'},'13':{cleaning_mode:'Vacuum'}}},
      {schedule_id:102,time:'11:00',room_ids:['11'],rooms:['Küche'],room_settings:{'11':{cleaning_mode:'Vacuum then Mop'}}},
      {schedule_id:103,time:'14:00',room_ids:['13'],rooms:['Flur'],room_settings:{'13':{cleaning_mode:'Vacuum'}}},
      {schedule_id:104,time:'20:00',room_ids:['13','11'],rooms:['Flur','Küche'],room_settings:{'13':{cleaning_mode:'Vacuum'},'11':{cleaning_mode:'Vacuum and Mop'}}},
    ].map(order=>({...order,enabled:false,days:['mon'],repeat:true,map_id:'123'}));
    Object.assign(attrs,{known:4,on:0}); sequence.hass.states[sequence.sensor].state='4';
    demo.card.setConfig(sequence.config); demo.card.hass=sequence.hass; await demo.card.loadRegistry();
  });
  const chip = id=>card.locator(`[data-schedule-id="${id}"] .schedule-room-chip`).first();
  const phaseColours = locator=>locator.locator('.cleaning-phase-dots i').evaluateAll(dots=>dots.map(dot=>getComputedStyle(dot).backgroundColor));
  const assertRing = async locator => {
    const css = await locator.evaluate(circle=>{
      const style=getComputedStyle(circle), parent=getComputedStyle(circle.getRootNode().host);
      return {image:style.backgroundImage,clip:style.backgroundClip,fg:style.color,theme:parent.color,text:circle.textContent};
    });
    assert.ok(css.image.includes('135deg') && css.image.includes('50%'),'ring has a sharp diagonal split');
    assert.ok(css.image.includes('rgb(255, 0, 255)') && css.image.includes('rgb(0, 0, 255)'));
    assert.equal(css.clip,'padding-box, border-box','opaque neutral centre covers the inner gradient');
    assert.equal(css.fg,css.theme,'number/checkmark retains normal theme text');
    assert.ok(css.text.trim());
  };
  await mkdir('artifacts/room-colors',{recursive:true});
  for (const theme of ['modern','classic']) for (const dark of [false,true]) for (const width of [320,900]) {
    await page.setViewportSize({width,height:1200});
    await page.evaluate(({theme,dark,width})=>{
      document.body.classList.toggle('dark',dark);
      document.documentElement.style.setProperty('--preview-width',`${width}px`);
      sequence.hass.states[sequence.camera].attributes.cleaning_path_colors=structuredClone(sequence.palette);
      demo.card.setConfig({...sequence.config,theme}); demo.card.hass={...sequence.hass};
    },{theme,dark,width});
    await card.locator('#planning-tab-rooms').click();
    for (const input of await card.locator('.rooms > .room .pick input').all()) await input.check();
    const bedroom=card.locator('.rooms > .room').nth(1);
    assert.equal(await bedroom.evaluate(row=>row.style.getPropertyValue('--room-color')),'#8000ff');
    assert.equal(await bedroom.evaluate(row=>row.hasAttribute('data-room-split')),true);
    if (theme==='modern') await assertRing(bedroom.locator('.selection-circle'));
    else assert.deepEqual(await phaseColours(bedroom),['rgb(255, 0, 255)','rgb(0, 0, 255)']);
    if (width===320 && dark) await card.screenshot({path:`artifacts/room-colors/sequential-${theme}-planner-dark-mobile.png`});

    await card.locator('#planning-tab-schedules').click();
    for (const id of [101,102]) {
      assert.deepEqual(await phaseColours(chip(id)),['rgb(255, 0, 255)','rgb(0, 0, 255)']);
      assert.equal(await chip(id).evaluate(el=>getComputedStyle(el,'::before').display),'none','paired chips do not show a third dot');
      const box=await chip(id).evaluate(el=>{
        const group=el.querySelector('.cleaning-phase-dots'), dots=[...group.children].map(dot=>dot.getBoundingClientRect());
        return {gap:dots[1].left-dots[0].right,width:group.getBoundingClientRect().width,overflow:el.scrollWidth-el.clientWidth};
      });
      assert.equal(box.gap,3); assert.equal(box.width,21); assert.ok(box.overflow<=1);
    }
    assert.equal(await chip(103).locator('.cleaning-phase-dots').count(),0);
    assert.equal(await chip(104).locator('.cleaning-phase-dots').count(),0);
    if (dark) await card.screenshot({path:`artifacts/room-colors/sequential-${theme}-schedules-dark-${width}.png`});

    // The kitchen's schedule overrides its live Vacuum preference.
    await card.locator('[data-schedule-menu="102"]').click(); await card.locator('[data-schedule-edit="102"]').click();
    const kitchen=card.locator('[data-schedule-plan-room="11"]');
    await assertRing(kitchen.locator('.selection-circle'));
    await kitchen.locator('[data-schedule-room-action="expand"]').click();
    const setting=kitchen.locator('select[data-schedule-room-setting="cleaning_mode"]');
    await setting.selectOption('Vacuum and Mop');
    assert.equal(await kitchen.evaluate(el=>el.hasAttribute('data-room-split')),false);
    assert.equal(await kitchen.evaluate(el=>el.style.getPropertyValue('--room-color')),'#ff0000');
    await setting.selectOption('Vacuum then Mop'); await assertRing(kitchen.locator('.selection-circle'));
    if (width===320 && dark) await card.screenshot({path:`artifacts/room-colors/sequential-${theme}-schedule-editor-dark-mobile.png`});
    await page.keyboard.press('Escape');
    assert.deepEqual(await phaseColours(chip(102)),['rgb(255, 0, 255)','rgb(0, 0, 255)']);

    // Missing one phase recreates the documented intermediate fallback, then recovers.
    await page.evaluate(()=>{delete sequence.hass.states[sequence.camera].attributes.cleaning_path_colors.MOPPING; demo.card.hass={...sequence.hass};});
    assert.equal(await chip(101).locator('.cleaning-phase-dots').count(),0);
    assert.equal(await chip(102).locator('.cleaning-phase-dots').count(),0);
    assert.equal(await chip(101).evaluate(el=>el.style.getPropertyValue('--room-color')),'#e9b85b');
    assert.equal(await chip(102).evaluate(el=>el.style.getPropertyValue('--room-color')),'#79b9a5');
    await page.evaluate(()=>{sequence.hass.states[sequence.camera].attributes.cleaning_path_colors.MOPPING='#0000ff'; demo.card.hass={...sequence.hass};});
    assert.deepEqual(await phaseColours(chip(101)),['rgb(255, 0, 255)','rgb(0, 0, 255)']);
    assert.deepEqual(await phaseColours(chip(102)),['rgb(255, 0, 255)','rgb(0, 0, 255)']);
    assert.deepEqual(await page.evaluate(()=>sequence.calls),[],'visual edits and palette updates send no robot commands');
  }

  // Equal colours still show two phases. Default/custom never split markers.
  await page.evaluate(()=>{
    sequence.hass.states[sequence.camera].attributes.cleaning_path_colors={VACUUMING:'#22aa88',MOPPING:'#22aa88'};
    demo.card.hass={...sequence.hass};
  });
  assert.deepEqual(await phaseColours(chip(102)),['rgb(34, 170, 136)','rgb(34, 170, 136)']);
  for (const mode of ['default','custom']) {
    await page.evaluate(mode=>{demo.card.setConfig({...sequence.config,room_color_mode:mode});demo.card.schedulesView=true;demo.card.render();},mode);
    assert.equal(await card.locator('.schedule-room-chip.has-phase-dots').count(),0);
  }
  assert.deepEqual(errors,[]);
  console.log('Sequential colours: screenshot-shaped 04:00/11:00 schedules, diagonal rings, neutral centres, Classic indicators, paired-dot order/spacing, draft isolation, whole-marker fallback/recovery and equal-colour phases passed in both themes at 320/900px in light/dark appearance.');
} finally {await browser?.close();server.close();}
