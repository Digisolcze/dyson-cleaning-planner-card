import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {previewServer} from '../scripts/preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const server=previewServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  await mkdir('artifacts/ha-schedule-names',{recursive:true});
  for(const theme of ['modern','classic'])for(const width of [320,900]){
    const page=await browser.newPage({viewport:{width,height:1100}}),errors=[];
    page.on('pageerror',error=>errors.push(error.stack));page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const card=page.locator('#card');await card.locator('.room').first().waitFor();
    await page.evaluate(({theme,width})=>{document.querySelector('.preview-stage').style.setProperty('--preview-width',`${width}px`);demo.card.setConfig({...demo.card.config,theme,language:'de'});},{theme,width});
    const dialog=card.locator('.schedule-overlay .schedule-dialog'),name=dialog.locator('[data-schedule-name]'),label=dialog.locator('[data-schedule-zone-label]');
    const resetName=dialog.locator('[data-schedule-name-reset="name"]'),resetLabel=dialog.locator('[data-schedule-name-reset="zone-label"]');
    const editor=dialog.locator('[data-schedule-zone]');
    const time=async value=>{
      const [hour,minute]=value.split(':').map(Number);
      await dialog.locator('[data-schedule-time]').click();await dialog.locator(`[data-schedule-time-part="hour"][data-schedule-time-value="${hour}"]`).click();
      await dialog.locator(`[data-schedule-time-part="minute"][data-schedule-time-value="${minute}"]`).click();await dialog.locator('[data-schedule-action="time-apply"]').click();
    };
    const save=async()=>{await dialog.locator('[data-schedule-action="confirm"]').click();await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);};
    const edit=async id=>{await card.locator(`[data-schedule-menu="${id}"]`).click();await card.locator(`[data-schedule-edit="${id}"]`).click();await dialog.waitFor();};
    const noCalls=await page.evaluate(()=>demo.calls.length);
    await card.locator('[data-action="zones"]').click();
    const zone=card.locator('#planning-panel-zones');await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
    await zone.locator('[data-do="settings"]').click();await zone.locator('[data-do="create-ha-schedule"]').click();await editor.locator('.area').waitFor({state:'visible'});
    await dialog.locator('[data-schedule-day="mon"]').check();await time('16:00');
    const dimensions=await label.inputValue();assert.match(dimensions,/^\d+ × \d+ cm$/);
    assert.equal(await name.inputValue(),`clean-mo-1600-zone-${dimensions.replaceAll(' × ','x').replaceAll(' ','')}`);
    assert.equal(await resetName.isHidden(),true);assert.equal(await resetLabel.isHidden(),true);
    await label.fill('Flur-Entrance');assert.equal(await name.inputValue(),'clean-mo-1600-zone-flur-entrance');
    assert.equal(await resetLabel.getAttribute('title'),'Zonenmaße verwenden');
    await name.fill('Eigener HA-Name');await time('17:30');assert.equal(await name.inputValue(),'Eigener HA-Name');
    await editor.locator('.area').waitFor({state:'visible'});
    await editor.locator('.handle-hit').focus();await page.keyboard.press('Shift+ArrowRight');
    assert.equal(await label.inputValue(),'Flur-Entrance');assert.equal(await name.inputValue(),'Eigener HA-Name');
    await resetName.click();assert.equal(await name.inputValue(),'clean-mo-1730-zone-flur-entrance');
    assert.equal(await name.evaluate(el=>el===el.getRootNode().activeElement),true);
    await resetLabel.click();assert.notEqual(await label.inputValue(),dimensions,'reset uses current resized dimensions');
    assert.match(await name.inputValue(),/^clean-mo-1730-zone-\d+x\d+cm$/);
    // Text edits update the other field in place and keep the calibrated editor mounted.
    await editor.evaluate(el=>{window.namingEditor=el;});
    await label.fill('Flur-Entrance');await label.press('End');await page.keyboard.type(' Ost');
    assert.equal(await editor.evaluate(el=>el===window.namingEditor),true);
    assert.equal(await label.evaluate(el=>el===el.getRootNode().activeElement),true);
    assert.equal(await name.inputValue(),'clean-mo-1730-zone-flur-entrance-ost');
    assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth),false);
    await card.screenshot({path:`artifacts/ha-schedule-names/zone-editor-${theme}-${width}.png`});
    await save();const id=await page.evaluate(()=>[...demo.automations.keys()][0]);
    assert.equal(await page.evaluate(()=>demo.calls.length),noCalls,'naming and saving send no robot actions');
    await card.locator('[data-action="schedules"]').click();const row=card.locator(`[data-schedule-id="${id}"]`);await row.waitFor();
    assert.equal(await row.locator('.schedule-room-chip').innerText(),'Flur-Entrance Ost');
    const raw=await page.evaluate(id=>demo.automations.get(id),id);assert.match(raw.description,/zone v2\n/);
    assert.equal(raw.alias,'clean-mo-1730-zone-flur-entrance-ost');
    await card.screenshot({path:`artifacts/ha-schedule-names/zone-list-${theme}-${width}.png`});
    await page.evaluate(async id=>{const raw=structuredClone(demo.automations.get(id));raw.alias='In HA umbenannt';await demo.hass.callApi('POST',`config/automation/config/${id}`,raw);},id);
    await page.waitForFunction(id=>demo.card.scheduleByToken(id)?.name==='In HA umbenannt',id);
    assert.equal(await row.locator('.schedule-room-chip').innerText(),'Flur-Entrance Ost');
    await edit(id);await editor.locator('.area').waitFor({state:'visible'});
    assert.equal(await name.inputValue(),'In HA umbenannt');assert.equal(await resetName.isVisible(),true);
    await time('18:00');assert.equal(await name.inputValue(),'In HA umbenannt');
    await name.fill('');assert.equal(await dialog.locator('[data-schedule-action="confirm"]').isDisabled(),true);
    await resetName.click();assert.equal(await name.inputValue(),'clean-mo-1800-zone-flur-entrance-ost');
    await label.fill('');assert.equal(await dialog.locator('[data-schedule-action="confirm"]').isDisabled(),true);
    await resetLabel.click();assert.match(await name.inputValue(),/^clean-mo-1800-zone-\d+x\d+cm$/);await save();
    assert.equal(await page.evaluate(id=>demo.automations.get(id).id,id),id,'renaming preserves the automation identity');
    // Room schedules receive automatic names without adding a chip-label field.
    await card.locator('[data-action="rooms"]').click();await card.locator('input[data-room]').nth(1).check();await card.locator('input[data-room]').nth(0).check();
    await card.locator('[data-action="schedule-create"]').click();await dialog.locator('[data-schedule-source="ha"]').click();
    assert.equal(await label.count(),0);await dialog.locator('[data-schedule-day="mon"]').check();await time('16:00');
    assert.equal(await name.inputValue(),'clean-mo-1600-küche-wohnzimmer');
    await dialog.locator('[data-schedule-day="fri"]').check();assert.equal(await name.inputValue(),'clean-mo-fr-1600-küche-wohnzimmer');
    await name.fill('Raumplan persönlich');await time('19:30');assert.equal(await name.inputValue(),'Raumplan persönlich');
    await dialog.locator('[data-schedule-source="dyson"]').click();await dialog.locator('[data-schedule-source="ha"]').click();assert.equal(await name.inputValue(),'Raumplan persönlich');
    const first=await page.evaluate(()=>demo.card.scheduleDialog.roomPlan.roomIds[0]);
    await dialog.locator(`[data-schedule-room-toggle="${first}"]`).uncheck();await dialog.locator(`[data-schedule-room-toggle="${first}"]`).check();
    await resetName.click();assert.equal(await name.inputValue(),'clean-mo-fr-1930-wohnzimmer-küche');
    await card.screenshot({path:`artifacts/ha-schedule-names/room-editor-${theme}-${width}.png`});await save();
    const roomId=await page.evaluate(()=>[...demo.automations.keys()].find(id=>id.startsWith('dyson_planner_rooms_')));
    await card.locator('[data-action="schedules"]').click();const roomRow=card.locator(`[data-schedule-id="${roomId}"]`);await roomRow.waitFor();
    assert.deepEqual(await roomRow.locator('.schedule-room-chip').allTextContents(),['Wohnzimmer','Küche']);
    await edit(roomId);assert.equal(await resetName.isHidden(),true);await time('20:00');assert.equal(await name.inputValue(),'clean-mo-fr-2000-wohnzimmer-küche');
    await name.fill('Fester Raumplanname');await save();await edit(roomId);await time('21:00');assert.equal(await name.inputValue(),'Fester Raumplanname');
    await dialog.locator('[data-schedule-action="close"]').first().click();
    if(theme==='modern' && width===320){
      // An existing v1 plan keeps both displayed names until explicitly reset.
      await page.evaluate(async()=>{
        const module=await import('/src/ha-zone-schedules.js');window.legacyNamingId='dyson_planner_zone_'+'e'.repeat(32);
        const metadata=JSON.parse([...demo.automations.values()].find(raw=>raw.description.startsWith('Dyson Cleaning Planner Card zone')).description.split('\n')[1]);
        const plan={...metadata,name:'Bisheriger Zonenname',days:['mon'],time:'12:00'};delete plan.naming;
        await demo.hass.callApi('POST',`config/automation/config/${legacyNamingId}`,module.haZoneAutomation(legacyNamingId,plan));
      });
      const legacyId=await page.evaluate(()=>legacyNamingId);await card.locator(`[data-schedule-id="${legacyId}"]`).waitFor();await edit(legacyId);await editor.locator('.area').waitFor({state:'visible'});
      assert.equal(await name.inputValue(),'Bisheriger Zonenname');assert.equal(await label.inputValue(),'Bisheriger Zonenname');
      await time('12:15');assert.equal(await name.inputValue(),'Bisheriger Zonenname');assert.equal(await label.inputValue(),'Bisheriger Zonenname');await save();
      const stored=await page.evaluate(id=>demo.automations.get(id),legacyId);assert.equal(stored.alias,'Bisheriger Zonenname');assert.match(stored.description,/zone v2\n/);
      await page.evaluate(()=>{const card=demo.card,parent=card.parentNode;card.remove();parent.append(card);});
      await card.locator(`[data-schedule-id="${legacyId}"]`).waitFor();assert.equal(await card.locator(`[data-schedule-id="${legacyId}"] .schedule-room-chip`).innerText(),'Bisheriger Zonenname');
    }
    assert.deepEqual(errors,[]);await page.close();
  }
  console.log('HA schedule naming browser checks passed: Modern/Classic at 320/900 px, automatic/manual names, independent zone labels, current-value resets, geometry, room order, external renames, stable IDs and v1 preservation/remount.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
