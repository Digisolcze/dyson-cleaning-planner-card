import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {previewServer} from '../scripts/preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const server=previewServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  for(const theme of ['modern','classic'])for(const width of [320,900])for(const target of ['rooms','zone']){
    const page=await browser.newPage({viewport:{width,height:1100}}),errors=[];
    page.on('pageerror',error=>errors.push(error.stack));page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const card=page.locator('#card');await card.locator('.room').first().waitFor();
    await page.evaluate(({theme,width})=>{
      document.querySelector('.preview-stage').style.setProperty('--preview-width',`${width}px`);
      demo.card.setConfig({...demo.card.config,theme,language:'en'});
    },{theme,width});
    const dialog=card.locator('.schedule-overlay .schedule-dialog'),editor=dialog.locator('[data-schedule-zone]');
    if(target==='rooms'){
      await card.locator('input[data-room]').first().check();
      await card.locator('[data-action="schedule-create"]').click();
      await dialog.locator('[data-schedule-source="ha"]').click();
    }else{
      await card.locator('[data-action="zones"]').click();
      await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
      const zone=card.locator('#planning-panel-zones');
      await zone.locator('[data-do="settings"]').click();await zone.locator('[data-do="create-ha-schedule"]').click();
      await editor.locator('.area').waitFor({state:'visible'});
    }
    const id=await page.evaluate(()=>demo.card.scheduleDialog.haCreateId);
    assert.match(id,target==='rooms'?/^dyson_planner_rooms_[a-f0-9]{32}$/:/^dyson_planner_zone_[a-f0-9]{32}$/);
    await dialog.locator('[data-schedule-name]').fill('Reliable schedule');
    await dialog.locator('[data-schedule-day="mon"]').check();
    await dialog.locator('[data-schedule-time]').click();await dialog.locator('[data-schedule-action="time-apply"]').click();
    if(target==='rooms'){
      await dialog.locator('[data-schedule-source="dyson"]').click();await dialog.locator('[data-schedule-source="ha"]').click();
      assert.equal(await page.evaluate(()=>demo.card.scheduleDialog.haCreateId),id,'source switching retains the draft identity');
    }
    await page.evaluate(()=>{
      window.reliabilityApi=demo.hass.callApi;window.reliabilitySaved=false;window.reliabilityReadsBlocked=true;
      window.reliabilityPosts=0;
      demo.hass.callApi=async(method,path,...args)=>{
        if(method==='GET' && reliabilitySaved && reliabilityReadsBlocked)throw new Error('Simulated readback outage');
        if(method==='POST'){
          reliabilityPosts++;
          await reliabilityApi(method,path,...args);
          reliabilitySaved=true;throw new Error('Simulated lost response');
        }
        return reliabilityApi(method,path,...args);
      };
      demo.card.hass={...demo.hass};
    });
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await dialog.isVisible(),true);
    assert.match(await dialog.innerText(),/Simulated readback outage/);
    assert.deepEqual(await page.evaluate(()=>[...demo.automations.keys()]),[id]);
    assert.equal(await page.evaluate(()=>reliabilityPosts),1,'an uncertain save is never posted again automatically');
    await page.evaluate(async({id,disable})=>{
      if(disable){
        const [entity]=Object.entries(demo.hass.states).find(([,state])=>state.attributes?.id===id);
        await demo.hass.callService('automation','turn_off',{entity_id:entity});
      }
      reliabilityReadsBlocked=false;demo.card.hass={...demo.hass};
    },{id,disable:width===900});
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.deepEqual(await page.evaluate(()=>[...demo.automations.keys()]),[id]);
    assert.equal(await page.evaluate(()=>reliabilityPosts),1,'the second click discovers the first save');
    assert.equal(await page.evaluate(()=>demo.card.error),false);
    assert.equal(await page.evaluate(id=>demo.card.scheduleByToken(id).enabled,id),width!==900,'rediscovery preserves and confirms the existing enabled state');
    assert.equal(await page.evaluate(()=>!!demo.card._scheduleUnconfirmed),false);
    await page.evaluate(()=>{demo.hass.callApi=reliabilityApi;demo.card.hass={...demo.hass};});

    // A customized automation must keep the list warning without blocking this ID.
    await page.evaluate(async({id,target,otherMap})=>{
      const module=await import(target==='rooms'?'/src/ha-room-schedules.js':'/src/ha-zone-schedules.js');
      const read=target==='rooms'?module.readHaRoomAutomation:module.readHaZoneAutomation;
      const build=target==='rooms'?module.haRoomAutomation:module.haZoneAutomation;
      const plan=read(demo.automations.get(id)),otherId=id.slice(0,-32)+'c'.repeat(32);
      const custom=build(otherId,{...plan,name:'Customized schedule',...(otherMap?{mapId:String(demo.maps[1].map_id)}:{})});
      custom.actions.push({action:'persistent_notification.create',data:{message:'Finished'}});
      await demo.hass.callApi('POST',`config/automation/config/${otherId}`,custom);
      await demo.card.refreshHaZoneSchedules(true);
    },{id,target,otherMap:width===900});
    await card.locator('[data-action="schedules"]').click();
    const row=card.locator(`[data-schedule-id="${id}"]`);
    await row.waitFor();
    const warning=card.locator('.ha-schedule-warning');
    await warning.waitFor();
    if(width===900)await row.locator('[data-schedule-toggle]').check();
    else await row.locator('[data-schedule-toggle]').uncheck();
    await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await row.locator('[data-schedule-toggle]').isChecked(),width===900);
    assert.equal(await page.evaluate(()=>demo.card.error || !!demo.card._scheduleUnconfirmed),false);
    assert.equal(await warning.isVisible(),true);
    await row.locator('[data-schedule-menu]').click();await card.locator(`[data-schedule-edit="${id}"]`).click();
    if(target==='zone')await editor.locator('.area').waitFor({state:'visible'});
    await dialog.locator('[data-schedule-name]').fill('Confirmed edit');
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await page.evaluate(id=>demo.automations.get(id).alias,id),'Confirmed edit');
    assert.equal(await page.evaluate(()=>demo.card.error || !!demo.card._scheduleUnconfirmed),false);
    await row.locator('[data-schedule-menu]').click();await card.locator(`[data-schedule-delete="${id}"]`).click();
    await dialog.locator('[data-schedule-action="confirm"]').click();
    await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await row.count(),0);assert.equal(await page.evaluate(()=>demo.automations.size),1);
    assert.equal(await warning.isVisible(),true);
    assert.equal(await page.evaluate(()=>demo.card.error || !!demo.card._scheduleUnconfirmed),false);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log('HA schedule reliability browser checks passed: lost responses, readback outages, stable retry IDs, disabled-state recovery and target-only toggle/edit/delete confirmation on the same/other map (Modern/Classic, 320/900 px).');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
