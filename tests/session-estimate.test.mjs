import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionEstimate, advanceSessionEstimate, restoreSessionEstimate, sessionEstimateDisplay, sessionEstimateCardMethods } from '../src/session-estimate.js';
import { spotScrubAdapter } from '../src/adapters/spot-scrub.js';
const running={phase:'running',signature:'clean1',changedAt:1000};
const paused={phase:'paused',signature:'pause1',changedAt:16000};
test('countdown decreases locally, stops on pause, resumes without counting pause time',()=>{
  let r=createSessionEstimate(2,'robot-map',running,1000);
  r=advanceSessionEstimate(r,running,11000);
  assert.equal(sessionEstimateDisplay(r).time,'1:50');
  r=advanceSessionEstimate(r,paused,17000);
  assert.equal(r.elapsedMs,15000);
  r=advanceSessionEstimate(r,paused,60000);
  assert.equal(r.elapsedMs,15000);
  const resumed={phase:'running',signature:'clean2',changedAt:61000};
  r=advanceSessionEstimate(r,resumed,61000);
  r=advanceSessionEstimate(r,resumed,71000);
  assert.equal(sessionEstimateDisplay(r).time,'1:35');
});
test('waiting intervals and backwards clock changes do not consume estimated time',()=>{
  const r=createSessionEstimate(1,'context',running,1000);
  const wait=advanceSessionEstimate(r,{phase:'waiting',signature:null,changedAt:null},11000);
  assert.equal(wait.elapsedMs,0);
  assert.equal(advanceSessionEstimate(wait,{phase:'waiting',signature:null},21000).elapsedMs,0);
  const rolledBack=advanceSessionEstimate(r,running,0);
  assert.equal(rolledBack.elapsedMs,0);
  assert.equal(advanceSessionEstimate(rolledBack,running,11000).elapsedMs,10000);
});
test('expiry is an overrun, with an empty clamped bar rather than completion',()=>{
  const r=advanceSessionEstimate(createSessionEstimate(1,'context',running,1000),running,91000);
  assert.deepEqual(sessionEstimateDisplay(r),{remaining:0,percent:0,time:'0:00'});
  assert.equal(r.phase,'running');
});
test('reload restores only an unchanged confirmed state of the same robot/map',()=>{
  const r=createSessionEstimate(2,'context',running,1000);
  assert.equal(restoreSessionEstimate(r,'context',running,11000).elapsedMs,10000);
  assert.equal(restoreSessionEstimate(r,'other-map',running,11000),null);
  assert.equal(restoreSessionEstimate(r,'context',{...running,signature:'new-job'},11000),null);
  assert.equal(restoreSessionEstimate(r,'context',{...running,signature:null},11000),null);
  assert.equal(restoreSessionEstimate(r,'context',{...running,phase:'waiting'},11000),null);
  assert.equal(restoreSessionEstimate({...r,totalMs:-1},'context',running,11000),null);
  assert.equal(restoreSessionEstimate(r,'context',running,86402000),null);
  const p=createSessionEstimate(2,'context',paused,17000);
  assert.equal(restoreSessionEstimate(p,'context',paused,60000).elapsedMs,0);
});
test('telemetry runs only while actually cleaning, not during dock or fault states',()=>{
  const vacuum={state:'cleaning',last_changed:'2026-12-03T10:00:00Z',attributes:{dock_state:'IDLE'}};
  const hass={states:{'vacuum.robot':vacuum},connected:true};
  const get=()=>spotScrubAdapter.estimateTelemetry(hass,'vacuum.robot');
  assert.equal(get().phase,'running');
  for(const phase of ['WASHING_MOP','DRYING_MOP','COLLECTING_DUST']) {
    vacuum.attributes.dock_state=phase; assert.equal(get().phase,'waiting');
  }
  vacuum.attributes.dock_state='IDLE';
  for(const state of ['error','returning','docked','unavailable']) {
    vacuum.state=state;assert.equal(get().phase,'waiting');
  }
  vacuum.state='paused';assert.equal(get().phase,'paused');
  hass.connected=false; assert.equal(get().phase,'waiting');assert.equal(get().signature,null);
});

test('equivalent HA timestamp encodings retain the same session signature',()=>{
  const state={state:'cleaning',last_changed:'2026-12-03T10:00:00+00:00',attributes:{dock_state:'IDLE'}};
  const hass={connected:true,states:{'vacuum.robot':state}};
  const first=spotScrubAdapter.estimateTelemetry(hass,'vacuum.robot');
  state.last_changed='2026-12-03T10:00:00.000Z';
  const next=spotScrubAdapter.estimateTelemetry(hass,'vacuum.robot');
  assert.equal(first.signature,next.signature);
  const old=createSessionEstimate(2,'context',{...first,signature:JSON.stringify(['cleaning','2026-12-03T10:00:00+00:00','IDLE'])},Date.now());
  assert.ok(restoreSessionEstimate(old,'context',next),'first-build timestamps remain readable');
});
test('startup without a connected HA snapshot must not consume the saved countdown',()=>{
  const savedStorage=globalThis.sessionStorage;
  const context='robot-map', key=`dyson-planner:estimate:${context}`;
  const values=new Map([[key,JSON.stringify(createSessionEstimate(2,context,running,Date.now()))]]);
  globalThis.sessionStorage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  try {
    let telemetry={phase:'waiting',signature:null,changedAt:null};
    const card={...sessionEstimateCardMethods,config:{entity:'vacuum.robot'},model:{},_registryLoaded:true,
      registry:[{entity_id:'vacuum.robot',platform:'dyson_spot_scrub',device_id:'robot'}],
      _hass:{connected:false,states:{'vacuum.robot':{state:'cleaning',last_changed:new Date().toISOString(),attributes:{map_id:'map'}}}},
      adapter:{id:'dyson_spot_scrub',estimateTelemetry:()=>telemetry,mapId:()=> 'map'},estimateContext:()=>context,paintCleaningEstimate:()=>{}};
    card.updateCleaningEstimate();
    assert.ok(values.has(key),'initial disconnected snapshot must not delete storage');
    assert.equal(card._estimateRestoreKey,undefined,'restoration remains pending');
    card._hass.connected=true;telemetry=running;card._registryLoaded=false;card.updateCleaningEstimate();
    assert.ok(values.has(key),'registry loading must not consume storage');
    assert.equal(card._estimateRestoreKey,undefined);
    card._registryLoaded=true;telemetry={...running,signature:'initial-stale-state'};card.updateCleaningEstimate();
    assert.ok(values.has(key),'temporary mismatch preserves the snapshot');
    assert.equal(card._estimateRestoreKey,undefined,'temporary mismatch allows another restore attempt');
    assert.ok(!card._cleaningEstimate,'wrong session must not display an estimate');
    telemetry=running;card.updateCleaningEstimate();
    assert.ok(card._cleaningEstimate,'connected snapshot restores the timer');
  } finally { if(savedStorage===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=savedStorage; }
});

test('a passive card must not delete another instances saved countdown',()=>{
  const previous=globalThis.sessionStorage;
  const values=new Map([['countdown','saved']]);
  globalThis.sessionStorage={getItem:k=>values.get(k),removeItem:k=>values.delete(k)};
  try {
    const card={...sessionEstimateCardMethods,_cleaningEstimateKey:'countdown',_cleaningEstimate:null};
    card.clearCleaningEstimate();
    assert.equal(values.get('countdown'),'saved');
  } finally {if(previous===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=previous;}
});
test('registry reload must not discard an already restored countdown through a temporary fallback adapter',()=>{
  const previous=globalThis.sessionStorage;
  const values=new Map([['countdown','saved']]);
  globalThis.sessionStorage={getItem:k=>values.get(k),removeItem:k=>values.delete(k)};
  try {
    const record=createSessionEstimate(2,'spot-scrub',running,Date.now());
    const card={...sessionEstimateCardMethods,config:{entity:'vacuum.robot'},model:{},_registryLoaded:false,
      _hass:{connected:true,states:{'vacuum.robot':{state:'cleaning'}}},
      _cleaningEstimate:record,_cleaningEstimateKey:'countdown',
      adapter:{},estimateContext:()=> 'temporary-generic-adapter',paintCleaningEstimate:()=>{}};
    card.updateCleaningEstimate();
    assert.equal(card._cleaningEstimate,record);
    assert.equal(values.get('countdown'),'saved');
  } finally {if(previous===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=previous;}
});


test('disconnect preserves a held checkpoint across reload without consuming offline time',()=>{
  const previousStorage=globalThis.sessionStorage, previousNow=Date.now;
  let now=11000;
  Date.now=()=>now;
  const context='robot-map',key=`dyson-planner:estimate:${context}`;
  const record=advanceSessionEstimate(createSessionEstimate(2,context,running,1000),running,11000);
  const values=new Map([[key,JSON.stringify(record)]]);
  globalThis.sessionStorage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  try {
    const card={...sessionEstimateCardMethods,config:{entity:'vacuum.robot'},model:{},_registryLoaded:false,
      _hass:{connected:false,states:{'vacuum.robot':{state:'cleaning'}}},
      _cleaningEstimate:record,_cleaningEstimateKey:key,_estimateRestoreKey:key,
      adapter:{estimateTelemetry:()=>running,mapId:()=> 'map'},estimateContext:()=>context,paintCleaningEstimate:()=>{}};
    card.updateCleaningEstimate();
    assert.equal(card._cleaningEstimate.phase,'waiting');
    const checkpoint=JSON.parse(values.get(key));
    assert.equal(checkpoint.phase,'waiting');
    assert.equal(restoreSessionEstimate(checkpoint,context,running,41000).elapsedMs,10000);
    assert.equal(restoreSessionEstimate(checkpoint,context,{...running,signature:'other-job'},41000),null);
    assert.equal(restoreSessionEstimate(checkpoint,'other-map',running,41000),null);
    now=41000;card.updateCleaningEstimate();
    assert.equal(card._cleaningEstimate.elapsedMs,10000);
    card._hass.connected=true;card._registryLoaded=true;card.updateCleaningEstimate();
    assert.equal(card._cleaningEstimate.phase,'running');
    assert.equal(card._cleaningEstimate.elapsedMs,10000,'reconnect does not charge offline time');
    now=51000;card.updateCleaningEstimate();
    assert.equal(card._cleaningEstimate.elapsedMs,20000);
    assert.equal(JSON.parse(values.get(key)).phase,'running');
  } finally {
    Date.now=previousNow;
    if(previousStorage===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=previousStorage;
  }
});


test('room request restores without an estimate and rejects invalid stored room lists',()=>{
  const rooms=[{room_id:'2',name:'Kitchen'},{room_id:'1',name:'Hall'}];
  const record=createSessionEstimate(null,'robot-map',running,1000,rooms);
  assert.equal(record.totalMs,null);
  assert.deepEqual(restoreSessionEstimate(record,'robot-map',running,11000).rooms,rooms);
  assert.equal(restoreSessionEstimate(record,'another-map',running,11000),null);
  assert.equal(restoreSessionEstimate(record,'robot-map',{...running,signature:'another-job'},11000),null);
  assert.equal(restoreSessionEstimate({...record,rooms:[rooms[0],rooms[0]]},'robot-map',running,11000),null);
  assert.equal(restoreSessionEstimate({...record,rooms:[{room_id:'2',name:{}}]},'robot-map',running,11000),null);
  const withEstimate=createSessionEstimate(2,'robot-map',running,1000,rooms);
  rooms[0].name='Changed draft';
  assert.equal(withEstimate.rooms[0].name,'Kitchen','request is a snapshot, not a mutable draft');
  const legacy={...withEstimate};delete legacy.rooms;
  assert.ok(restoreSessionEstimate(legacy,'robot-map',running,11000),'existing countdown-only storage stays compatible');
});
