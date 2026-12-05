import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {previewServer} from '../scripts/preview.mjs';
const {chromium,webkit}=createRequire(import.meta.url)('playwright');
const server=previewServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser=process.env.ZONE_BROWSER==='webkit'?await webkit.launch({headless:true}):await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  await mkdir('artifacts/ha-zone-schedules',{recursive:true});
  for(const theme of ['modern','classic'])for(const width of [375,900]) {
    const page=await browser.newPage({viewport:{width,height:1100}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const card=page.locator('#card');
    await card.locator('.room').first().waitFor();
    await page.evaluate(({theme,width})=>{
      document.querySelector('.preview-stage').style.setProperty('--preview-width',`${width}px`);
      demo.card.setConfig({...demo.card.config,theme,language:'de',room_color_mode:'cleaning_mode'});
    },{theme,width});
    await card.locator('[data-action="zones"]').click();
    const zone=card.locator('#planning-panel-zones');
    await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
    const startCalls=await page.evaluate(()=>demo.calls.length);
    await zone.locator('[data-do="settings"]').click();
    await zone.locator('[data-do="create-ha-schedule"]').click();
    const dialog=card.locator('.schedule-dialog'),editor=dialog.locator('[data-schedule-zone]');
    await editor.locator('.area').waitFor({state:'visible'}).catch(async error=>{
      console.log(await page.evaluate(()=>({dialog:demo.card.scheduleDialog,editors:[...demo.card.shadowRoot.querySelectorAll('dyson-planner-zone')].map(el=>({map:el._activeMapId,note:el.note,rect:el.rect,c:el.calibration,controller:!!el.controller,editor:el.editorOnly}))})),errors);
      await page.screenshot({path:'artifacts/ha-zone-schedules/failure.png'});throw error;
    });
    assert.equal(await dialog.locator('[data-schedule-action="confirm"]').isDisabled(),true,'weekdays and time required; names are prefilled');
    await dialog.locator('[data-schedule-name]').fill('Unter dem Esstisch');
    await dialog.locator('[data-schedule-zone-label]').fill('Unter dem Esstisch');
    await dialog.locator('.schedule-days label').first().click();
    await dialog.locator('[data-schedule-action="time-open"]').click();
    await dialog.locator('[data-schedule-time-part="hour"][data-schedule-time-value="10"]').click();
    await dialog.locator('[data-schedule-time-part="minute"][data-schedule-time-value="15"]').click();
    await dialog.locator('[data-schedule-action="time-apply"]').click();
    await editor.locator('.area').waitFor({state:'visible'});
    await editor.locator('.area').focus();await page.keyboard.press('ArrowRight');
    await editor.locator('#zone-mode').selectOption('vacuumThenMop');
    await editor.locator('#zone-water').fill('3');
    await editor.locator('[data-passes="2"]').click();
    await page.waitForFunction(()=>demo.card.scheduleDialog?.zoneReady);
    const draft=await page.evaluate(()=>structuredClone(demo.card.scheduleDialog.zonePlan));
    await page.screenshot({path:`artifacts/ha-zone-schedules/editor-${theme}-${width}.png`});
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await dialog.waitFor({state:'detached'});
    await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await page.evaluate(()=>demo.automations.size),1);
    const id=await page.evaluate(()=>[...demo.automations.keys()][0]);
    const stored=await page.evaluate(id=>demo.automations.get(id),id);
    assert.equal(stored.alias,'Unter dem Esstisch');
    assert.deepEqual(stored.actions[0].data.rectangle,draft.rectangle);
    assert.equal(stored.actions[0].data.mop_passes,2);
    assert.equal(await page.evaluate(()=>demo.calls.length),startCalls,'creation makes no robot calls');
    await card.locator('[data-action="schedules"]').click();
    const row=card.locator(`[data-schedule-id="${id}"]`);
    await row.waitFor();
    assert.equal(await row.locator('.schedule-source').innerText(),'HA');
    assert.equal(await row.locator('.schedule-room-chip').innerText(),'Unter dem Esstisch');
    assert.deepEqual(await row.locator('.cleaning-phase-dots i').evaluateAll(nodes=>nodes.map(node=>node.style.background)),
      ['rgb(130, 95, 200)','rgb(72, 128, 214)'],'sequential zones use the same vacuum/mop colours as Dyson plans');
    assert.equal(await card.locator('[data-schedule-source="dyson"]').count(),2);
    for(const entry of await card.locator('.schedule-row').all()) {
      const positions=await entry.evaluate(el=>{
        const label=el.querySelector('.schedule-toggle-target').getBoundingClientRect(),circle=el.querySelector('.selection-circle').getBoundingClientRect(),source=el.querySelector('.schedule-source').getBoundingClientRect();
        return {center:(circle.top+circle.bottom-label.top-label.bottom)/2,above:source.bottom<=circle.top};
      });
      assert.ok(Math.abs(positions.center)<1,'source label does not move the circle');assert.ok(positions.above);
    }
    await page.screenshot({path:`artifacts/ha-zone-schedules/list-${theme}-${width}.png`});
    await row.locator('.schedule-toggle-target').click();
    await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await row.locator('input').isChecked(),false);
    assert.equal(await page.evaluate(()=>demo.calls.at(-1).domain),'automation');
    await row.locator('.schedule-menu-trigger').click();
    await card.locator('[data-schedule-edit]').click();
    await editor.locator('.area').waitFor({state:'visible'});
    assert.equal(await dialog.locator('[data-schedule-name]').inputValue(),'Unter dem Esstisch');
    await dialog.locator('[data-schedule-name]').fill('Esstisch morgens');
    await dialog.locator('[data-schedule-zone-label]').fill('Esstisch morgens');
    await editor.locator('#zone-mode').selectOption('mop');
    await editor.locator('.handle-hit').focus();await page.keyboard.press('ArrowLeft');
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await row.locator('.schedule-room-chip').innerText(),'Esstisch morgens');
    assert.equal(await row.locator('.cleaning-phase-dots').count(),0);
    assert.equal(await row.locator('.schedule-room-chip').evaluate(el=>getComputedStyle(el,'::before').backgroundColor),'rgb(72, 128, 214)');
    await page.evaluate(()=>{
      demo.hass.states[demo.camera].attributes.cleaning_path_colors.MOPPING='#abcdef';
      demo.card.hass={...demo.hass};
    });
    assert.equal(await row.locator('.schedule-room-chip').evaluate(el=>getComputedStyle(el,'::before').backgroundColor),'rgb(171, 205, 239)','palette readback updates the stored plan marker');
    assert.equal(await row.locator('input').isChecked(),false,'editing retains the disabled automation state');
    await row.locator('.schedule-menu-trigger').click();await card.locator('[data-schedule-edit]').click();
    await editor.locator('.area').waitFor({state:'visible'});
    await dialog.locator('[data-schedule-name]').fill('Must not save');
    const saves=await page.evaluate(()=>demo.apiCalls.filter(call=>call.method==='POST').length);
    await page.evaluate(()=>demo.setMap(demo.maps[1].map_id));
    await dialog.waitFor({state:'detached'});
    assert.equal(await row.count(),0);
    assert.equal(await page.evaluate(()=>demo.apiCalls.filter(call=>call.method==='POST').length),saves);
    await page.evaluate(()=>demo.setMap(demo.maps[0].map_id));
    await row.waitFor();assert.equal(await row.locator('.schedule-room-chip').innerText(),'Esstisch morgens');
    // Remount without any browser-owned schedule cache: discover the HA config again.
    await page.evaluate(()=>{
      const card=demo.card,parent=card.parentNode;card.remove();parent.append(card);
    });
    await row.waitFor();
    assert.equal(await row.locator('input').isChecked(),false);
    // An ambiguous service failure is shown once and never retried automatically.
    await row.locator('.schedule-menu-trigger').click();await card.locator('[data-schedule-edit]').click();
    await editor.locator('.area').waitFor({state:'visible'});
    await page.evaluate(()=>{
      const call=demo.hass.callApi;demo.originalConfigApi=call;
      demo.hass.callApi=async(method,...args)=>{if(method==='POST'){demo.failedSaves=(demo.failedSaves??0)+1;throw new Error('Simulated config error');}return call(method,...args);};
      demo.card.hass={...demo.hass};
    });
    await dialog.locator('[data-schedule-name]').fill('Failed save');
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.match(await dialog.innerText(),/Simulated config error/);
    assert.equal(await page.evaluate(()=>demo.failedSaves),1);
    assert.equal(await page.evaluate(id=>demo.automations.get(id).alias,id),'Esstisch morgens');
    await page.evaluate(()=>{demo.hass.callApi=demo.originalConfigApi;demo.card.hass={...demo.hass};});
    await dialog.locator('[data-focus="schedule-cancel"]').click();
    await row.locator('.schedule-menu-trigger').click();await card.locator('[data-schedule-delete]').click();
    assert.match(await dialog.innerText(),/Home Assistant/);
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await row.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await page.evaluate(()=>demo.automations.size),0);
    await card.locator('[data-action="zones"]').click();
    await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
    await zone.locator('[data-do="settings"]').click();await zone.locator('[data-do="create-ha-schedule"]').click();
    await dialog.waitFor();
    await page.evaluate(()=>{demo.hass.user={id:'viewer',is_admin:false};demo.card.hass={...demo.hass};});
    await dialog.waitFor({state:'detached'});
    await zone.locator('[data-do="settings"]').click();
    assert.equal(await zone.locator('[data-do="create-ha-schedule"]').isDisabled(),true);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log('HA zone schedule browser checks passed (Modern/Classic, 375/900 px).');
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
