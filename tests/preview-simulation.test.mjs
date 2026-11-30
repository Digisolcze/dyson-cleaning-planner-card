import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createDemoProfile} from '../preview/simulation.js';
import {spotScrubAdapter} from '../src/adapters/spot-scrub.js';
import {hassDysonAdapter} from '../src/adapters/hass-dyson.js';
import {haRoomsAdapter} from '../src/adapters/ha-rooms.js';

test('preview map changes keep native-ID collisions, preferences and schedule plans separate',async()=>{
  const f=createDemoProfile('dyson_spot_scrub',{latency:0}),[a,b]=f.maps.map(m=>m.map_id);
  const discover=()=>spotScrubAdapter.discover(f.hass,f.registry,f.config);
  assert.equal(discover().rooms.length,5);
  assert.equal(spotScrubAdapter.scheduleState(f.hass,f.registry,f.entity).schedules.length,2);
  await f.hass.callService('dyson_spot_scrub','save_room_settings',{room_settings:{'10':{cleaning_mode:'Mop'}}});
  f.setMap(b);
  assert.deepEqual(discover().rooms.map(r=>r.name),['Büro']);
  assert.equal(spotScrubAdapter.scheduleState(f.hass,f.registry,f.entity).schedules.length,1);
  assert.equal(f.hass.states[f.bFields[0]].state,'Vacuum');
  await f.hass.callService('dyson_spot_scrub','save_room_settings',{room_settings:{'10':{cleaning_mode:'Vacuum then Mop'}}});
  await assert.rejects(f.hass.callService('dyson_spot_scrub','set_schedule',{schedule_id:101,enabled:false}),/map first/);
  f.setMap(a);
  assert.equal(f.hass.states[f.fields['10'].cleaning_mode].state,'Mop');
  assert.equal(spotScrubAdapter.scheduleState(f.hass,f.registry,f.entity).schedules.length,2);
  f.setMap(b);assert.equal(f.hass.states[f.bFields[0]].state,'Vacuum then Mop');
});

test('preview schedule edits round-trip without overwriting general room preferences',async()=>{
  const f=createDemoProfile('dyson_spot_scrub',{latency:0});
  await f.hass.callService('dyson_spot_scrub','set_schedule',{time:'09:15',days:['mon'],room_ids:['11','10'],room_settings:{'11':{cleaning_mode:'Mop'}}});
  const fresh=f.hass.states[f.scheduleSensor].attributes.schedules.find(o=>o.time==='09:15');
  assert.deepEqual(fresh.rooms,['Küche','Wohnzimmer']);assert.equal(fresh.room_settings['11'].cleaning_mode,'Mop');
  assert.equal(f.hass.states[f.fields['11'].cleaning_mode].state,'Vacuum');
  await f.hass.callService('dyson_spot_scrub','set_schedule',{schedule_id:fresh.schedule_id,enabled:false});
  assert.equal(f.hass.states[f.scheduleSensor].attributes.on,1);
  await f.hass.callService('dyson_spot_scrub','delete_schedule',{schedule_id:fresh.schedule_id});
  assert.equal(f.hass.states[f.scheduleSensor].state,'2');
});

test('preview situations restore offline entities and follow readiness and charging contracts',()=>{
  for(const [id,adapter] of [['dyson_spot_scrub',spotScrubAdapter],['hass_dyson',hassDysonAdapter]]) {
    const f=createDemoProfile(id,{latency:0});
    assert.equal(adapter.startBlockReason(f.hass,f.entity,f.registry),null);
    f.setScenario('vacuuming');assert.ok(adapter.startBlockReason(f.hass,f.entity,f.registry));
    assert.equal(f.hass.states[f.charging].state,'off');
    f.setScenario('offline');assert.ok(adapter.startBlockReason(f.hass,f.entity,f.registry));
    f.setScenario('ready');assert.equal(adapter.startBlockReason(f.hass,f.entity,f.registry),null);
    assert.equal(f.hass.states[f.charging].state,'on');
    assert.ok(adapter.discover(f.hass,f.registry,f.config).rooms.every(r=>r.available));
  }
});

test('preview pending actions cannot revive an offline robot or write onto a changed map',async()=>{
  const f=createDemoProfile('dyson_spot_scrub',{latency:10});
  const start=f.hass.callService('dyson_spot_scrub','start_rooms_with_settings',{room_ids:['10'],room_settings:{}});
  f.setScenario('offline');await assert.rejects(start,/offline/);assert.equal(f.scenario,'offline');
  f.setScenario('ready');
  const save=f.hass.callService('dyson_spot_scrub','save_room_settings',{room_settings:{'10':{cleaning_mode:'Mop'}}});
  f.setMap(f.maps[1].map_id);await assert.rejects(save,/map changed/);
  assert.equal(f.hass.states[f.bFields[0]].state,'Vacuum');
});

test('hass-dyson preview keeps passive maps and its actual schedule limitations',async()=>{
  const f=createDemoProfile('hass_dyson',{latency:0}),[a,b]=f.maps.map(m=>m.map_id);
  assert.equal(hassDysonAdapter.mapSelectionState(f.hass,f.registry,f.entity).readOnly,true);
  assert.deepEqual(hassDysonAdapter.discover(f.hass,f.registry,f.config).rooms.map(r=>r.name),['Wohnzimmer','Schlafzimmer']);
  f.setMap(b);
  assert.deepEqual(hassDysonAdapter.discover(f.hass,f.registry,f.config).rooms.map(r=>r.name),['Essbereich']);
  const schedule=hassDysonAdapter.scheduleState(f.hass,f.registry,f.entity);
  assert.equal(schedule.roomSelectionKnown,false);assert.equal(schedule.createSupported,false);
  f.setMap(a);
  await f.hass.callService('hass_dyson','set_room_cleaning_modes',{room_modes:{'10':{wash_repetitions:2}}});
  assert.equal(f.hass.states[f.fields['10'].wash_repetitions].state,'2x');
});

test('generic HA preview uses real area/fan contracts without Dyson map controls',async()=>{
  const f=createDemoProfile('ha_rooms',{latency:0});
  assert.equal(haRoomsAdapter.discover(f.hass,f.registry,f.config).rooms.length,2);assert.equal(f.maps.length,0);
  await f.hass.callService('vacuum','set_fan_speed',{entity_id:f.entity,fan_speed:'Turbo'});
  await f.hass.callService('vacuum','clean_area',{entity_id:f.entity,cleaning_area_id:['kitchen']});
  assert.equal(f.hass.states[f.entity].attributes.fan_speed,'Turbo');assert.equal(f.scenario,'vacuuming');
  assert.equal(f.hass.states[f.charging].state,'off');
});

test('both bundled demo PNGs match their declared calibration and SHA-256',async()=>{
  const maps=JSON.parse(await readFile(new URL('../preview/maps.json',import.meta.url),'utf8'));
  for(const {image,calibration:c} of Object.values(maps)) {
    const bytes=await readFile(new URL(`../preview/${image}`,import.meta.url));
    assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    assert.equal(bytes.readUInt32BE(16),c.image_width);assert.equal(bytes.readUInt32BE(20),c.image_height);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),c.image_sha256);
  }
});

test('preview path colour options update live without actions and survive map/offline changes',()=>{
  const f=createDemoProfile('dyson_spot_scrub',{latency:0}), another=createDemoProfile('dyson_spot_scrub',{latency:0});
  const read=()=>spotScrubAdapter.cleaningPathColors(f.hass,f.entity,f.camera,f.registry);
  let notifications=0;f.onChange=()=>notifications++;
  f.setPathColor('VACUUMING','#AABBCC');
  assert.equal(read().VACUUMING,'#aabbcc');assert.equal(notifications,1);
  assert.equal(spotScrubAdapter.cleaningPathColors(another.hass,another.entity,another.camera,another.registry).VACUUMING,'#825fc8');
  f.setMap(f.maps[1].map_id);assert.equal(read().VACUUMING,'#aabbcc');
  f.setScenario('offline');f.setPathColor('MOPPING','#445566');f.setScenario('ready');
  assert.equal(read().MOPPING,'#445566');
  for(const [action,value]of [['unknown','#112233'],['VACUUMING','red'],['MOPPING','#fff']])assert.throws(()=>f.setPathColor(action,value),/Invalid demo path colour/);
  assert.deepEqual(f.calls,[]);
  for(const adapter of ['hass_dyson','ha_rooms'])assert.equal(createDemoProfile(adapter).setPathColor,undefined);
});
