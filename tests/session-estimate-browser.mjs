import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { previewServer } from '../scripts/preview.mjs';
const { chromium }=createRequire(import.meta.url)('playwright');
const server=previewServer();
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try {
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  const page=await browser.newPage({viewport:{width:482,height:1100}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const card=page.locator('#card');
  await card.locator('.room').first().waitFor();
  await page.evaluate(()=>{
    const c=demo.card;
    c.config.language='en';c.config.theme='modern';c.setAttribute('data-theme','modern');
    const rooms=c.model.rooms.slice(0,2);
    demo.hass.states[c.model.cameraEntity].attributes.room_areas={map_id:String(c.adapter.mapId(demo.hass,c.config.entity)),unit:'m\u00b2',rooms:Object.fromEntries(rooms.map((r,i)=>[r.roomId,[4.6,8.8][i]]))};
    c.selected=rooms.map(r=>r.key??r.entity);
    c.settingDraft=Object.fromEntries(rooms.map(r=>[r.roomId,{cleaning_mode:'Vacuum',mop_repetitions:'One Pass'}]));
    c.updateDirty();c.render();
  });
  await card.locator('[data-action=start]').click();
  await page.waitForFunction(()=>!demo.card.busy);
  assert.equal(await card.locator('.cleaning-estimate').isVisible(),true);
  assert.equal(await page.evaluate(()=>demo.card._cleaningEstimate.totalMs),17*60000);
  const setState=async state=>page.evaluate(state=>{
    const v=demo.hass.states[demo.entity];v.state=state;v.last_changed=new Date().toISOString();
    v.attributes.ready_to_start=['docked','idle'].includes(state);v.attributes.dock_state='IDLE';
    demo.card.hass={...demo.hass};
  },state);
  await setState('cleaning');
  const elapsed=await page.evaluate(()=>demo.card._cleaningEstimate.elapsedMs);
  await page.waitForTimeout(1150);
  assert.ok(await page.evaluate(()=>demo.card._cleaningEstimate.elapsedMs)>elapsed);
  await setState('paused');
  const paused=await page.evaluate(()=>demo.card._cleaningEstimate.elapsedMs);
  await page.waitForTimeout(1150);
  assert.equal(await page.evaluate(()=>demo.card._cleaningEstimate.elapsedMs),paused);
  await setState('cleaning');
  await page.waitForTimeout(1150);
  assert.ok(await page.evaluate(()=>demo.card._cleaningEstimate.elapsedMs)>paused);
  for(const width of [375,482,900]) for(const language of ['en','de','nl','fr']) {
    await page.setViewportSize({width,height:1100});
    await page.evaluate(language=>{demo.card.config.language=language;demo.card.render();},language);
    await page.waitForTimeout(150);
    const layout=await card.locator('.session').evaluate(el=>{
      const chips=el.querySelector('.requested').getBoundingClientRect();
      const timer=el.querySelector('.cleaning-estimate').getBoundingClientRect();
      const map=el.nextElementSibling.getBoundingClientRect();
      return {fit:el.scrollWidth<=el.clientWidth+1,ordered:chips.bottom<=timer.top&&timer.bottom<=map.top+1};
    });
    assert.ok(layout.fit&&layout.ordered,`${width}/${language}: countdown layout`);
    const sizes=await page.evaluate(()=>{const el=demo.card.shadowRoot.querySelector('ha-card');const before=el.getBoundingClientRect().height;demo.card._cleaningEstimate.elapsedMs=demo.card._cleaningEstimate.totalMs+1000;demo.card.paintCleaningEstimate();return [before,el.getBoundingClientRect().height];});
    assert.equal(sizes[1],sizes[0],'overrun does not resize card');
    assert.equal(await card.locator('.cleaning-estimate-track').getAttribute('aria-valuenow'),'0');
    await page.evaluate(()=>{demo.card._cleaningEstimate.elapsedMs=60000;demo.card.paintCleaningEstimate();});
  }
  await page.setViewportSize({width:482,height:1100});
  await page.evaluate(()=>{demo.card.config.language='de';demo.card.render();demo.card.updateCleaningEstimate();});
  await mkdir(new URL('../artifacts/',import.meta.url),{recursive:true});
  await card.screenshot({path:fileURLToPath(new URL('../artifacts/session-estimate.png',import.meta.url))});
  // Recreate the card against the same HA snapshot, as on dashboard reload.
  const restored=await page.evaluate(()=>{
    const old=demo.card;old.updateCleaningEstimate();
    const elapsed=old._cleaningEstimate.elapsedMs;
    const next=document.createElement('dyson-cleaning-planner-card');next.id='card';
    next.registry=old.registry;next.devices=old.devices;next.setConfig(old.config);
    // Match HA startup: first a disconnected snapshot, then registry/state readiness.
    next.hass={...demo.hass,connected:false};
    const kept=sessionStorage.getItem(old._cleaningEstimateKey)!==null;
    if(!kept) throw new Error('startup deleted the saved countdown');
    old.replaceWith(next);demo.card=next;
    return {before:elapsed};
  });
  await page.evaluate(()=>{demo.card.hass={...demo.hass,connected:true};});
  await page.waitForFunction(()=>!!demo.card._cleaningEstimate);
  assert.ok(await page.evaluate(()=>demo.card._cleaningEstimate.elapsedMs)>=restored.before,'unchanged HA state restores countdown after delayed initialization');
  await page.evaluate(()=>{
    const v=demo.hass.states[demo.entity];v.state='docked';v.attributes.dock_state='WASHING_MOP';
    v.attributes.ready_to_start=false;v.last_changed=new Date().toISOString();demo.card.hass={...demo.hass};
  });
  const washing=await page.evaluate(()=>demo.card._cleaningEstimate.elapsedMs);
  await page.waitForTimeout(5500);
  assert.equal(await page.evaluate(()=>demo.card._cleaningEstimate?.elapsedMs),washing,'dock washing holds the estimate beyond the end grace period');
  await setState('cleaning');
  assert.equal(await card.locator('.cleaning-estimate').isVisible(),true);
  await setState('docked');
  await page.waitForTimeout(5500);
  assert.equal(await page.evaluate(()=>demo.card._cleaningEstimate),null);
  await setState('cleaning');
  assert.equal(await card.locator('.cleaning-estimate').isVisible(),false,'external clean has no old countdown');
  assert.deepEqual(errors,[]);
  console.log('Session countdown browser checks passed: start, ticking, pause/resume, layout, overrun, restore, end and external start.');
} finally { await browser?.close();await new Promise(r=>server.close(r)); }
