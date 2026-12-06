import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {getIntegrationAdapter,integrationAdapters,integrationVacuumEntries,defaultIntegrationEntity} from '../src/integration.js';
import {batchFixture} from './fixture.mjs';
import {hassDysonFixture} from './hass-dyson-fixture.mjs';
import {haRoomsFixture} from './ha-rooms-fixture.mjs';

// Execute the source editor's real change listener and commit/config-changed
// path. Only its registry base and rendering surface are replaced for Node.
const elements=new Map();
class RegistryBase extends EventTarget {
  constructor(){
    super();this.registry=[];
    this.shadowRoot={listeners:new Map(),addEventListener(type,handler){
      const list=this.listeners.get(type)??[];list.push(handler);this.listeners.set(type,list);
    }};
  }
  get adapter(){return getIntegrationAdapter(this.config,this.registry,this._hass);}
}
const source=(await readFile(new URL('../src/editor.js',import.meta.url),'utf8')).replace(/^import .* from '\.[^']+\.js';\r?\n/gm,'');
runInNewContext(source,{DysonRegistryElement:RegistryBase,Event,CustomEvent,getIntegrationAdapter,
  integrationAdapters,integrationVacuumEntries,defaultIntegrationEntity,
  customElements:{get:name=>elements.get(name),define:(name,element)=>elements.set(name,element)}});
const Editor=elements.get('dyson-cleaning-planner-card-editor');
const profiles=[['dyson_spot_scrub',batchFixture],['hass_dyson',hassDysonFixture],['ha_rooms',haRoomsFixture]];
const assignmentKeys=['mode_entity','start_entity','room_entities','camera_entity'];
function configFor(f,integration='auto'){
  return {...f.config,integration,mode_entity:'select.manual_mode',start_entity:'button.manual_start',
    room_entities:{Kitchen:'switch.manual_kitchen'},camera_entity:f.camera??f.image??'camera.manual_map',
    room_order:['switch.manual_hall','switch.manual_kitchen'],excluded_rooms:['switch.manual_kitchen'],
    excluded_maps:['456'],map_order:['456','123'],map_rotations:{'123':90,'456':180},
    room_colors:{'custom-room':'#123456'},camera_rotation:270,language:'de',title:'Keep my title'};
}
function editorFor(f,config=configFor(f),{registry=f.registry,loaded=true}={}){
  const editor=new Editor();
  Object.assign(editor,{registry,_registryLoaded:loaded,_hass:f.hass,config,update(){}});
  const emitted=[];editor.addEventListener('config-changed',event=>emitted.push(structuredClone(event.detail.config)));
  editor.change=(key,value)=>{
    const target={dataset:{key},type:'select-one',value,closest(){return this;}};
    const previous=emitted.length;
    for(const handler of editor.shadowRoot.listeners.get('change'))handler({target});
    assert.equal(emitted.length,previous+1,'each selection emits exactly one configuration');
    return emitted.at(-1);
  };
  return editor;
}
function assertReset(config,{maps=true}={}){
  for(const key of assignmentKeys)assert.equal(Object.hasOwn(config,key),false,key);
  assert.deepEqual(config.room_order,[]);assert.deepEqual(config.excluded_rooms,[]);
  if(maps){assert.deepEqual(config.map_order,[]);assert.deepEqual(config.excluded_maps,[]);assert.deepEqual(config.map_rotations,{});}
  assert.equal(config.title,'Keep my title');assert.equal(config.language,'de');
  assert.deepEqual(config.room_colors,{'custom-room':'#123456'});assert.equal(config.camera_rotation,270);
}

for(const [adapterId,makeFixture] of profiles){
  test(`editor retains every mapping between automatic and explicit ${adapterId}`,()=>{
    for(const implicit of [undefined,'auto'])for(const offline of [false,true]){
      const f=makeFixture();
      if(offline)f.hass.states[f.entity].state='unavailable';
      const initial=configFor(f,implicit);
      if(implicit===undefined)delete initial.integration;
      const original=structuredClone(initial),editor=editorFor(f,initial);
      assert.equal(editor.adapter.id,adapterId);
      assert.deepEqual(editor.change('integration',adapterId),{...original,integration:adapterId});
      assert.equal(editor.adapter.id,adapterId);
      assert.deepEqual(editor.change('integration','auto'),{...original,integration:'auto'});
      assert.deepEqual(initial,original,'preserving config does not mutate the caller-owned input');
    }
  });
}

test('editor selecting the same robot or explicit adapter again preserves all configuration',()=>{
  for(const [adapterId,makeFixture] of profiles){
    const f=makeFixture(),initial=configFor(f,adapterId),editor=editorFor(f,initial);
    assert.deepEqual(editor.change('entity',f.entity),initial);
    assert.deepEqual(editor.change('integration',adapterId),initial);
  }
});

test('editor preserves equivalent automatic selection while the registry is still loading',()=>{
  for(const [adapterId,makeFixture] of profiles){
    const f=makeFixture();f.hass.entities=Object.fromEntries(f.registry.map(row=>[row.entity_id,row]));
    const initial=configFor(f),editor=editorFor(f,initial,{registry:[],loaded:false});
    assert.deepEqual(editor.change('integration',adapterId),{...initial,integration:adapterId});
    assert.deepEqual(editor.change('integration','auto'),initial);
  }
});

test('editor clears adapter-specific mappings for an actual adapter change on the same robot',()=>{
  const f=batchFixture();f.hass.states[f.entity].attributes.supported_features|=16384;
  const initial=configFor(f),editor=editorFor(f,initial);
  const next=editor.change('integration','ha_rooms');
  assert.equal(next.entity,f.entity);assert.equal(editor.adapter.id,'ha_rooms');assertReset(next,{maps:false});
  for(const key of ['map_order','excluded_maps','map_rotations'])assert.deepEqual(next[key],initial[key]);
  const reverse=editorFor(f,configFor(f,'ha_rooms')),automatic=reverse.change('integration','auto');
  assert.equal(automatic.entity,f.entity);assert.equal(reverse.adapter.id,'dyson_spot_scrub');assertReset(automatic,{maps:false});
  for(const key of ['map_order','excluded_maps','map_rotations'])assert.deepEqual(automatic[key],initial[key]);
});

test('editor resets robot-specific mappings and map preferences when selecting a different robot',()=>{
  const f=batchFixture(),initial=configFor(f),editor=editorFor(f,initial);
  f.registry.push({...f.registry.find(row=>row.entity_id===f.entity),entity_id:'vacuum.second',unique_id:'SECOND_vacuum',device_id:'second-device'});
  f.hass.states['vacuum.second']=structuredClone(f.hass.states[f.entity]);
  const next=editor.change('entity','vacuum.second');
  assert.equal(next.entity,'vacuum.second');assert.equal(editor.adapter.id,'dyson_spot_scrub');assertReset(next);
});

test('editor compares the final robot after integration selection chooses a compatible replacement',()=>{
  const f=batchFixture(),other=hassDysonFixture();
  f.registry.push(...other.registry);Object.assign(f.hass.states,other.hass.states);
  const editor=editorFor(f),next=editor.change('integration','hass_dyson');
  assert.equal(next.entity,other.entity);assert.equal(editor.adapter.id,'hass_dyson');assertReset(next);
});

test('editor resets stale mappings when a completed registry has no robot for the chosen adapter',()=>{
  const f=batchFixture(),editor=editorFor(f),next=editor.change('integration','hass_dyson');
  assert.equal(next.entity,'');assertReset(next);
});

test('editor retains the configured HA rooms robot and mappings when live capabilities disappear',()=>{
  for(const state of ['unavailable','missing','docked'])for(const loaded of [false,true])for(const replacement of [false,true]){
    const f=haRoomsFixture(),initial=configFor(f);
    if(state==='missing')delete f.hass.states[f.entity];
    else f.hass.states[f.entity]={state,attributes:{friendly_name:'Alfred'}};
    if(replacement){
      f.registry.push({...f.registry[0],entity_id:'vacuum.other',id:'other-entry',unique_id:'other-robot'});
      f.hass.states['vacuum.other']={state:'docked',attributes:{supported_features:16384}};
    }
    f.hass.entities=Object.fromEntries(f.registry.map(row=>[row.entity_id,row]));
    const editor=editorFor(f,initial,{registry:loaded?f.registry:[],loaded});
    assert.deepEqual(editor.change('integration','ha_rooms'),{...initial,integration:'ha_rooms'});
    assert.deepEqual(editor.change('integration','auto'),initial);
    assert.equal(editor.adapter.id,'ha_rooms');
    assert.deepEqual(editor.change('entity',f.entity),initial);
  }
});

test('editor does not retain removed or disabled HA rooms identities from stale entity metadata',()=>{
  for(const removed of [false,true]){
    const f=haRoomsFixture();f.hass.states[f.entity]={state:'unavailable',attributes:{}};
    const registry=removed?[]:[{...f.registry[0],disabled_by:'user'}];
    const editor=editorFor(f,configFor(f),{registry,loaded:true});
    const next=editor.change('integration','ha_rooms');
    assert.equal(next.entity,'');assertReset(next);
  }
});

test('editor retains an offline explicit HA rooms robot but still resets on a real adapter change',()=>{
  const f=batchFixture();f.hass.states[f.entity]={state:'unavailable',attributes:{}};
  const initial=configFor(f,'ha_rooms'),editor=editorFor(f,initial);
  assert.deepEqual(editor.change('integration','ha_rooms'),initial);
  assert.equal(editor.selectableVacuums().some(entry=>entry.entity_id===f.entity),true);
  const next=editor.change('integration','auto');
  assert.equal(next.entity,f.entity);assert.equal(editor.adapter.id,'dyson_spot_scrub');assertReset(next,{maps:false});
});
