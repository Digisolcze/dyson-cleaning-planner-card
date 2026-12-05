import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {previewServer} from '../scripts/preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const server=previewServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  await mkdir('artifacts/pr55-review',{recursive:true});
  for(const theme of ['modern','classic'])for(const width of [320,900]){
    const page=await browser.newPage({viewport:{width,height:1100}}),errors=[];
    page.on('pageerror',error=>errors.push(error.stack));page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const card=page.locator('#card');await card.locator('.room').first().waitFor();
    await page.evaluate(({theme,width})=>{document.querySelector('.preview-stage').style.setProperty('--preview-width',`${width}px`);demo.card.setConfig({...demo.card.config,theme,language:'en'});},{theme,width});
    await card.locator('[data-action="zones"]').click();
    const zone=card.locator('#planning-panel-zones'),folder=zone.locator('[data-do="saved-zones"]'),library=card.locator('.saved-zones-overlay');
    await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
    const id=await page.evaluate(async()=>{
      const {haZoneScript}=await import('/src/ha-zone-scripts.js'),id='dyson_planner_zone_'+'f'.repeat(32);
      const zone=demo.card.shadowRoot.querySelector('#planning-panel-zones');
      window.reviewSavedPlan={...zone.scheduleZonePlan(),vacuum:demo.entity,name:'Review zone',
        settings:{clean_type:'vacuumAndMop',cleaning_strategy:'quiet',water_level:'high',mop_passes:2,dry_passes:1}};
      await demo.hass.callApi('POST',`config/script/config/${id}`,haZoneScript(id,reviewSavedPlan));return id;
    });
    const row=library.locator(`[data-saved-zone-id="${id}"]`);
    await folder.click();await row.waitFor();assert.equal(await card.locator('.planner-content').evaluate(el=>el.inert),true);
    await row.locator('[data-saved-zone-menu]').click();
    await page.evaluate(()=>demo.setScenario('vacuuming','room'));
    await card.locator('.session-footer').waitFor();assert.equal(await library.count(),0);
    assert.equal(await page.evaluate(()=>demo.card.savedZonesOpen),false);assert.equal(await page.evaluate(()=>demo.card.savedZoneMenu),null);
    assert.equal(await card.locator('.planner-content').evaluate(el=>el.inert),false,'hidden library state must not disable session controls');
    await card.locator('[data-control="pause"]').click();await page.waitForFunction(()=>demo.hass.states[demo.entity].state==='paused' && !demo.card.controlBusy);
    await card.locator('[data-control="return_to_base"]').click();await page.waitForFunction(()=>demo.hass.states[demo.entity].state==='returning' && !demo.card.controlBusy);
    assert.equal(await page.evaluate(()=>demo.calls.filter(call=>call.service==='pause').length),1);
    assert.equal(await page.evaluate(()=>demo.calls.filter(call=>call.service==='return_to_base').length),1);
    await card.screenshot({path:`artifacts/pr55-review/session-${theme}-${width}.png`});
    await page.evaluate(()=>{demo.setScenario('ready');demo.card.clearPendingStart();demo.card.clearSessionEnd();demo.card.sessionObserved=false;demo.card.update();});
    await folder.waitFor();await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
    assert.equal(await library.count(),0,'the library stays closed after the external session ends');
    if(theme==='modern' && width===320){
      await folder.click();await row.waitFor();await page.waitForFunction(()=>!demo.card._savedRead);
      await page.evaluate(id=>{
        const api=demo.hass.callApi;window.reviewScriptApi=api;window.reviewReadHeld=false;
        demo.hass.callApi=async(method,path,...args)=>{
          if(!reviewReadHeld && method==='GET' && path===`config/script/config/${id}`){reviewReadHeld=true;await new Promise(resolve=>{window.releaseReviewRead=resolve;});}
          return api(method,path,...args);
        };
        demo.card.hass={...demo.hass};window.reviewLoadFunction=demo.card.loadSavedZone;
        demo.card.loadSavedZone=function(...args){window.reviewLoadResult=reviewLoadFunction.apply(this,args);return reviewLoadResult;};
      },id);
      await row.locator('[data-saved-zone-load]').click();await page.waitForFunction(()=>reviewReadHeld);
      await page.evaluate(()=>demo.setScenario('vacuuming','room'));await card.locator('.session-footer').waitFor();
      assert.equal(await page.evaluate(()=>demo.card.savedZoneLoading),null);
      await page.evaluate(()=>{demo.setScenario('ready');demo.card.clearPendingStart();demo.card.clearSessionEnd();demo.card.sessionObserved=false;demo.card.update();});
      await folder.waitFor();await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
      const beforeLateReply=await zone.evaluate(el=>el.scheduleZonePlan());
      await page.evaluate(async()=>{demo.hass.callApi=reviewScriptApi;releaseReviewRead();await reviewLoadResult;demo.card.loadSavedZone=reviewLoadFunction;demo.card.hass={...demo.hass};});
      await page.waitForFunction(()=>!demo.card.savedZoneLoading);
      assert.deepEqual(await zone.evaluate(el=>el.scheduleZonePlan()),beforeLateReply,'a cancelled library load cannot overwrite the draft after an external session');
    }
    const currentDraft=await zone.evaluate(el=>({mode:el.mode,strategy:el.strategy,water:el.water,passes:el.passes,rect:[...el.rect]}));
    const stored=await page.evaluate(id=>JSON.stringify(demo.scripts.get(id)),id),calls=await page.evaluate(()=>demo.calls.length);
    const waterOptions=async available=>page.evaluate(available=>{
      window.reviewWaterOptions??=Object.fromEntries(demo.card.model.rooms.map(room=>room.settings.water_level?.entity).filter(Boolean)
        .map(entity=>[entity,[...demo.hass.states[entity].attributes.options]]));
      for(const [entity,options] of Object.entries(reviewWaterOptions))demo.hass.states[entity].attributes.options=available?[...options]:options.filter(option=>option!=='High');
      demo.card.hass={...demo.hass};
    },available);
    await waterOptions(false);await folder.click();await row.waitFor();await row.locator('[data-saved-zone-load]').click();
    await page.waitForFunction(()=>!demo.card.savedZoneLoading);
    await library.locator('[role="status"]').filter({hasText:'cleaning settings are unavailable'}).waitFor();
    assert.deepEqual(await zone.evaluate(el=>({mode:el.mode,strategy:el.strategy,water:el.water,passes:el.passes,rect:[...el.rect]})),currentDraft,
      'an unavailable saved value rejects loading without changing the existing draft');
    assert.equal(await card.locator('.planner-content').evaluate(el=>el.inert),true,'the visible error dialog still protects the planner');
    await card.screenshot({path:`artifacts/pr55-review/unavailable-${theme}-${width}.png`});
    await waterOptions(true);await row.locator('[data-saved-zone-load]').click();await library.waitFor({state:'detached'});
    await page.waitForFunction(()=>!demo.card.savedZoneLoading);await page.waitForFunction(()=>demo.card.shadowRoot.querySelector('#planning-panel-zones')?.exportReady());
    assert.deepEqual(await zone.evaluate(el=>el.scheduleZonePlan().settings),await page.evaluate(()=>reviewSavedPlan.settings));
    assert.equal(await zone.evaluate(el=>el.preserveSettings),true);
    // A later capability update also must not silently replace imported values.
    await waterOptions(false);assert.equal(await zone.evaluate(el=>el.water),'high');assert.equal(await zone.locator('[data-do="start"]').isDisabled(),true);
    await card.locator('[data-action="rooms"]').click();await card.locator('[data-action="zones"]').click();await zone.locator('.area').waitFor({state:'visible'});
    assert.equal(await zone.evaluate(el=>el.water),'high','the imported value survives a planning-tab remount');
    assert.equal(await zone.locator('[data-do="start"]').isDisabled(),true);
    await waterOptions(true);assert.equal(await zone.locator('[data-do="start"]').isEnabled(),true);
    // Change capabilities while a saved zone is awaiting its verified image.
    let holdCamera;
    const cameraHeld=new Promise(resolve=>{holdCamera=resolve;});
    const zoneImage=url=>url.searchParams.has('_zone');
    await page.route(zoneImage,route=>{holdCamera(route);});
    await folder.click();await row.waitFor();await row.locator('[data-saved-zone-load]').click();
    let cameraTimer;
    const cameraRoute=await Promise.race([cameraHeld,new Promise((_,reject)=>{cameraTimer=setTimeout(()=>reject(new Error('Saved-zone camera request was not observed')),15000);})]);
    clearTimeout(cameraTimer);await waterOptions(false);await cameraRoute.continue();await page.unroute(zoneImage);
    await page.waitForFunction(()=>!demo.card.savedZoneLoading);assert.equal(await zone.evaluate(el=>el.water),'high');
    assert.equal(await zone.locator('[data-do="start"]').isDisabled(),true);
    await card.locator('.header-notice').filter({hasText:'cleaning settings are unavailable'}).waitFor();
    assert.equal(await page.evaluate(id=>JSON.stringify(demo.scripts.get(id)),id),stored,'failed loads never rewrite the saved script');
    assert.equal(await page.evaluate(()=>demo.calls.length),calls,'loading and failure recovery never dispatch cleaning');
    await zone.locator('[data-do="settings"]').click();
    const replacement=await zone.evaluate(el=>el.capabilities.water.options.findIndex(([,value])=>value==='low'));
    await zone.locator(`[data-water="${replacement}"]`).click();await zone.locator('[data-do="close-settings"]').click();
    assert.equal(await zone.evaluate(el=>el.water),'low');assert.equal(await zone.locator('[data-do="start"]').isEnabled(),true,'an explicit replacement restores readiness');
    await waterOptions(true);assert.equal(await zone.locator('[data-do="start"]').isEnabled(),true);
    await folder.click();await row.waitFor();await library.locator('[data-saved-zone-close]').click();
    assert.equal(await card.locator('.planner-content').evaluate(el=>el.inert),false);
    assert.deepEqual(errors,[]);await page.close();
  }
  console.log('PR #55 browser regressions passed: Modern/Classic at 320/900 px, external session Pause/Home, modal state, unavailable saved options, exact supported values, delayed camera capability loss, tab persistence and recovery.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
