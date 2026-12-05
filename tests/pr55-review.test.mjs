import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleRequestConfirmed} from '../src/schedules.js';

// Test the zone component's loading contract without constructing browser DOM.
// Rendering, option normalization and session controls are covered in the
// companion browser regression using the real mounted component.
let Zone;
const previousHTMLElement=globalThis.HTMLElement,previousCustomElements=globalThis.customElements;
try{
  globalThis.HTMLElement=class {};
  globalThis.customElements={get(){return undefined;},define(name,element){if(name==='dyson-planner-zone')Zone=element;}};
  await import('../src/zone.js');
}finally{
  if(previousHTMLElement===undefined)delete globalThis.HTMLElement;else globalThis.HTMLElement=previousHTMLElement;
  if(previousCustomElements===undefined)delete globalThis.customElements;else globalThis.customElements=previousCustomElements;
}
const plan={mapId:'123',rectangle:[0,0,2,1],settings:{clean_type:'vacuumAndMop',cleaning_strategy:'quiet',water_level:'high',mop_passes:2,dry_passes:1}};
function zoneFixture(){
  const field=values=>({available:true,options:values.map(value=>[String(value),value])});
  const zone={supported:true,adapter:{mapId:()=> '123'},hass:{},vacuum:'vacuum.robot',mode:'vacuum',strategy:'auto',water:'low',passes:1,
    capabilities:{mode:field(['vacuum','mop','vacuumAndMop','vacuumThenMop']),strategy:field(['auto','quiet']),water:field(['low','high']),passes:field([1,2])},
    settingsReady:Zone.prototype.settingsReady,validateSavedPlanSettings:Zone.prototype.validateSavedPlanSettings,
    labels(){this.labelsCalled=true;},async load(){this.loadCalled=true;},exportReady(){return this.settingsReady();}};
  return zone;
}

test('native creation confirmation ignores concurrent HA matches and retains legacy native rows',()=>{
  const native={id:103,source:'dyson',enabled:true,days:['mon'],time:'16:00',mapId:'123',roomIds:['10'],roomSettings:{'10':{cleaning_mode:'Vacuum'}}};
  const ha={...native,id:'dyson_planner_rooms_'+'a'.repeat(32),source:'ha',targetKind:'rooms',writable:true,name:'HA plan'};
  const state={available:true,inSync:true,context:'123',haAvailable:true,haComplete:true,haEntities:[ha.id]};
  const request={kind:'create',previousIds:[101,102],context:'123',enabled:true,days:['mon'],time:'16:00',mapId:'123',roomIds:['10'],roomSettings:native.roomSettings};
  assert.equal(scheduleRequestConfirmed({...state,schedules:[ha]},request),false,'HA alone cannot confirm a native write');
  assert.equal(scheduleRequestConfirmed({...state,schedules:[native,ha]},request),true,'a concurrent HA match cannot make native confirmation ambiguous');
  assert.equal(scheduleRequestConfirmed({...state,schedules:[native,{...native,id:104},ha]},request),false,'two matching native additions remain ambiguous');
  const legacy={...native};delete legacy.source;
  assert.equal(scheduleRequestConfirmed({...state,schedules:[legacy,ha]},request),true,'unmerged adapter lists keep their native behavior');
  assert.equal(scheduleRequestConfirmed({...state,schedules:[ha]}, {...request,source:'ha',id:ha.id,name:ha.name}),true,'HA confirmation stays separate');
});

test('saved zone loading rejects unavailable relevant settings before changing the current draft or reading a camera',async()=>{
  for(const key of ['mode','strategy','water','passes'])for(const missing of ['option','availability']){
    const zone=zoneFixture();
    if(missing==='option')zone.capabilities[key].options=[];else zone.capabilities[key].available=false;
    const before=[zone.mode,zone.strategy,zone.water,zone.passes];
    await assert.rejects(Zone.prototype.loadSavedPlan.call(zone,plan),/saved zone.*unavailable/);
    assert.deepEqual([zone.mode,zone.strategy,zone.water,zone.passes],before);
    assert.equal(zone.labelsCalled,undefined);assert.equal(zone.loadCalled,undefined);assert.equal(zone._savedEditorPlan,undefined);
  }
});

test('supported saved values load unchanged and irrelevant mode-specific fields do not block loading',async()=>{
  const zone=zoneFixture(),original=structuredClone(plan);
  assert.equal(await Zone.prototype.loadSavedPlan.call(zone,plan),true);
  assert.deepEqual([zone.mode,zone.strategy,zone.water,zone.passes],['vacuumAndMop','quiet','high',2]);assert.equal(zone.preserveSettings,true);
  assert.deepEqual(plan,original);
  for(const [mode,irrelevant] of [['mop','strategy'],['vacuum','water']]){
    const partial=zoneFixture();partial.capabilities[irrelevant]={available:false,options:[]};
    assert.equal(await Zone.prototype.loadSavedPlan.call(partial,{...plan,settings:{...plan.settings,clean_type:mode}}),true);
  }
});

test('capability loss during saved-zone camera loading rejects completion and retains the intended values',async()=>{
  const zone=zoneFixture();let release;
  zone.load=()=>new Promise(resolve=>{release=resolve;});
  const loading=Zone.prototype.loadSavedPlan.call(zone,plan);
  zone.capabilities.water.options=[['Low','low']];release();
  await assert.rejects(loading,/saved zone.*unavailable/);
  assert.equal(zone.water,'high');assert.equal(zone.mode,'vacuumAndMop');assert.equal(zone.settingsReady(),false);
  assert.equal(Zone.prototype.snapshot.call(zone).preserveSettings,true);
});
