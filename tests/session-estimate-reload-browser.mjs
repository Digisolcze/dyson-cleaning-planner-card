import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { previewServer } from '../scripts/preview.mjs';
const { chromium }=createRequire(import.meta.url)('playwright');
const server=previewServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try {
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  for (const repetitions of ['One Pass','Two Passes']) {
  const page=await browser.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  // Keep the mock robot running across a FULL page reload. The normal preview
  // intentionally resets it to docked, unlike a real HA websocket snapshot.
  await page.route('**/preview/preview.js',async route=>{
    const response=await route.fetch();let body=await response.text();
    const marker='  card.setConfig({...f.config,...presentation,...overrides,entity:f.entity,integration:adapter});';
    assert.ok(body.includes(marker));
    body=body.replace(marker,`  const reloadState=JSON.parse(sessionStorage.getItem('test-cleaning-reload')||'null');
  if(reloadState) f.hass.states[f.entity]=reloadState;
${marker}`);
    await route.fulfill({response,body});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator('#card .room').first().waitFor();
  await page.evaluate(repetitions=>{
    const c=demo.card, room=c.model.rooms[0], second=c.model.rooms[1];
    demo.hass.states[c.model.cameraEntity].attributes.room_areas={map_id:String(c.adapter.mapId(demo.hass,c.config.entity)),unit:'m\u00b2',rooms:{[room.roomId]:4.6,[second.roomId]:7.8}};
    c.selected=[second.key??second.entity,room.key??room.entity];
    c.settingDraft=Object.fromEntries([room,second].map(r=>[r.roomId,{cleaning_mode:'Vacuum',mop_repetitions:repetitions}]));
    c.updateDirty();c.render();
  },repetitions);
  await page.locator('#card [data-action=start]').click();await page.waitForFunction(()=>!demo.card.busy);
  const before=await page.evaluate(()=>{
    const state=demo.hass.states[demo.entity];state.last_changed=new Date().toISOString();
    demo.card.hass={...demo.hass};demo.card.updateCleaningEstimate();
    sessionStorage.setItem('test-cleaning-reload',JSON.stringify(state));
    return demo.card._cleaningEstimate;
  });
  // HA may report disconnect before a hard reload tears down the old page.
  await page.evaluate(()=>{
    demo.card.hass={...demo.hass,connected:false};
    demo.card.updateCleaningEstimate();
  });
  const held=await page.evaluate(()=>JSON.parse(sessionStorage.getItem(demo.card._cleaningEstimateKey)));
  assert.equal(held.phase,'waiting');
  assert.equal(held.disconnected,true);
  const session=await page.context().newCDPSession(page);await session.send('Network.setCacheDisabled',{cacheDisabled:true});
  await page.reload({waitUntil:'networkidle'});
  await page.waitForFunction(()=>!!window.demo?.card?._cleaningEstimate);
  assert.equal(await page.locator('#card .cleaning-estimate').isVisible(),repetitions==='One Pass');
  const after=await page.evaluate(()=>demo.card._cleaningEstimate);
  assert.equal(after.totalMs,before.totalMs);
  assert.ok(after.elapsedMs>=before.elapsedMs);
  assert.ok(after.elapsedMs-held.elapsedMs<2000,'offline reload interval is not charged');
  assert.deepEqual(await page.locator('#card .requested li').allTextContents(),before.rooms.map(r=>r.name),'room names and selection order survive reload');
  await page.evaluate(()=>{
    const state=demo.hass.states[demo.entity];state.state='docked';state.attributes.dock_state='IDLE';
    state.last_changed=new Date().toISOString();demo.card.hass={...demo.hass};
  });
  await page.waitForFunction(()=>demo.card.requestedPlan===null && demo.card._cleaningEstimate===null);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem(demo.card._cleaningEstimateKey)),null,'end clears the saved request');
  await page.evaluate(()=>{
    const state=demo.hass.states[demo.entity];state.state='cleaning';state.last_changed=new Date().toISOString();
    demo.card.hass={...demo.hass};
  });
  assert.equal(await page.locator('#card .requested li').count(),0,'external start cannot inherit the previous chips');
  assert.deepEqual(errors,[]);
  await page.close();
  }
  console.log('Uncached disconnect/reload preserves ordered room chips with and without a countdown.');
} finally {await browser?.close();await new Promise(r=>server.close(r));}
