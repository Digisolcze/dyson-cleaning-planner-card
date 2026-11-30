import test from 'node:test';
import assert from 'node:assert/strict';
import { batchFixture } from './fixture.mjs';
import { normalizeConfig } from '../src/shared.js';
import { spotScrubAdapter } from '../src/adapters/spot-scrub.js';

globalThis.HTMLElement = class {};
globalThis.window = {};
const elements = new Map();
globalThis.customElements = { get: name => elements.get(name), define: (name, value) => elements.set(name, value) };
await import('../src/card.js');
const Card = elements.get('dyson-cleaning-planner-card');

function fixture() {
  const f = batchFixture(), card = Object.create(Card.prototype);
  Object.assign(card, {
    _hass: f.hass, config: normalizeConfig(f.config), registry: f.registry, lastRooms: [],
    selected: [f.ids[0]], settingDraft: {}, planningDraft: {}, dirty: true
  });
  card.model = card.getModel();
  card.baseline = card.liveSignature();
  card._submittedReadback = card.captureSubmittedReadback(card.model, {
    selected: [f.ids[0]], settings: { '10': { cleaning_strategy: 'Boost' } }, planning: {}
  });
  card._draftSubmitted = true;
  f.card = card;
  f.report = () => { card.model = card.getModel(); card.reconcileSubmittedReadback(); };
  f.ownReadback = () => {
    f.hass.states[f.ids[0]].state = 'on';
    f.hass.states[f.fields['10'].cleaning_strategy].state = 'Boost';
  };
  return f;
}

test('late submitted values advance the baseline after another local edit without changing its draft', () => {
  const f = fixture(), c = f.card;
  c.settingDraft = { '10': { water_level: 'High' } }; c.updateDirty();
  const before = structuredClone(f.hass.states);
  c.reconcileSubmittedReadback();
  assert.deepEqual(f.hass.states, before, 'tracking cannot publish optimistic HA values');
  f.ownReadback(); f.report();
  assert.equal(c.baseline, c.liveSignature());
  assert.deepEqual(c.settingDraft, { '10': { water_level: 'High' } });
  assert.equal(c._submittedReadback, null);
});

test('matching submitted readback cannot hide an unrelated external change', () => {
  const f = fixture(), c = f.card;
  c.settingDraft = { '10': { water_level: 'High' } }; c.updateDirty();
  f.ownReadback();
  f.hass.states[f.fields['10'].mop_repetitions].state = 'Two Passes';
  f.report();
  assert.notEqual(c.baseline, c.liveSignature());
  assert.deepEqual(c.settingDraft, { '10': { water_level: 'High' } });
});

test('a newer local value survives old submitted readback and later external edits still conflict', () => {
  const f = fixture(), c = f.card;
  c.settingDraft = { '10': { cleaning_strategy: 'Quiet' } }; c.updateDirty();
  f.ownReadback(); f.report();
  assert.equal(c.baseline, c.liveSignature());
  assert.equal(c.settingDraft['10'].cleaning_strategy, 'Quiet');
  f.hass.states[f.fields['10'].cleaning_strategy].state = 'Auto';
  f.report();
  assert.notEqual(c.baseline, c.liveSignature());
});

test('submitted readback is scoped to the connection, map and field identity', () => {
  for (const change of ['connection', 'map', 'field']) {
    const f = fixture(), c = f.card;
    c.settingDraft = { '10': { water_level: 'High' } }; c.updateDirty();
    const baseline = c.baseline;
    f.ownReadback();
    if (change === 'connection') f.hass.connection = {};
    if (change === 'map') f.hass.states[f.entity].attributes.map_id = '99';
    if (change === 'field') {
      const old = f.fields['10'].cleaning_strategy, next = 'select.replaced_strategy';
      f.registry.find(row => row.entity_id === old).entity_id = next;
      f.hass.states[next] = f.hass.states[old]; delete f.hass.states[old];
    }
    f.report();
    if (change !== 'field') assert.equal(c.baseline, baseline, change + ': stale context cannot rewrite the baseline');
    else assert.notEqual(c.baseline, c.liveSignature(), 'replacement identity remains an external change');
  }
});

test('global planning readback is reconciled separately from a newer local global draft', () => {
  const f = fixture(), c = f.card;
  f.hass.states['select.global_power'] = { state: 'Low', attributes: {} };
  Object.defineProperty(c, 'adapter', { value: {
    ...spotScrubAdapter,
    planningSettings: () => [{ key: 'power', value: f.hass.states['select.global_power'].state, options: ['Low', 'High'] }]
  } });
  c.baseline = c.liveSignature();
  c._submittedReadback = c.captureSubmittedReadback(c.model, { selected: [], settings: {}, planning: { power: 'High' } });
  c.planningDraft = { power: 'Low' }; c.updateDirty();
  f.hass.states['select.global_power'].state = 'High'; c.reconcileSubmittedReadback();
  assert.equal(c.baseline, c.liveSignature());
  assert.deepEqual(c.planningDraft, { power: 'Low' });
});
