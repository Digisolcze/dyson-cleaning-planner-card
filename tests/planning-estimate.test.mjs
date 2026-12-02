import test from 'node:test';
import assert from 'node:assert/strict';
import { spotScrubAdapter as adapter } from '../src/adapters/spot-scrub.js';
import { batchFixture } from './fixture.mjs';
function setup() {
  const f = batchFixture();
  f.hass.states[f.entity].attributes.map_id = '123';
  f.hass.states[f.camera].attributes.room_areas = {map_id:'123',unit:'m\u00b2',rooms:{'10':4.6,'11':8.8}};
  const model = adapter.discover(f.hass,f.registry,f.config);
  return {...f,model,selected:model.rooms.slice(0,2).map(r=>r.entity),draft:{}};
}
test('estimate sums original areas before rounding and uses draft modes',()=>{
  const f=setup(); assert.equal(adapter.planningEstimate(f),17);
  for(const mode of ['Mop','Vacuum and Mop']) {
    f.draft={'10':{cleaning_mode:mode},'11':{cleaning_mode:mode}};
    assert.equal(adapter.planningEstimate(f),17);
  }
  f.selected=f.selected.slice(0,1); assert.equal(adapter.planningEstimate(f),7);
});
test('unverified combinations and empty selection do not invent durations',()=>{
  for(const draft of [{'10':{mop_repetitions:'Two Passes'}},{'10':{cleaning_mode:'Room settings'}},{'10':{cleaning_mode:'unknown'}}]) {
    assert.equal(adapter.planningEstimate({...setup(),draft}),null);
  }
  assert.equal(adapter.planningEstimate({...setup(),selected:[]}),null);
});
test('missing, malformed and stale areas are rejected',()=>{
  for(const value of [undefined,null,0,-1,'4.6',Infinity,NaN]) {
    const f=setup();f.hass.states[f.camera].attributes.room_areas.rooms['10']=value;
    assert.equal(adapter.planningEstimate(f),null);
  }
  const f=setup(); f.hass.states[f.camera].attributes.room_areas.map_id='old';
  assert.equal(adapter.planningEstimate(f),null);
});
test('foreign cameras and stale room contexts cannot supply an estimate',()=>{
  const f=setup();f.registry.find(e=>e.entity_id===f.camera).device_id='other';
  assert.equal(adapter.planningEstimate(f),null);
  const g=setup();g.hass.states[g.entity].attributes.map_id='456';
  g.hass.states[g.camera].attributes.room_areas.map_id='456';
  assert.equal(adapter.planningEstimate(g),null);
});

test('sequential mode doubles the rounded whole-plan estimate minus two minutes',()=>{
  const f=setup();
  f.draft={'10':{cleaning_mode:'Vacuum then Mop'},'11':{cleaning_mode:'Vacuum then Mop'}};
  assert.equal(adapter.planningEstimate(f),32);
  f.selected=f.selected.slice(0,1);
  assert.equal(adapter.planningEstimate(f),12);
  for(const [area,minutes] of [[16.4,40],[24.3,58],[0.6,2]]) {
    f.hass.states[f.camera].attributes.room_areas.rooms['10']=area;
    assert.equal(adapter.planningEstimate(f),minutes);
  }
  f.draft['10'].mop_repetitions='Two Passes';
  assert.equal(adapter.planningEstimate(f),null);
});
test('sequential mode also reads confirmed room settings',()=>{
  const f=setup();
  for(const room of f.model.rooms) room.settings.cleaning_mode.value='Vacuum then Mop';
  assert.equal(adapter.planningEstimate(f),32);
});

test('mixed single-phase modes share one overhead and keep the area-based estimate',()=>{
  const f=setup();
  for(const first of ['Vacuum','Mop','Vacuum and Mop']) {
    for(const second of ['Vacuum','Mop','Vacuum and Mop']) {
      f.draft={'10':{cleaning_mode:first},'11':{cleaning_mode:second}};
      assert.equal(adapter.planningEstimate(f),17);
    }
  }
});
test('mixed sequential plans weight only sequential rooms and are order independent',()=>{
  const f=setup();
  f.hass.states[f.camera].attributes.room_areas.rooms={'10':5,'11':8};
  f.model.rooms[1].settings.cleaning_mode.value='Vacuum then Mop';
  assert.equal(adapter.planningEstimate(f),26);
  f.selected.reverse();
  assert.equal(adapter.planningEstimate(f),26);
  f.draft={'11':{cleaning_mode:'Mop'}};
  assert.equal(adapter.planningEstimate(f),17);
  f.draft={'10':{cleaning_mode:'Vacuum then Mop'},'11':{cleaning_mode:'Mop'}};
  assert.equal(adapter.planningEstimate(f),23);
});
