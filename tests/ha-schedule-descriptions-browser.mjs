import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {previewServer} from '../scripts/preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const server=previewServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  await mkdir('artifacts/ha-schedule-descriptions',{recursive:true});
  for(const theme of ['modern','classic'])for(const width of [320,900]){
    const page=await browser.newPage({viewport:{width,height:1100}}),errors=[];
    page.on('pageerror',error=>errors.push(error.stack));page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const card=page.locator('#card');await card.locator('.room').first().waitFor();
    const cases=await page.evaluate(async({theme,width})=>{
      document.querySelector('.preview-stage').style.setProperty('--preview-width',`${width}px`);
      demo.card.setConfig({...demo.card.config,theme,language:'en'});
      const zone=await import('/src/ha-zone-schedules.js'),rooms=await import('/src/ha-room-schedules.js');
      window.noteModules={zone,rooms};
      const prefix='Personal notes {before}: "quoted"\n',suffix=' test\nAfter: <b>keep these notes</b> & "quotes"\n';
      const common={vacuum:demo.entity,mapId:String(demo.card.adapter.mapId(demo.hass,demo.entity)),days:['mon'],time:'09:15'};
      const room=demo.card.model.rooms.find(room=>room.roomId),settings=demo.card.roomScheduleSettingsSnapshot()[room.roomId];
      const plans=[
        {kind:'zone',id:'dyson_planner_zone_'+'a'.repeat(32),raw:zone.haZoneAutomation('dyson_planner_zone_'+'a'.repeat(32),
          {...common,name:'Noted zone',rectangle:[0,0,1,1],settings:{clean_type:'vacuum',cleaning_strategy:'auto',water_level:'low',mop_passes:1,dry_passes:1},
            naming:{nameMode:'manual',zoneLabelMode:'manual',zoneLabel:'Zone with notes'}})},
        {kind:'rooms',id:'dyson_planner_rooms_'+'b'.repeat(32),raw:rooms.haRoomAutomation('dyson_planner_rooms_'+'b'.repeat(32),
          {...common,name:'Noted rooms',roomIds:[room.roomId],rooms:[room.name],roomSettings:{[room.roomId]:settings},naming:{nameMode:'manual'}})},
      ];
      for(const entry of plans){entry.raw.description=prefix+entry.raw.description+suffix;await demo.hass.callApi('POST',`config/automation/config/${entry.id}`,entry.raw);}
      await demo.card.refreshHaZoneSchedules(true);window.descriptionNotes={prefix,suffix};
      return plans.map(({id,kind})=>({id,kind}));
    },{theme,width});
    await card.locator('[data-action="schedules"]').click();
    assert.equal(await card.locator('.ha-schedule-warning').count(),0);
    assert.equal(await card.locator('.schedule-count').innerText(),'3');
    for(const {id,kind} of cases){
      const row=card.locator(`[data-schedule-id="${id}"]`);await row.waitFor();
      await row.locator('[data-schedule-toggle]').uncheck();await page.waitForFunction(()=>!demo.card.scheduleSending);
      await row.locator('[data-schedule-menu]').click();await card.locator(`[data-schedule-edit="${id}"]`).click();
      const dialog=card.locator('.schedule-dialog');
      if(kind==='zone')await dialog.locator('[data-schedule-zone] .area').waitFor({state:'visible'});
      await dialog.locator('[data-schedule-name]').fill(`Edited ${kind}`);
      await dialog.locator('[data-schedule-day="fri"]').check();
      await dialog.locator('[data-schedule-action="confirm"]').click();
      await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
      assert.equal(await page.evaluate(id=>demo.automations.get(id).alias,id),`Edited ${kind}`);
      assert.equal(await page.evaluate(id=>{
        const description=demo.automations.get(id).description;
        return description.startsWith(descriptionNotes.prefix) && description.endsWith(descriptionNotes.suffix);
      },id),true,'editing retains all free description text');
      assert.equal(await row.locator('[data-schedule-toggle]').isChecked(),false,'editing retains the disabled state');
      await row.locator('[data-schedule-toggle]').check();await page.waitForFunction(()=>!demo.card.scheduleSending);
      assert.equal(await page.evaluate(()=>demo.card.error),false);
    }
    await page.evaluate(()=>{const card=demo.card,parent=card.parentNode;card.remove();parent.append(card);});
    for(const {id} of cases)await card.locator(`[data-schedule-id="${id}"]`).waitFor();
    assert.equal(await card.locator('.ha-schedule-warning').count(),0);

    const broken=await page.evaluate(async({cases,otherMap})=>{
      const zoneId='dyson_planner_zone_'+'c'.repeat(32),roomId='dyson_planner_rooms_'+'d'.repeat(32);
      const zonePlan=noteModules.zone.readHaZoneAutomation(demo.automations.get(cases[0].id));
      const custom=noteModules.zone.haZoneAutomation(zoneId,{...zonePlan,name:'Broken <b>plan</b> & "check"',
        ...(otherMap?{mapId:String(demo.maps[1].map_id)}:{})});
      custom.actions.push({action:'persistent_notification.create',data:{message:'Keep this action'}});
      await demo.hass.callApi('POST',`config/automation/config/${zoneId}`,custom);
      const roomPlan=noteModules.rooms.readHaRoomAutomation(demo.automations.get(cases[1].id));
      await demo.hass.callApi('POST',`config/automation/config/${roomId}`,noteModules.rooms.haRoomAutomation(roomId,{...roomPlan,name:'Read failure & permission check'}));
      window.descriptionApi=demo.hass.callApi;
      demo.hass.callApi=async(method,path,...args)=>{
        if(method==='GET' && path.endsWith(roomId))throw {status_code:403};
        return descriptionApi(method,path,...args);
      };
      demo.card.hass={...demo.hass};await demo.card.refreshHaZoneSchedules(true);
      return {zoneId,roomId};
    },{cases,otherMap:width===900});
    const issues=card.locator('.ha-schedule-issues');
    await page.waitForFunction(()=>demo.card._haZoneIssues?.length===2);
    assert.equal(await issues.locator('li').count(),2);
    assert.equal(await issues.locator('b').count(),0,'names are displayed as text');
    assert.deepEqual(await issues.locator('a').allTextContents(),['Broken <b>plan</b> & "check"','Read failure & permission check']);
    assert.deepEqual(await issues.locator('a').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('href'))),
      [`/config/automation/edit/${broken.zoneId}`,`/config/automation/edit/${broken.roomId}`]);
    for(const language of ['en','de','nl','fr']){
      const expected=await page.evaluate(async language=>{
        demo.card.setConfig({...demo.card.config,language});await demo.card.refreshHaZoneSchedules(true);
        const {translate}=await import('/src/localize.js');
        return {
          title:translate(language,'At least {count} active schedules. The schedule list is incomplete.',{count:3}),
          aria:translate(language,'Schedules, at least {count} active',{count:3}),
          unsupported:translate(language,'This configuration is not supported by the card. Edit it in Home Assistant.'),
          unreadable:translate(language,'Could not read this automation. Check its availability and permissions.'),
        };
      },language);
      await page.waitForFunction(()=>demo.card._haZoneIssues?.length===2);
      assert.equal(await card.locator('.schedule-count').innerText(),'≥3');
      assert.equal(await card.locator('#planning-tab-schedules').getAttribute('title'),expected.title);
      assert.equal(await card.locator('#planning-tab-schedules').getAttribute('aria-label'),expected.aria);
      assert.ok((await issues.innerText()).includes(expected.unsupported));assert.ok((await issues.innerText()).includes(expected.unreadable));
      assert.equal(await card.locator('.schedules').evaluate(el=>el.scrollWidth>el.clientWidth),false);
      if(language==='de')await card.screenshot({path:`artifacts/ha-schedule-descriptions/warnings-${theme}-${width}.png`});
    }
    await page.evaluate(async zoneId=>{
      demo.hass.callApi=descriptionApi;demo.card.hass={...demo.hass};
      const raw=structuredClone(demo.automations.get(zoneId));raw.actions.pop();
      await demo.hass.callApi('POST',`config/automation/config/${zoneId}`,raw);await demo.card.refreshHaZoneSchedules(true);
    },broken.zoneId);
    await page.waitForFunction(()=>!demo.card._haZoneError);
    assert.equal(await card.locator('.ha-schedule-warning').count(),0);
    assert.equal(await card.locator('.schedule-count').innerText(),width===900?'4':'5','exact active-map count returns after repair');
    assert.equal(await card.locator('.schedule-count.is-minimum').count(),0);
    assert.deepEqual(errors,[]);await page.close();
  }
  console.log('HA schedule description browser checks passed: retained notes, toggle/edit/remount, named editor links, distinct failures, minimum/exact counts and map scope in four languages (Modern/Classic, 320/900 px).');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
