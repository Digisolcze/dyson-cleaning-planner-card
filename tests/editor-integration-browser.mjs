import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {previewServer} from '../scripts/preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const server=previewServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const assignmentKeys=['mode_entity','start_entity','room_entities','camera_entity'];
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
  for(const adapter of ['dyson_spot_scrub','hass_dyson','ha_rooms'])for(const theme of ['modern','classic'])for(const width of [320,900]){
    const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];
    page.on('pageerror',error=>errors.push(error.stack));page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('#card .room').first().waitFor();
    await page.evaluate(async({adapter,theme,width})=>{
      const {createDemoProfile}=await import('/preview/simulation.js');
      window.integrationProfile=createDemoProfile(adapter);
      const mount=document.body.appendChild(document.createElement('div'));mount.style.width=`${width}px`;
      window.integrationEditor=document.createElement('dyson-cleaning-planner-card-editor');integrationEditor.id='integration-editor';
      integrationEditor.setConfig({...integrationProfile.config,integration:'auto',theme,language:'en'});
      integrationEditor.hass=integrationProfile.hass;mount.append(integrationEditor);
      window.integrationChanges=[];integrationEditor.addEventListener('config-changed',event=>integrationChanges.push(structuredClone(event.detail.config)));
    },{adapter,theme,width});
    const editor=page.locator('#integration-editor');
    await page.waitForFunction(()=>integrationEditor._registryLoaded);
    const baseline=await page.evaluate(()=>{
      const rooms=integrationEditor.model.rooms,keys=rooms.map(room=>room.key??room.entity);
      const camera=integrationEditor.adapter.cameraEntries(integrationEditor.registry,integrationProfile.entity)[0]?.entity_id??'camera.manual_map';
      window.integrationBaseline={...integrationEditor.config,
        mode_entity:integrationProfile.mode??'select.manual_mode',start_entity:integrationProfile.start??'button.manual_start',
        room_entities:{[rooms[0].name]:keys[0].startsWith('area:')?'switch.manual_kitchen':keys[0]},camera_entity:camera,
        room_order:[...keys].reverse(),excluded_rooms:[keys[0]],
        excluded_maps:['456'],map_order:['456','123'],map_rotations:{'123':90,'456':180},
        room_colors:{'custom-room':'#123456'},camera_rotation:270,title:'Keep all mappings'};
      integrationEditor.setConfig(integrationBaseline);return integrationBaseline;
    });
    const roomRows=await editor.locator('[data-include]').evaluateAll(nodes=>nodes.map(node=>({key:node.dataset.include,checked:node.checked})));
    const select=editor.locator('[data-key="integration"]');
    for(const choice of [adapter,'auto',adapter,'auto']){
      const count=await page.evaluate(()=>integrationChanges.length);
      await select.selectOption(choice);
      assert.equal(await page.evaluate(()=>integrationChanges.length),count+1);
      assert.deepEqual(await page.evaluate(()=>integrationChanges.at(-1)),{...baseline,integration:choice},`${adapter}: equivalent choices retain the full emitted config`);
      assert.deepEqual(await editor.locator('[data-include]').evaluateAll(nodes=>nodes.map(node=>({key:node.dataset.include,checked:node.checked}))),roomRows);
    }
    await editor.locator('[data-key="entity"]').dispatchEvent('change');
    assert.deepEqual(await page.evaluate(()=>integrationChanges.at(-1)),baseline,'selecting the current robot is non-destructive');

    await page.evaluate(()=>{
      const state=integrationProfile.hass.states[integrationProfile.entity];
      window.integrationOriginalFeatures=state.attributes.supported_features;
      state.state='unavailable';
      if(integrationEditor.adapter.id==='ha_rooms')delete state.attributes.supported_features;
      integrationEditor.hass={...integrationProfile.hass};
    });
    for(const choice of [adapter,'auto']){
      await select.selectOption(choice);
      assert.deepEqual(await page.evaluate(()=>integrationChanges.at(-1)),{...baseline,integration:choice},'offline metadata still identifies an equivalent adapter');
      assert.equal(await editor.locator('[data-key="entity"]').inputValue(),baseline.entity,'the configured robot remains visible even without live CLEAN_AREA metadata');
    }

    const second=await page.evaluate(async()=>{
      const f=integrationProfile,entity='vacuum.second_editor_robot';
      f.hass.states[f.entity].state='docked';
      f.hass.states[f.entity].attributes.supported_features=integrationOriginalFeatures;
      const original=f.registry.find(row=>row.entity_id===f.entity);
      const entry={...structuredClone(original),entity_id:entity,unique_id:`SECOND_${original.unique_id}`,device_id:'second-editor-device'};
      f.registry.push(entry);f.hass.entities={...f.hass.entities,[entity]:entry};
      f.hass.states[entity]=structuredClone(f.hass.states[f.entity]);
      integrationEditor.hass={...f.hass};await integrationEditor.loadRegistry();return entity;
    });
    await editor.locator('[data-key="entity"]').selectOption(second);
    const expected={...baseline,entity:second,excluded_rooms:[],room_order:[],excluded_maps:[],map_order:[],map_rotations:{}};
    for(const key of assignmentKeys)delete expected[key];
    assert.deepEqual(await page.evaluate(()=>integrationChanges.at(-1)),expected,'a different robot clears its old mappings and map preferences');

    if(adapter==='dyson_spot_scrub'){
      await page.evaluate(()=>{
        integrationProfile.hass.states[integrationProfile.entity].attributes.supported_features|=16384;
        integrationEditor.hass={...integrationProfile.hass};integrationEditor.setConfig(integrationBaseline);
      });
      await select.selectOption('ha_rooms');
      const changed={...baseline,integration:'ha_rooms',excluded_rooms:[],room_order:[]};
      for(const key of assignmentKeys)delete changed[key];
      assert.deepEqual(await page.evaluate(()=>integrationChanges.at(-1)),changed,'a real adapter change on the same robot still resets incompatible mappings');
    }
    assert.equal(await page.evaluate(()=>integrationProfile.calls.length),0,'editor selection never sends a robot command');
    assert.deepEqual(errors,[]);await page.close();
  }
  console.log('Editor integration browser checks passed: equivalent auto/explicit choices, room order/exclusions, manual mappings, offline identity without CLEAN_AREA metadata, visible robot selection and actual robot/adapter resets (three adapters, Modern/Classic, 320/900 px).');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
