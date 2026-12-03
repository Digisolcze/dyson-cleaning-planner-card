import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOM_COLORS, normalizeConfig, roomColorKey, resolveRoomColor } from '../src/shared.js';
import { spotScrubAdapter } from '../src/adapters/spot-scrub.js';
import { hassDysonAdapter } from '../src/adapters/hass-dyson.js';
import { haRoomsAdapter } from '../src/adapters/ha-rooms.js';
import { batchFixture } from './fixture.mjs';
import { hassDysonFixture } from './hass-dyson-fixture.mjs';
import { haRoomsFixture } from './ha-rooms-fixture.mjs';
import { schedulesFixture } from './schedules-fixture.mjs';
import { hassMapsFixture } from './hass-maps-fixture.mjs';

const base = { entity:'vacuum.robot' };
const room = { key:'switch.kitchen', name:'Kitchen', roomId:'12' };
const key = roomColorKey(base, room, '123');

test('existing cards default to the standard palette with independent empty preferences', () => {
  const first = normalizeConfig(base), second = normalizeConfig(base);
  assert.equal(first.room_color_mode, 'default');
  assert.deepEqual(first.room_colors, {});
  first.room_colors[key] = '#112233';
  assert.deepEqual(second.room_colors, {});
  assert.deepEqual(base, {entity:'vacuum.robot'});
});

test('colour normalization retains overrides in either mode without sharing the input map', () => {
  const colors = {[key]:'#A1B2C3'};
  for (const mode of ['default', 'custom']) {
    const config = normalizeConfig({...base,room_color_mode:mode,room_colors:colors,grid_options:{columns:12}});
    assert.equal(config.room_color_mode, mode);
    assert.deepEqual(config.room_colors, {[key]:'#a1b2c3'});
    assert.equal(config.grid_options.columns, 12);
    config.room_colors[key] = '#000000';
    assert.deepEqual(colors, {[key]:'#A1B2C3'});
  }
});

test('configuration rejects unsupported modes and non-hex or malformed colour maps', () => {
  for (const mode of ['auto','',null,false,0,{}]) {
    assert.throws(() => normalizeConfig({...base,room_color_mode:mode}), /room_color_mode/);
  }
  for (const colors of [null,[],new Date(),false,'#112233',{'':'#112233'},{'  ':'#112233'},
    ...['red','#abc','#11223344','112233','#12345g','#112233; color:red',' #112233',null,123,[]]
      .map(value => ({[key]:value}))]) {
    assert.throws(() => normalizeConfig({...base,room_colors:colors}), /room_colors/);
  }
  assert.deepEqual(normalizeConfig({...base,room_colors:{[key]:'#000000',other:'#ffffff'}}).room_colors,
    {[key]:'#000000',other:'#ffffff'});
});

test('standard resolution preserves each caller palette index and ignores stored overrides', () => {
  const config = normalizeConfig({...base,room_colors:{[key]:'#112233'}});
  for (let index = 0; index < 2 * ROOM_COLORS.length; index++) {
    assert.equal(resolveRoomColor(config,room,{index,mapId:'123'}), ROOM_COLORS[index % ROOM_COLORS.length]);
  }
  for (const index of [-1,0.5,NaN,Infinity,'2']) {
    assert.equal(resolveRoomColor(config,room,{index}), ROOM_COLORS[0]);
  }
  assert.equal(resolveRoomColor(undefined,room), ROOM_COLORS[0]);
});

test('custom colours are scoped to the robot, map and room rather than a display name or position', () => {
  const config = normalizeConfig({...base,room_color_mode:'custom',room_colors:{[key]:'#112233'}});
  const renamed = {...room,name:'Renamed kitchen',excluded:true};
  assert.equal(resolveRoomColor(config,renamed,{index:4,mapId:123}), '#112233');
  assert.equal(resolveRoomColor(config,{...room,mapId:'123'}), '#112233');
  assert.equal(resolveRoomColor(config,room,{index:1,mapId:'456'}), ROOM_COLORS[1]);
  assert.equal(resolveRoomColor(config,room,{index:1}), ROOM_COLORS[1]);
  assert.equal(resolveRoomColor({...config,entity:'vacuum.other'},room,{index:1,mapId:'123'}), ROOM_COLORS[1]);
  assert.equal(resolveRoomColor(config,{...room,key:'switch.hall'},{index:1,mapId:'123'}), ROOM_COLORS[1]);
  assert.equal(roomColorKey({...base,integration:'auto'},room,'123'),
    roomColorKey({...base,integration:'dyson_spot_scrub'},room,'123'));
});

test('room colour identities preserve opaque keys and tolerate missing room identities', () => {
  assert.notEqual(roomColorKey(base,{key:'a:b'},'c'), roomColorKey(base,{key:'b'},'c:a'));
  assert.equal(roomColorKey(base,{entity:'switch.kitchen'},123), key);
  assert.equal(roomColorKey(base,room), roomColorKey(base,room,null));
  assert.equal(roomColorKey(base,room,''), roomColorKey(base,room,null));
  for (const missing of [undefined,null,{}, {key:''}, {key:123}]) {
    assert.equal(roomColorKey(base,missing,'123'), '');
    assert.equal(resolveRoomColor({...base,room_color_mode:'custom'},missing,{index:2}), ROOM_COLORS[2]);
  }
  assert.equal(roomColorKey({},room,'123'), '');
  assert.equal(roomColorKey(base,room,{}), '');
});

test('switching modes and resetting one override leave the other room preferences intact', () => {
  const hall = {key:'area:hall'}, hallKey = roomColorKey(base,hall,'123');
  const original = normalizeConfig({...base,room_color_mode:'custom',room_colors:{[key]:'#112233',[hallKey]:'#445566'}});
  const standard = normalizeConfig({...original,room_color_mode:'default'});
  assert.equal(resolveRoomColor(standard,room,{mapId:'123'}), ROOM_COLORS[0]);
  const restored = normalizeConfig({...standard,room_color_mode:'custom'});
  assert.equal(resolveRoomColor(restored,room,{mapId:'123'}), '#112233');
  delete restored.room_colors[key];
  assert.equal(resolveRoomColor(restored,room,{index:2,mapId:'123'}), ROOM_COLORS[2]);
  assert.equal(resolveRoomColor(restored,hall,{mapId:'123'}), '#445566');
  assert.deepEqual(original.room_colors, {[key]:'#112233',[hallKey]:'#445566'});
});

test('resolution uses only valid own colour entries and falls back for an unmatched schedule room', () => {
  const config = {...base,room_color_mode:'custom',room_colors:Object.create({[key]:'#112233'})};
  assert.equal(resolveRoomColor(config,room,{index:3,mapId:'123'}), ROOM_COLORS[3]);
  for (const value of ['red','#fff','#112233;opacity:0',null,123]) {
    config.room_colors = {[key]:value};
    assert.equal(resolveRoomColor(config,room,{index:3,mapId:'123'}), ROOM_COLORS[3]);
  }
  config.room_colors = {[key]:'#AABBCC'};
  assert.equal(resolveRoomColor(config,room,{mapId:'123'}), '#aabbcc');
  assert.equal(resolveRoomColor(config,null,{index:17,mapId:'123'}), ROOM_COLORS[17 % ROOM_COLORS.length]);
});

test('discovered rooms from all adapters retain custom colours through reorder, exclusion and rename', () => {
  for (const [adapter,fixture] of [[spotScrubAdapter,batchFixture],[hassDysonAdapter,hassDysonFixture],[haRoomsAdapter,haRoomsFixture]]) {
    const f = fixture(), config = normalizeConfig(f.config);
    const mapId = adapter === haRoomsAdapter ? null : '123';
    const rooms = adapter.discover(f.hass,f.registry,config).rooms;
    const target = rooms[0], targetKey = roomColorKey(config,target,mapId);
    assert.ok(targetKey, adapter.id);
    const next = normalizeConfig({...config,room_color_mode:'custom',room_colors:{[targetKey]:'#314159'},
      room_order:rooms.map(row => row.key).reverse(),excluded_rooms:[target.key]});
    const reordered = adapter.discover(f.hass,f.registry,next).rooms;
    const moved = reordered.find(row => row.key === target.key);
    assert.equal(moved.excluded, true, adapter.id);
    assert.equal(resolveRoomColor(next,{...moved,name:'Renamed room'},{index:reordered.indexOf(moved),mapId}), '#314159', adapter.id);
    assert.equal(resolveRoomColor(next,reordered.find(row => row.key !== target.key),{index:2,mapId}), ROOM_COLORS[2], adapter.id);
    assert.deepEqual(f.calls, [], 'colour preferences never send robot commands');
  }
});

globalThis.HTMLElement = class {};
globalThis.window = {};
const colourElements = new Map();
globalThis.customElements = {get:name => colourElements.get(name),define:(name,value) => colourElements.set(name,value)};
await import('../src/card.js');
const ColourCard = colourElements.get('dyson-cleaning-planner-card');
function colourCard(f) {
  const card = Object.create(ColourCard.prototype);
  Object.assign(card,{config:normalizeConfig({...f.config,room_color_mode:'custom'}),registry:f.registry,_hass:f.hass});
  card.model = card.getModel();
  return card;
}
const chipColours = html => [...html.matchAll(/style="--room-color:([^"]+)"/g)].map(match => match[1]);

test('card/editor colour policy uses each adapter map identity and keeps overrides isolated', () => {
  for (const fixture of [batchFixture,hassDysonFixture,haRoomsFixture]) {
    const f = fixture();
    f.hass.states[f.entity].attributes.map_id = '123';
    const card = colourCard(f), target = card.model.rooms[0];
    const identity = card.colorKeyForRoom(target);
    card.config.room_colors[identity] = '#abcdef';
    assert.equal(card.colorForRoom(target,4),'#abcdef');
    assert.equal(card.colorForRoom(target,4,'456'),ROOM_COLORS[4]);
    assert.equal(card.colorForRoom(undefined,3),ROOM_COLORS[3]);
  }
});

test('schedule dots resolve hidden room overrides without requiring saved cleaning settings', () => {
  const f = batchFixture();
  f.hass.states[f.entity].attributes.map_id = '123';
  const card = colourCard(f), target = card.model.rooms[0];
  card.config.room_colors[card.colorKeyForRoom(target)] = '#112233';
  target.excluded = true;
  const schedule = {id:1,mapId:'123',rooms:[target.name],roomIds:[target.roomId]};
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,{roomSelectionKnown:true})),['#112233']);
  assert.equal(card.scheduleRoomChipsHtml(schedule,{roomSelectionKnown:false}).includes('schedule-room-chip'),false);
  assert.deepEqual(f.calls,[]);
});

test('schedule dots cannot match duplicate names or another map through the current room catalogue', () => {
  const f = batchFixture();
  f.hass.states[f.entity].attributes.map_id = '123';
  const card = colourCard(f), target = card.model.rooms[0];
  card.config.room_colors[card.colorKeyForRoom(target)] = '#112233';
  card.config.room_colors[card.colorKeyForRoom(target,'456')] = '#445566';
  const rank = [...target.name].reduce((sum,char) => sum + char.codePointAt(0),0);
  const fallback = ROOM_COLORS[rank % ROOM_COLORS.length];
  const schedule = {id:1,mapId:'456',rooms:[target.name],roomIds:[target.roomId]};
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,{roomSelectionKnown:true})),[fallback]);
  schedule.mapId = '123'; delete schedule.roomIds;
  card.model.rooms.push({...target,key:'switch.other',roomId:'99'});
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,{roomSelectionKnown:true})),[fallback]);
  schedule.roomIds = [target.roomId];
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,{roomSelectionKnown:true})),['#112233']);
});

test('hass-dyson schedule room chips distinguish selected, partial, empty and legacy metadata', () => {
  const f=schedulesFixture(), card=colourCard(f), raw=f.hass.states[f.sensor].attributes.schedules;
  Object.assign(raw[0],{rooms:['Kitchen'],room_ids:[12],room_selection_complete:true});
  const target=card.model.rooms.find(room=>room.roomId==='12');
  card.config.room_colors[card.colorKeyForRoom(target)]='#112233';
  const render=()=>{
    const state=card.getScheduleState();
    return state.schedules.map(schedule=>card.scheduleRoomChipsHtml(schedule,state));
  };
  let [selected,legacy]=render();
  assert.deepEqual(chipColours(selected),['#112233']);
  assert.match(selected,/>Kitchen</);
  assert.doesNotMatch(selected,/>Hall</);
  assert.match(legacy,/Selected rooms are not reported/);
  assert.equal(chipColours(legacy).length,0);
  raw[0].room_selection_complete=false;
  const partial=render()[0];
  assert.match(partial,/selected room list is incomplete/);
  assert.deepEqual(chipColours(partial),['#112233']);
  Object.assign(raw[0],{rooms:[],room_ids:[],room_selection_complete:true});
  assert.match(render()[0],/No rooms selected\./);
  raw[0].room_selection_complete=false;
  assert.match(render()[0],/selected room list is incomplete/);
  assert.doesNotMatch(render()[0],/No rooms selected/);
  Object.assign(raw[0],{rooms:['<Kitchen>'],room_ids:[99],room_selection_complete:true});
  assert.match(render()[0],/&lt;Kitchen&gt;/,'reported names are escaped, not replaced by current room names');
  assert.deepEqual(f.calls,[]);
});

test('hass-dyson schedules without map metadata never borrow colours from either current map', () => {
  const f=hassMapsFixture(), sensor='sensor.schedule_rooms';
  f.registry.push({entity_id:sensor,unique_id:'HD_jdm_schedules',platform:'hass_dyson',device_id:'hd-device'});
  f.hass.services.hass_dyson.set_robot_schedule={};
  f.hass.states[sensor]={state:'1',attributes:{in_sync:true,schedules:[{schedule_id:101,enabled:true,
    days:['mon'],time:'10:00',rooms:['Essbereich'],room_ids:[10],room_selection_complete:true}]}};
  const card=colourCard(f), state=card.getScheduleState(), schedule=state.schedules[0];
  for (const mapId of ['1784483068','1795665600']) {
    f.report(mapId);card.model=card.getModel();
    const room=card.model.rooms.find(room=>room.roomId==='10');
    card.config.room_colors[card.colorKeyForRoom(room)]='#112233';
    const html=card.scheduleRoomChipsHtml(schedule,state);
    assert.match(html,/>Essbereich</);
    assert.equal(schedule.mapId,null);
    assert.equal(schedule.roomMapKnown,false);
    assert.equal(chipColours(html).includes('#112233'),false);
  }
  assert.deepEqual(f.calls,[]);
});
