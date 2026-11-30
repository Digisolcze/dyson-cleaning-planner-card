import test from 'node:test';
import assert from 'node:assert/strict';
import { batchFixture } from './fixture.mjs';
import { spotScrubAdapter } from '../src/adapters/spot-scrub.js';
import { hassDysonAdapter } from '../src/adapters/hass-dyson.js';
import { haRoomsAdapter } from '../src/adapters/ha-rooms.js';
import { createDemoProfile } from '../preview/simulation.js';

test('room skip requires its own action and a connected cleaning or paused vacuum', () => {
  const f = batchFixture(), vacuum = f.hass.states[f.entity];
  vacuum.state = 'cleaning';
  assert.equal(spotScrubAdapter.supportsRoomSkip(f.hass), false);
  assert.equal(spotScrubAdapter.canControl(f.hass, f.entity, 'skip_current_room'), false);
  f.hass.services.dyson_spot_scrub.skip_current_room = {};
  vacuum.attributes.supported_features = 0;
  assert.equal(spotScrubAdapter.supportsRoomSkip(f.hass), true);
  for (const state of ['cleaning', 'paused', 'docked', 'idle', 'returning', 'error', 'unavailable', 'unknown']) {
    vacuum.state = state;
    assert.equal(spotScrubAdapter.canControl(f.hass, f.entity, 'skip_current_room'), ['cleaning', 'paused'].includes(state), state);
  }
  vacuum.state = 'cleaning';
  for (const phase of ['WASHING_MOP', 'DRYING_MOP', 'COLLECTING_DUST']) {
    vacuum.attributes.dock_state = phase;
    assert.equal(spotScrubAdapter.canControl(f.hass, f.entity, 'skip_current_room'), false, phase);
  }
  vacuum.attributes.dock_state = 'IDLE';
  f.hass.connected = false;
  assert.equal(spotScrubAdapter.canControl(f.hass, f.entity, 'skip_current_room'), false);
  assert.equal(hassDysonAdapter.supportsRoomSkip, undefined);
  assert.equal(haRoomsAdapter.supportsRoomSkip, undefined);
});

test('room skip sends one integration action and waits for telemetry, including the last room', async () => {
  const f = batchFixture(), vacuum = f.hass.states[f.entity];
  f.hass.services.dyson_spot_scrub.skip_current_room = {};
  vacuum.state = 'cleaning'; vacuum.attributes.rooms = ['Kitchen'];
  const before = structuredClone(f.hass.states);
  await spotScrubAdapter.controlCleaning(f.hass, f.entity, 'skip_current_room');
  assert.deepEqual(f.calls, [{ domain: 'dyson_spot_scrub', service: 'skip_current_room', data: { entity_id: f.entity } }]);
  assert.deepEqual(f.hass.states, before);
  vacuum.state = 'paused';
  await spotScrubAdapter.controlCleaning(f.hass, f.entity, 'skip_current_room');
  assert.equal(f.calls.length, 2);
  delete f.hass.services.dyson_spot_scrub.skip_current_room;
  await assert.rejects(spotScrubAdapter.controlCleaning(f.hass, f.entity, 'skip_current_room'), /not available/);
  assert.equal(f.calls.length, 2);
});

test('a backend room-mode rejection is propagated without a retry or another command', async () => {
  const f = batchFixture();
  f.hass.states[f.entity].state = 'cleaning';
  f.hass.services.dyson_spot_scrub.skip_current_room = {};
  const rejection = new Error('The selected Dyson vacuum is not cleaning rooms');
  f.hass.callService = async (...args) => { f.calls.push(args); throw rejection; };
  await assert.rejects(spotScrubAdapter.controlCleaning(f.hass, f.entity, 'skip_current_room'), error => error === rejection);
  assert.deepEqual(f.calls, [['dyson_spot_scrub', 'skip_current_room', { entity_id: f.entity }]]);
  assert.equal(f.hass.states[f.entity].state, 'cleaning');
});

test('preview skip advances a room job, finishes its last room and rejects rectangle jobs', async () => {
  const f = createDemoProfile('dyson_spot_scrub', { latency: 0 });
  const control = () => spotScrubAdapter.controlCleaning(f.hass, f.entity, 'skip_current_room');
  await f.hass.callService('dyson_spot_scrub', 'start_rooms_with_settings', { entity_id: f.entity, room_ids: ['10', '11'], room_settings: {} });
  await control();
  assert.equal(f.hass.states[f.entity].state, 'cleaning');
  await control();
  assert.equal(f.hass.states[f.entity].state, 'docked');
  await f.hass.callService('dyson_spot_scrub', 'clean_zone', { entity_id: f.entity, clean_type: 'vacuum' });
  await assert.rejects(control(), /not cleaning rooms/);
  assert.equal(f.hass.states[f.entity].state, 'cleaning');
});

test('preview skip rejects a non-room area job without ending it', async () => {
  const f = createDemoProfile('dyson_spot_scrub', { latency: 0 });
  await f.hass.callService('vacuum', 'clean_area', { entity_id: f.entity, cleaning_area_id: ['kitchen'] });
  await assert.rejects(f.hass.callService('dyson_spot_scrub', 'skip_current_room', { entity_id: f.entity }), /not cleaning rooms/);
  assert.equal(f.hass.states[f.entity].state, 'cleaning');
});

test('preview paused skip resumes the next room in its own cleaning mode', async () => {
  const f = createDemoProfile('dyson_spot_scrub', { latency: 0 });
  await f.hass.callService('dyson_spot_scrub', 'start_rooms_with_settings', {
    entity_id: f.entity, room_ids: ['10', '11'], room_settings: { '10': { cleaning_mode: 'Vacuum' }, '11': { cleaning_mode: 'Mop' } }
  });
  await spotScrubAdapter.controlCleaning(f.hass, f.entity, 'pause');
  await spotScrubAdapter.controlCleaning(f.hass, f.entity, 'skip_current_room');
  assert.equal(f.hass.states[f.entity].state, 'paused');
  await spotScrubAdapter.controlCleaning(f.hass, f.entity, 'start');
  assert.equal(f.scenario, 'mopping');
  await spotScrubAdapter.controlCleaning(f.hass, f.entity, 'skip_current_room');
  assert.equal(f.hass.states[f.entity].state, 'docked');
});
