import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOM_COLORS, normalizeConfig, normalizeCleaningPathColors, resolveRoomColor, resolveRoomColors } from '../src/shared.js';
import { spotScrubAdapter } from '../src/adapters/spot-scrub.js';
import { dysonCleaningModeActions } from '../src/adapters/dyson-planning.js';
import { batchFixture } from './fixture.mjs';
import { hassDysonFixture } from './hass-dyson-fixture.mjs';
import { haRoomsFixture } from './ha-rooms-fixture.mjs';
import { spotSchedulesFixture } from './spot-schedules-fixture.mjs';

const palette = {VACUUMING:'#123456',MOPPING:'#abcde0',VACUUMING_AND_MOPPING:'#33bb77'};
function withPalette(f = batchFixture()) {
  f.hass.states[f.camera].attributes.cleaning_path_colors = structuredClone(palette);
  return f;
}

test('cleaning colour config remains valid without a capable integration and preserves custom preferences', () => {
  const config = normalizeConfig({entity:'vacuum.robot',room_color_mode:'cleaning_mode',room_colors:{saved:'#AABBCC'}});
  assert.equal(config.room_color_mode,'cleaning_mode');
  assert.deepEqual(config.room_colors,{saved:'#aabbcc'});
  assert.equal(resolveRoomColor(config,null,{index:2}),ROOM_COLORS[2]);
});

test('palette validation accepts only known own hex entries, with per-action fallback', () => {
  const raw = {...palette,MOPPING:'#not-css',VACUUMING:'#AABBCC',unknown:'#ffffff'};
  assert.deepEqual(normalizeCleaningPathColors(raw),{VACUUMING:'#aabbcc',VACUUMING_AND_MOPPING:'#33bb77'});
  assert.equal(raw.VACUUMING,'#AABBCC');
  for (const value of [undefined,null,[],false,'#123456',{},Object.create(palette),{VACUUMING:'#fff'},{MOPPING:'red'},{MOPPING:'#112233;opacity:0'}]) {
    assert.equal(normalizeCleaningPathColors(value),null);
  }
  const config = {room_color_mode:'cleaning_mode'};
  assert.equal(resolveRoomColor(config,null,{palette:raw,action:'VACUUMING',index:1}),'#aabbcc');
  assert.equal(resolveRoomColor(config,null,{palette:raw,action:'MOPPING',index:1}),ROOM_COLORS[1]);
  assert.equal(resolveRoomColor(config,null,{palette:raw,action:'unknown',index:1}),ROOM_COLORS[1]);
});

test('Spot+Scrub reads the idle camera palette independently of the current bumper colour', () => {
  const f = withPalette(), image = f.hass.states[f.camera];
  image.attributes.robot_bumper_color = '#eeeeee';
  const read = () => spotScrubAdapter.cleaningPathColors(f.hass,f.entity,f.camera,f.registry);
  assert.deepEqual(read(),palette);
  image.attributes.cleaning_path_colors.MOPPING = '#FEDCBA';
  assert.equal(read().MOPPING,'#fedcba');
  const result = read(); result.MOPPING = '#000000';
  assert.equal(read().MOPPING,'#fedcba');
  assert.equal(spotScrubAdapter.robotTelemetry(f.hass,f.entity,f.camera).bumperColor,'#eeeeee');
  assert.deepEqual(f.calls,[]);
});

test('palette discovery rejects unavailable, restored, disabled, foreign and incorrect-platform sources', () => {
  for (const modify of [
    f => {f.hass.connected=false;},
    f => {f.hass.states[f.camera].state='unavailable';},
    f => {f.hass.states[f.camera].state='unknown';},
    f => {f.hass.states[f.camera].attributes.restored=true;},
    f => {delete f.hass.states[f.camera].attributes.cleaning_path_colors;},
    f => {f.registry.find(row=>row.entity_id===f.camera).disabled_by='user';},
    f => {f.registry.find(row=>row.entity_id===f.entity).disabled_by='user';},
    f => {f.registry.find(row=>row.entity_id===f.camera).device_id='other-robot';},
    f => {f.registry.find(row=>row.entity_id===f.camera).platform='hass_dyson';},
    f => {f.registry.length=0;},
  ]) {
    const f = withPalette(); modify(f);
    assert.equal(spotScrubAdapter.cleaningPathColors(f.hass,f.entity,f.camera,f.registry),null);
  }
});

test('canonical cleaning modes map to one action or an ordered vacuum-then-mop pair', () => {
  for (const [mode,action] of [['Vacuum','VACUUMING'],['Mop','MOPPING'],['Vacuum and Mop','VACUUMING_AND_MOPPING']]) {
    assert.deepEqual(dysonCleaningModeActions(mode),[action]);
  }
  assert.deepEqual(dysonCleaningModeActions('Vacuum then Mop'),['VACUUMING','MOPPING']);
  for (const mode of ['Room settings','Saugen','unknown','toString',null,undefined]) {
    assert.deepEqual(dysonCleaningModeActions(mode),[]);
  }
});

globalThis.HTMLElement = class {};
globalThis.window = {};
const elements = new Map();
globalThis.customElements = {get:name=>elements.get(name),define:(name,value)=>elements.set(name,value)};
await import('../src/card.js');
const Card = elements.get('dyson-cleaning-planner-card');
function makeCard(f) {
  const card = Object.create(Card.prototype);
  Object.assign(card,{config:normalizeConfig({...f.config,room_color_mode:'cleaning_mode'}),_hass:f.hass,registry:f.registry});
  card.model = card.getModel();
  return card;
}
const chipColours = html => [...html.matchAll(/style="--room-color:([^"]+)"/g)].map(match=>match[1]);

test('mode colours depend on the requested room mode while availability changes never rewrite config', () => {
  const f = withPalette(), card = makeCard(f), room = card.model.rooms[0];
  f.hass.states[f.entity].attributes.full_clean_action = 'MOPPING';
  assert.equal(card.colorForRoom(room,0),palette.VACUUMING);
  assert.equal(card.colorForRoom(room,0,undefined,'Mop'),palette.MOPPING);
  assert.equal(card.colorForRoom(room,0,undefined,'Vacuum and Mop'),palette.VACUUMING_AND_MOPPING);
  for (const mode of ['Keep stored setting',null]) assert.equal(card.colorForRoom(room,2,undefined,mode),ROOM_COLORS[2]);
  delete f.hass.states[f.camera].attributes.cleaning_path_colors;
  assert.equal(card.cleaningPathColors,null);
  assert.equal(card.colorForRoom(room,2),ROOM_COLORS[2]);
  assert.equal(card.config.room_color_mode,'cleaning_mode');
  f.hass.states[f.camera].attributes.cleaning_path_colors = {MOPPING:'#445566'};
  assert.equal(card.colorForRoom(room,2),ROOM_COLORS[2]);
  assert.equal(card.colorForRoom(room,2,undefined,'Mop'),'#445566');
});

test('other adapters do not infer palette support from arbitrary entity attributes', () => {
  for (const fixture of [hassDysonFixture,haRoomsFixture]) {
    const f = fixture();
    for (const state of Object.values(f.hass.states)) state.attributes.cleaning_path_colors = palette;
    const card = makeCard(f);
    assert.equal(card.cleaningPathColors,null);
    assert.equal(card.colorForRoom(card.model.rooms[0],2),ROOM_COLORS[2]);
  }
});

test('schedule colours use their saved room plans rather than planner/live preferences', () => {
  const f = withPalette(spotSchedulesFixture()), card = makeCard(f);
  const state = card.getScheduleState(), schedule = state.schedules.find(order=>order.id===101);
  card.settingDraft = {'10':{cleaning_mode:'Mop'}};
  assert.equal(card.model.rooms[0].settings.cleaning_mode.value,'Vacuum');
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,state)),[palette.VACUUMING_AND_MOPPING,palette.VACUUMING]);
  delete schedule.roomSettings;
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,state)),[ROOM_COLORS[0],ROOM_COLORS[1]]);
  schedule.roomSettings = {'10':{cleaning_mode:'Mop'}};
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,state)),[palette.MOPPING,ROOM_COLORS[1]]);
  schedule.mapId = '456';
  assert.equal(chipColours(card.scheduleRoomChipsHtml(schedule,state)).includes(palette.MOPPING),false);
  assert.deepEqual(f.calls,[]);
});

test('sequential colours retain their order and use a flat average independently of the room index', () => {
  const config = {room_color_mode:'cleaning_mode'}, actions = dysonCleaningModeActions('Vacuum then Mop');
  const value = {VACUUMING:'#FF00FF',MOPPING:'#0000FF',VACUUMING_AND_MOPPING:'#ff0000'};
  for (const index of [1,3]) {
    assert.deepEqual(resolveRoomColors(config,null,{index,palette:value,actions}),
      {color:'#8000ff',colors:['#ff00ff','#0000ff']});
    assert.equal(resolveRoomColor(config,null,{index,palette:value,actions}),'#8000ff');
  }
  assert.deepEqual(resolveRoomColors(config,null,{palette:{VACUUMING:'#abcdef',MOPPING:'#abcdef'},actions}),
    {color:'#abcdef',colors:['#abcdef','#abcdef']},'equal colours still represent two phases');
  assert.deepEqual(resolveRoomColors(config,null,{palette:{VACUUMING:'#000000',MOPPING:'#ffffff'},actions}),
    {color:'#808080',colors:['#000000','#ffffff']});
});

test('a sequential marker falls back as a whole when either phase is missing or invalid', () => {
  const config = {room_color_mode:'cleaning_mode'}, actions = dysonCleaningModeActions('Vacuum then Mop');
  for (const value of [null,{}, {VACUUMING:'#123456'}, {MOPPING:'#abcdef'}, {VACUUMING:'#123456',MOPPING:'red'}]) {
    assert.deepEqual(resolveRoomColors(config,null,{index:3,palette:value,actions}),{color:ROOM_COLORS[3],colors:[ROOM_COLORS[3]]});
  }
  for (const invalid of [[],['MOPPING','VACUUMING'],['VACUUMING','VACUUMING'],['VACUUMING','MOPPING','VACUUMING']]) {
    assert.deepEqual(resolveRoomColors(config,null,{index:3,palette,actions:invalid}),{color:ROOM_COLORS[3],colors:[ROOM_COLORS[3]]});
  }
  assert.deepEqual(resolveRoomColors({room_color_mode:'default'},null,{index:1,palette,actions}),{color:ROOM_COLORS[1],colors:[ROOM_COLORS[1]]});
});

test('sequential schedule chips show exactly two phase dots and remove them on fallback', () => {
  const f = withPalette(spotSchedulesFixture()), card = makeCard(f), state = card.getScheduleState();
  const schedule = state.schedules.find(order=>order.id===101);
  schedule.roomSettings['10'].cleaning_mode = 'Vacuum then Mop';
  schedule.roomSettings['11'].cleaning_mode = 'Vacuum then Mop';
  const html = card.scheduleRoomChipsHtml(schedule,state);
  assert.equal((html.match(/has-phase-dots/g) ?? []).length,2);
  assert.equal((html.match(/class="cleaning-phase-dots" aria-hidden="true"/g) ?? []).length,2);
  assert.deepEqual([...html.matchAll(/<i style="background:([^"]+)"><\/i>/g)].map(match=>match[1]),
    [palette.VACUUMING,palette.MOPPING,palette.VACUUMING,palette.MOPPING]);
  assert.equal(new Set(chipColours(html)).size,1,'sequential rooms no longer inherit different standard colours');
  delete f.hass.states[f.camera].attributes.cleaning_path_colors.MOPPING;
  const fallback = card.scheduleRoomChipsHtml(schedule,state);
  assert.equal(fallback.includes('has-phase-dots'),false);
  assert.deepEqual(chipColours(fallback),[ROOM_COLORS[0],ROOM_COLORS[1]]);
});

test('HA zone name chips use their stored cleaning mode, including ordered phase dots and safe fallback', () => {
  const f=withPalette(spotSchedulesFixture()),card=makeCard(f),state=card.getScheduleState();
  const schedule={id:'ha-zone',source:'ha',name:'Under the table',mapId:'123',settings:{clean_type:'vacuum'}};
  card.settingDraft={'10':{cleaning_mode:'Mop'}};
  f.hass.states[f.entity].attributes.full_clean_action='MOPPING';
  for(const [mode,color]of [['vacuum',palette.VACUUMING],['mop',palette.MOPPING],['vacuumAndMop',palette.VACUUMING_AND_MOPPING]]) {
    schedule.settings.clean_type=mode;
    const html=card.scheduleRoomChipsHtml(schedule,state);
    assert.deepEqual(chipColours(html),[color]);
    assert.equal(html.includes('has-phase-dots'),false);
    assert.match(html,/Under the table/);
  }
  schedule.settings.clean_type='vacuumThenMop';
  const sequential=card.scheduleRoomChipsHtml(schedule,state);
  assert.equal((sequential.match(/has-phase-dots/g)??[]).length,1);
  assert.deepEqual([...sequential.matchAll(/<i style="background:([^"]+)"><\/i>/g)].map(match=>match[1]),[palette.VACUUMING,palette.MOPPING]);
  delete f.hass.states[f.camera].attributes.cleaning_path_colors.MOPPING;
  const fallback=card.scheduleRoomChipsHtml(schedule,state);
  assert.deepEqual(chipColours(fallback),[ROOM_COLORS[0]]);
  assert.equal(fallback.includes('has-phase-dots'),false);
  f.hass.states[f.camera].attributes.cleaning_path_colors=structuredClone(palette);
  schedule.mapId='456';
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,state)),[ROOM_COLORS[0]]);
  schedule.mapId='123';schedule.settings.clean_type='unknown';
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,state)),[ROOM_COLORS[0]]);
  schedule.settings.clean_type='mop';card.config.room_color_mode='default';
  assert.deepEqual(chipColours(card.scheduleRoomChipsHtml(schedule,state)),[ROOM_COLORS[0]]);
  assert.deepEqual(f.calls,[],'colour rendering does not change settings or send commands');
});
