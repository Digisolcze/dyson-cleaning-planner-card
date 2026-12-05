import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {previewServer} from '../scripts/preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const server=previewServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  for(const kind of ['zone','saved','rooms','native'])for(const theme of ['modern','classic'])for(const width of [320,900]){
    const page=await browser.newPage({viewport:{width,height:800}}),errors=[];
    page.on('pageerror',error=>errors.push(error.stack));page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const card=page.locator('#card');await card.locator('.room').first().waitFor();
    const id=await page.evaluate(async({kind,theme,width})=>{
      document.querySelector('.preview-stage').style.setProperty('--preview-width',`${width}px`);
      demo.card.setConfig({...demo.card.config,theme,language:'en'});
      // Reproduce a dashboard card whose content scrolls within a fixed height.
      demo.card.setAttribute('fixed-height','');demo.card.style.height='480px';
      if(kind==='native')return 101;
      const common={vacuum:demo.entity,mapId:String(demo.card.adapter.mapId(demo.hass,demo.entity)),name:'Scroll regression',days:['mon'],time:'09:15'};
      const id=(kind==='rooms'?'dyson_planner_rooms_':'dyson_planner_zone_')+'a'.repeat(32);
      let raw;
      if(kind==='rooms'){
        const {haRoomAutomation}=await import('/src/ha-room-schedules.js');
        const room=demo.card.model.rooms.find(room=>room.roomId==='10');
        raw=haRoomAutomation(id,{...common,roomIds:[room.roomId],rooms:[room.name],roomSettings:{[room.roomId]:demo.card.roomScheduleSettingsSnapshot()[room.roomId]}});
      }else{
        const module=await import(kind==='saved'?'/src/ha-zone-scripts.js':'/src/ha-zone-schedules.js');
        raw=(module.haZoneScript??module.haZoneAutomation)(id,{...common,rectangle:[0,0,1,1],
          settings:{clean_type:'vacuumThenMop',cleaning_strategy:'auto',water_level:'high',mop_passes:2,dry_passes:1}});
      }
      await demo.hass.callApi('POST',`config/${kind==='saved'?'script':'automation'}/config/${id}`,raw);
      await demo.card.refreshHaZoneSchedules(true);await demo.card.refreshSavedZones(true);
      return id;
    },{kind,theme,width});
    const dialog=card.locator('.schedule-overlay .schedule-dialog'),overlay=card.locator('.schedule-overlay');
    const open=async(expand=true)=>{
      if(kind==='saved'){
        await card.locator('[data-action="zones"]').click();
        await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
        await card.locator('#planning-panel-zones [data-do="saved-zones"]').click();
        await card.locator(`[data-saved-zone-menu="${id}"]`).click();await card.locator(`[data-saved-zone-edit="${id}"]`).click();
      }else{
        await card.locator('[data-action="schedules"]').click();
        await card.locator(`[data-schedule-menu="${id}"]`).click();await card.locator(`[data-schedule-edit="${id}"]`).click();
      }
      await dialog.waitFor();
      if(kind==='zone' || kind==='saved')await dialog.locator('[data-schedule-zone] .area').waitFor({state:'visible'});
      else if(expand)await dialog.locator('[data-schedule-room-action="expand"][data-schedule-room="10"]').click();
    };
    await open();
    // Text input updates values in place; the next HA render must also retain
    // the map when it reconciles the newly edited form markup.
    if(kind!=='native')await dialog.locator('[data-schedule-name]').fill('Edited scroll regression');
    const zone=kind==='zone' || kind==='saved';
    if(zone)await dialog.locator('[data-schedule-zone] #zone-water').focus();
    else await dialog.locator('[data-schedule-day="mon"]').focus();
    // Slow image responses expose a remounted editor's temporary loss of height.
    await page.route('**/map-ground.png?*',async route=>{
      await new Promise(resolve=>setTimeout(resolve,200));await route.continue();
    });
    const before=await overlay.evaluate(el=>{
      el.scrollTop=el.scrollHeight;
      window.scrollDialogOwner=demo.card.scheduleDialog;
      window.scrollZoneEditor=el.querySelector('[data-schedule-zone]');
      window.scrollFocused=scrollZoneEditor?.shadowRoot.activeElement ?? demo.card.shadowRoot.activeElement;
      const button=el.querySelector('[data-schedule-action="confirm"]'),box=button.getBoundingClientRect();
      return {top:el.scrollTop,saveY:box.y,saveX:box.x,saveWidth:box.width,saveHeight:box.height};
    });
    assert.ok(before.top>100,`${kind}/${theme}/${width}: the regression needs a scrolled dialog`);
    await page.evaluate(()=>{
      // Several consecutive HA updates also exercise pending frame restoration.
      for(let index=0;index<4;index++){
        demo.orders[0].enabled=!demo.orders[0].enabled;demo.updateSchedules();demo.card.hass={...demo.hass};
      }
    });
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.ok(Math.abs(await overlay.evaluate(el=>el.scrollTop)-before.top)<1,`${kind}/${theme}/${width}: HA updates retain scroll before image loading completes`);
    if(zone){
      assert.equal(await dialog.locator('[data-schedule-zone]').evaluate(el=>el===scrollZoneEditor),true,'telemetry keeps the calibrated editor mounted');
      assert.equal(await dialog.locator('[data-schedule-zone]').evaluate(el=>el.shadowRoot.activeElement===scrollFocused),true,'nested editor focus survives telemetry');
    }else assert.equal(await page.evaluate(()=>demo.card.shadowRoot.activeElement?.dataset.focus),await page.evaluate(()=>scrollFocused.dataset.focus));
    const button=dialog.locator('[data-schedule-action="confirm"]'),after=await button.boundingBox();
    assert.ok(Math.abs(after.y-before.saveY)<1,'Save stays at the same screen position');
    assert.equal(await button.isEnabled(),true);
    const writes=await page.evaluate(()=>({posts:demo.apiCalls.filter(call=>call.method==='POST').length,services:demo.calls.length}));
    // Keep a mouse press active through another HA update, then release at the
    // original coordinates. Replacing the button here would swallow the click.
    await page.mouse.move(before.saveX+before.saveWidth/2,before.saveY+before.saveHeight/2);await page.mouse.down();
    await page.evaluate(()=>{demo.orders[0].enabled=!demo.orders[0].enabled;demo.updateSchedules();demo.card.hass={...demo.hass};});
    await page.mouse.up();
    await dialog.waitFor({state:'detached'});await page.waitForFunction(()=>!demo.card.scheduleSending);
    assert.equal(await page.evaluate(()=>demo.card.error || !!demo.card._scheduleUnconfirmed),false);
    const saved=await page.evaluate(()=>({posts:demo.apiCalls.filter(call=>call.method==='POST').length,services:demo.calls.length}));
    assert.equal((saved.posts-writes.posts)+(saved.services-writes.services),1,'the stationary Save click submits exactly once');
    if(kind!=='native')assert.equal(await page.evaluate(({kind,id})=>(kind==='saved'?demo.scripts:demo.automations).get(id).alias,{kind,id}),'Edited scroll regression');
    if(kind==='saved')await card.locator('[data-saved-zone-close]').click();
    await open(false);
    assert.equal(await overlay.evaluate(el=>el.scrollTop),0,`${kind}/${theme}/${width}: a newly opened dialog starts at the top`);
    assert.deepEqual(errors,[]);await page.close();
  }
  console.log('Schedule dialog scrolling passed: native/HA rooms, HA zones and saved zones retain scroll, Save position and nested editor focus across HA update bursts (Modern/Classic, 320/900 px).');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
