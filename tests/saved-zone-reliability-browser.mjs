import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {previewServer} from '../scripts/preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const server=previewServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  for(const theme of ['modern','classic'])for(const width of [320,900]){
    const page=await browser.newPage({viewport:{width,height:1100}}),errors=[];
    page.on('pageerror',error=>errors.push(error.stack));page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const card=page.locator('#card');await card.locator('.room').first().waitFor();
    await page.evaluate(({theme,width})=>{
      document.querySelector('.preview-stage').style.setProperty('--preview-width',`${width}px`);
      demo.card.setConfig({...demo.card.config,theme,language:'en'});
    },{theme,width});
    await card.locator('[data-action="zones"]').click();
    await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
    const zone=card.locator('#planning-panel-zones');
    await zone.locator('[data-do="settings"]').click();await zone.locator('[data-do="create-ha-schedule"]').click();
    const dialog=card.locator('.schedule-overlay .schedule-dialog'),editor=dialog.locator('[data-schedule-zone]');
    await editor.locator('.area').waitFor({state:'visible'});
    const id=await page.evaluate(()=>demo.card.scheduleDialog.haCreateId);
    assert.match(id,/^dyson_planner_zone_[a-f0-9]{32}$/);
    await dialog.locator('[data-zone-kind="saved"]').click();
    await dialog.locator('[data-schedule-name]').fill('Reliable template');
    await dialog.locator('[data-zone-kind="schedule"]').click();
    await dialog.locator('[data-zone-kind="saved"]').click();
    await page.waitForFunction(()=>demo.card.scheduleDialog?.zoneReady);
    assert.equal(await page.evaluate(()=>demo.card.scheduleDialog.haCreateId),id,'changing the creation type retains the draft identity');

    // Keep an unrelated unsupported template present throughout create/edit/delete.
    const otherId=await page.evaluate(async({otherMap})=>{
      const {haZoneScript}=await import('/src/ha-zone-scripts.js');
      const otherId='dyson_planner_zone_'+'c'.repeat(32);
      window.savedReliabilityCustom=haZoneScript(otherId,{...demo.card.scheduleDialog.zonePlan,
        vacuum:demo.entity,name:'Customized template',...(otherMap?{mapId:String(demo.maps[1].map_id)}:{})});
      savedReliabilityCustom.sequence.push({action:'persistent_notification.create',data:{message:'Keep me'}});
      await demo.hass.callApi('POST',`config/script/config/${otherId}`,savedReliabilityCustom);
      await demo.card.refreshSavedZones(true);
      return otherId;
    },{otherMap:width===900});
    await page.evaluate(()=>{
      window.savedReliabilityApi=demo.hass.callApi;window.savedReliabilitySaved=false;
      window.savedReliabilityReadsBlocked=true;window.savedReliabilityPosts=0;
      demo.hass.callApi=async(method,path,...args)=>{
        if(path.startsWith('config/script/config/')){
          if(method==='GET' && savedReliabilitySaved && savedReliabilityReadsBlocked)throw new Error('Simulated readback outage');
          if(method==='POST'){
            savedReliabilityPosts++;await savedReliabilityApi(method,path,...args);
            savedReliabilitySaved=true;throw new Error('Simulated lost response');
          }
        }
        return savedReliabilityApi(method,path,...args);
      };
      demo.card.hass={...demo.hass};
    });
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await dialog.isVisible(),true);assert.match(await dialog.innerText(),/Simulated readback outage/);
    assert.deepEqual((await page.evaluate(()=>[...demo.scripts.keys()])).sort(),[id,otherId].sort());
    assert.equal(await page.evaluate(()=>savedReliabilityPosts),1,'an uncertain save is not posted again automatically');
    assert.equal(await page.evaluate(()=>demo.card.scheduleDialog.haCreateId),id);
    await page.evaluate(()=>{savedReliabilityReadsBlocked=false;demo.card.hass={...demo.hass};});
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await page.evaluate(()=>savedReliabilityPosts),1,'manual retry discovers the existing script');
    assert.deepEqual((await page.evaluate(()=>[...demo.scripts.keys()])).sort(),[id,otherId].sort());
    assert.equal(await page.evaluate(()=>demo.card.error || !!demo.card._scheduleUnconfirmed),false);
    await page.evaluate(()=>{demo.hass.callApi=savedReliabilityApi;demo.card.hass={...demo.hass};});

    const library=card.locator('.saved-zones-overlay'),row=library.locator(`[data-saved-zone-id="${id}"]`);
    const warning=library.locator('.schedule-note.error').filter({hasText:'Some saved zones could not be read'});
    await row.waitFor();await warning.waitFor();
    assert.equal(await row.locator('[data-saved-zone-start]').isEnabled(),true);
    await row.locator('[data-saved-zone-menu]').click();await library.locator(`[data-saved-zone-edit="${id}"]`).click();
    await editor.locator('.area').waitFor({state:'visible'});
    await dialog.locator('[data-schedule-name]').fill('Confirmed template edit');
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await page.evaluate(id=>demo.scripts.get(id).alias,id),'Confirmed template edit');
    assert.equal(await page.evaluate(()=>demo.card.error || !!demo.card._scheduleUnconfirmed),false);
    assert.equal(await warning.isVisible(),true);
    await row.locator('[data-saved-zone-menu]').click();await library.locator(`[data-saved-zone-delete="${id}"]`).click();
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await row.count(),0);assert.deepEqual(await page.evaluate(()=>[...demo.scripts.keys()]),[otherId]);
    assert.equal(await warning.isVisible(),true);
    assert.equal(await page.evaluate(()=>demo.card.error || !!demo.card._scheduleUnconfirmed),false);
    assert.equal(await page.evaluate(otherId=>JSON.stringify(demo.scripts.get(otherId))===JSON.stringify(savedReliabilityCustom),otherId),true);
    assert.equal(await page.evaluate(()=>demo.calls.length+demo.automations.size),0,'script management never starts cleaning or creates automations');
    assert.deepEqual(errors,[]);await page.close();
  }
  console.log('Saved zone reliability browser checks passed: lost responses, readback outages, stable retry IDs and target-only create/edit/delete confirmation on the same/other map (Modern/Classic, 320/900 px).');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
