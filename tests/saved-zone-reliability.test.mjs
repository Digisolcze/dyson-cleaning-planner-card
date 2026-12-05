import test from 'node:test';
import assert from 'node:assert/strict';
import {haZoneScript,writeHaZoneScript,savedZoneRequestConfirmed} from '../src/ha-zone-scripts.js';
import {haScheduleCardMethods} from '../src/ha-schedules-ui.js';
import {savedZoneCardMethods} from '../src/saved-zones-ui.js';
import {scheduleCardMethods} from '../src/schedules.js';
import {spotScrubAdapter} from '../src/adapters/spot-scrub.js';
import {translate} from '../src/localize.js';
import {spotSchedulesFixture} from './spot-schedules-fixture.mjs';
import {addHaZoneSchedules} from './ha-zone-schedules-fixture.mjs';

const id='dyson_planner_zone_'+'a'.repeat(32),otherId='dyson_planner_zone_'+'b'.repeat(32);
function fixture(){
  const f=addHaZoneSchedules(spotSchedulesFixture());
  f.hass.states[f.entity].attributes.ready_to_start=true;f.hass.services.dyson_spot_scrub.clean_zone={};
  f.plan={vacuum:f.entity,mapId:'123',name:'Under the table',rectangle:[0,0,2,1],
    settings:{clean_type:'vacuumThenMop',cleaning_strategy:'auto',water_level:'high',mop_passes:2,dry_passes:1}};
  f.card={...scheduleCardMethods,...haScheduleCardMethods,...savedZoneCardMethods,
    _hass:f.hass,config:f.config,adapter:spotScrubAdapter,registry:f.registry,supportsZone:true,
    isConnected:true,view:{active:false},_detachRevision:0,shadowRoot:{querySelector(){return null;}},
    render(){},update(){},updateHeaderNotice(){},
    updateScheduleZoneEditor(){this.scheduleDialog.zoneReady=true;},
    showSavedZoneSuccess(kind){this.lastSuccess=kind;}};
  return f;
}
async function openDraft(f){
  await f.card.refreshSavedZones();
  f.card.openHaZoneSchedule(undefined,f.plan,'edit','saved');
  f.card.scheduleDialog.name=f.plan.name;
  return f.card.scheduleDialog;
}
const posts=f=>f.apiCalls.filter(row=>row.method==='POST');

test('saved zone creation recovers a lost POST response without another write or start',async()=>{
  const f=fixture(),dialog=await openDraft(f),draftId=dialog.haCreateId,call=f.hass.callApi;
  assert.ok(draftId,'the draft owns its ID before the first save');assert.equal(dialog.id,undefined);
  f.hass.callApi=async(method,...args)=>{
    const result=await call(method,...args);
    if(method==='POST')throw new Error('Saved, but response lost');
    return result;
  };
  await f.card.submitSavedZone();
  assert.equal(f.card.scheduleDialog,null);assert.equal(f.card.lastSuccess,'create');assert.equal(f.card.error,false);
  assert.deepEqual([...f.scripts.keys()],[draftId]);assert.equal(posts(f).length,1);
  assert.equal(f.calls.length,0);assert.equal(f.automations.size,0);
});

test('saved zone manual retry after a lost response and failed read retains the draft ID',async()=>{
  const f=fixture(),dialog=await openDraft(f),draftId=dialog.haCreateId,call=f.hass.callApi;
  let saved=false,readsBlocked=true;
  f.hass.callApi=async(method,...args)=>{
    if(method==='GET' && saved && readsBlocked)throw new Error('Readback unavailable');
    const result=await call(method,...args);
    if(method==='POST'){saved=true;throw new Error('Saved, but response lost');}
    return result;
  };
  await f.card.submitSavedZone();
  assert.equal(f.card.scheduleDialog,dialog);assert.equal(f.card.error,true);assert.equal(posts(f).length,1);
  assert.equal(dialog.haCreateId,draftId);assert.equal(dialog.id,undefined);
  readsBlocked=false;
  await f.card.submitSavedZone();
  assert.equal(f.card.scheduleDialog,null);assert.equal(f.card.lastSuccess,'create');assert.equal(f.card.error,false);
  assert.deepEqual([...f.scripts.keys()],[draftId]);assert.equal(posts(f).length,1);
  assert.notEqual((await openDraft(f)).haCreateId,draftId,'a new draft receives a different ID');
});

test('a rejected saved zone write can be changed and manually retried under the reserved ID',async()=>{
  const f=fixture(),dialog=await openDraft(f),draftId=dialog.haCreateId,call=f.hass.callApi;
  let reject=true,attempts=0;
  f.hass.callApi=async(method,...args)=>{
    if(method==='POST'){attempts++;if(reject)throw new Error('Rejected before saving');}
    return call(method,...args);
  };
  await f.card.submitSavedZone();
  assert.equal(f.card.scheduleDialog,dialog);assert.equal(f.scripts.size,0);assert.equal(attempts,1);
  reject=false;dialog.name='Updated draft';dialog.zonePlan.rectangle=[0,0,1.5,1.5];
  await f.card.submitSavedZone();
  assert.equal(f.card.lastSuccess,'create');assert.equal(attempts,2);
  assert.deepEqual([...f.scripts.keys()],[draftId]);assert.equal(f.scripts.get(draftId).alias,'Updated draft');
  assert.deepEqual(f.scripts.get(draftId).sequence[1].data.rectangle,[0,0,1.5,1.5]);
});

test('saved zone creation never overwrites an existing draft with changed fields, notes or actions',async()=>{
  const f=fixture(),dialog=await openDraft(f),draftId=dialog.haCreateId;
  const stored=haZoneScript(draftId,f.plan);
  await f.hass.callApi('POST',`config/script/config/${draftId}`,stored);
  dialog.name='Changed after the uncertain save';
  await f.card.submitSavedZone();
  assert.equal(f.card.scheduleDialog,dialog);assert.match(translate('en',dialog.error),/changed outside/);
  assert.deepEqual(f.scripts.get(draftId),stored);dialog.name=f.plan.name;
  for(const custom of [
    {...stored,description:stored.description+' Personal note'},
    {...stored,sequence:[...stored.sequence,{action:'persistent_notification.create',data:{message:'Keep me'}}]},
  ]){
    f.scripts.set(draftId,custom);
    await f.card.submitSavedZone();
    assert.equal(f.card.scheduleDialog,dialog);assert.match(translate('en',dialog.error),/changed outside/);
    assert.deepEqual(f.scripts.get(draftId),custom);
  }
  assert.equal(posts(f).length,1);assert.equal(f.scripts.size,1);assert.equal(f.calls.length,0);
});

test('saved zone creation requires an explicit 404 before writing',async()=>{
  const f=fixture();let writes=0;
  for(const error of [new Error('Network failed'),{status_code:401},{status_code:403},{status_code:500}]){
    f.hass.callApi=async method=>{if(method==='POST')writes++;throw error;};
    await assert.rejects(writeHaZoneScript(f.hass,{kind:'create',id,plan:f.plan}));
  }
  for(const response of [null,undefined,{}]){
    f.hass.callApi=async method=>{if(method==='POST')writes++;return response;};
    await assert.rejects(writeHaZoneScript(f.hass,{kind:'create',id,plan:f.plan}),/changed outside/);
  }
  assert.equal(writes,0);
});

test('saved zone creation revalidates context after absent or existing preflight reads and recovery',async()=>{
  for(const phase of ['absent','existing','recovery']){
    const f=fixture(),call=f.hass.callApi;let current=true,writes=0;
    if(phase==='existing')f.scripts.set(id,haZoneScript(id,f.plan));
    f.hass.callApi=async(method,...args)=>{
      if(method==='POST'){writes++;await call(method,...args);throw new Error('Response lost');}
      try{return await call(method,...args);}
      finally{if(phase!=='recovery' || writes)current=false;}
    };
    await assert.rejects(writeHaZoneScript(f.hass,{kind:'create',id,plan:f.plan},()=>current),/context changed/);
    assert.equal(writes,phase==='recovery'?1:0);assert.equal(f.calls.length,0);
  }
});

test('rediscovering an identical saved zone does not repost or start its running script',async()=>{
  const f=fixture();
  await writeHaZoneScript(f.hass,{kind:'create',id,plan:f.plan});
  f.hass.states['script.'+id].state='on';
  await writeHaZoneScript(f.hass,{kind:'create',id,plan:f.plan});
  assert.equal(f.hass.states['script.'+id].state,'on');assert.equal(posts(f).length,1);assert.equal(f.calls.length,0);
});

for(const scope of ['same map','other map','other robot']){
  test(`saved zone confirmation ignores an unsupported template on the ${scope}`,async()=>{
    const f=fixture(),{card}=f;
    const custom=haZoneScript(otherId,{...f.plan,
      ...(scope==='other map'?{mapId:'456'}:scope==='other robot'?{vacuum:'vacuum.other'}:{})});
    custom.sequence.push({action:'persistent_notification.create',data:{message:'Finished'}});
    await f.hass.callApi('POST',`config/script/config/${otherId}`,custom);
    const draft=await openDraft(f),targetId=draft.haCreateId;
    await card.submitSavedZone();
    assert.equal(card.lastSuccess,'create');assert.equal(card.error,false);assert.equal(card._scheduleUnconfirmed,null);
    assert.equal(card.savedZoneState().complete,false);assert.deepEqual(card.savedZoneState().failedIds,[otherId]);
    card.openHaZoneSchedule(targetId,undefined,'edit','saved');card.scheduleDialog.name='Updated template';
    await card.submitSavedZone();
    assert.equal(card.lastSuccess,'edit');assert.equal(card.error,false);assert.equal(card._scheduleUnconfirmed,null);
    assert.equal(f.scripts.get(targetId).alias,'Updated template');
    assert.equal(savedZoneRequestConfirmed(card.savedZoneState(),{kind:'edit',id:targetId,plan:f.plan}),false);
    const entity='script.'+targetId,staleState=f.hass.states[entity],baseline=f.scripts.get(targetId);
    await writeHaZoneScript(f.hass,{kind:'delete',id:targetId,baseline});
    card._savedDeleted.add(targetId);f.hass.states[entity]=staleState;
    await card.refreshSavedZones(true);
    assert.equal(savedZoneRequestConfirmed(card.savedZoneState(),{kind:'delete',id:targetId}),false);
    delete f.hass.states[entity];await card.refreshSavedZones(true);
    assert.equal(savedZoneRequestConfirmed(card.savedZoneState(),{kind:'delete',id:targetId}),true);
    assert.equal(card._savedReadError,true);assert.deepEqual(f.scripts.get(otherId),custom);assert.equal(f.calls.length,0);
    await f.hass.callApi('DELETE',`config/script/config/${otherId}`);await card.refreshSavedZones(true);
    assert.equal(card._savedReadError,false);assert.deepEqual(card.savedZoneState().failedIds,[]);
  });
}

test('a failed target read cannot confirm a saved zone change or deletion even without an entity',async()=>{
  const f=fixture(),{card}=f;
  await card.refreshSavedZones();card._savedPending.add(id);
  await card.refreshSavedZones(true);
  assert.deepEqual(card.savedZoneState().failedIds,[id]);assert.deepEqual(card.savedZoneState().entities,[]);
  for(const kind of ['create','edit','delete']){
    assert.equal(savedZoneRequestConfirmed(card.savedZoneState(),{kind,id,plan:f.plan}),false);
  }
  card.resetSavedZones();assert.deepEqual([...card._savedFailedIds],[]);
});
