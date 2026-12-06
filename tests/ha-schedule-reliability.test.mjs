import test from 'node:test';
import assert from 'node:assert/strict';
import {haZoneAutomation,writeHaZoneAutomation} from '../src/ha-zone-schedules.js';
import {haRoomAutomation,writeHaRoomAutomation} from '../src/ha-room-schedules.js';
import {haScheduleCardMethods} from '../src/ha-schedules-ui.js';
import {scheduleCardMethods,scheduleRequestConfirmed} from '../src/schedules.js';
import {spotScrubAdapter} from '../src/adapters/spot-scrub.js';
import {roomKey} from '../src/shared.js';
import {translate} from '../src/localize.js';
import {spotSchedulesFixture} from './spot-schedules-fixture.mjs';
import {addHaZoneSchedules} from './ha-zone-schedules-fixture.mjs';

const zonePlan={mapId:'123',name:'Morning zone',days:['mon'],time:'09:15',rectangle:[0,0,1,1],
  settings:{clean_type:'vacuum',cleaning_strategy:'auto',water_level:'low',mop_passes:1,dry_passes:1}};
const roomPlan={mapId:'123',name:'Morning rooms',days:['mon'],time:'09:15',roomIds:['10'],rooms:['Kitchen'],
  roomSettings:{'10':{cleaning_mode:'Vacuum',cleaning_strategy:'Auto',mop_repetitions:'One Pass'}}};
const codecs=[
  {kind:'zone',id:'dyson_planner_zone_'+'a'.repeat(32),plan:zonePlan,build:haZoneAutomation,write:writeHaZoneAutomation},
  {kind:'rooms',id:'dyson_planner_rooms_'+'b'.repeat(32),plan:roomPlan,build:haRoomAutomation,write:writeHaRoomAutomation},
];

function fixture(){
  const f=addHaZoneSchedules(spotSchedulesFixture());
  const card={...scheduleCardMethods,...haScheduleCardMethods,_hass:f.hass,config:f.config,adapter:spotScrubAdapter,
    registry:f.registry,supportsZone:true,isConnected:true,view:{active:false},_detachRevision:0,
    shadowRoot:{querySelector(){return null;}},render(){},update(){},updateHeaderNotice(){}};
  card.model=spotScrubAdapter.discover(f.hass,f.registry,f.config);
  card.selected=[roomKey(card.model.rooms.find(room=>room.roomId==='10'))];
  card.draftContext=card.getScheduleState().context;card.settingDraft={};
  return {...f,card};
}

function requestFor(codec,plan,context,kind='create'){
  return {source:'ha',kind,id:codec.id,context,name:plan.name,days:plan.days,time:plan.time,
    ...(codec.kind==='rooms'?{roomIds:plan.roomIds,roomSettings:plan.roomSettings,mapId:plan.mapId}:{zone:plan})};
}

for(const codec of codecs)for(const scope of ['same map','other map','other robot']){
  test(`HA ${codec.kind} confirmations ignore a customized schedule on the ${scope}`,async()=>{
    const f=fixture(),{card}=f,other=codecs.find(value=>value!==codec);
    const custom=other.build(other.id,{...other.plan,vacuum:f.entity,
      ...(scope==='other map'?{mapId:'456'}:scope==='other robot'?{vacuum:'vacuum.other'}:{})});
    custom.actions.push({action:'persistent_notification.create',data:{message:'Finished'}});
    await f.hass.callApi('POST',`config/automation/config/${other.id}`,custom);
    const plan={...codec.plan,vacuum:f.entity};
    await codec.write(f.hass,{kind:'create',id:codec.id,plan});
    await card.refreshHaZoneSchedules();
    const context=card.getScheduleState().context;
    const confirmed=request=>scheduleRequestConfirmed(card.getScheduleState(),request);
    assert.equal(card.getScheduleState().haComplete,false);
    assert.deepEqual(card.getScheduleState().haFailedIds,[other.id]);
    assert.equal(confirmed(requestFor(codec,plan,context)),true,'creation confirms its own config and entity');

    await card.submitHaZoneSchedule(codec.id,false);
    assert.equal(card.scheduleByToken(codec.id).enabled,false);
    assert.equal(card._scheduleUnconfirmed,null,'a successful toggle does not raise an unrelated warning');
    assert.equal(card.error,false);

    const changed={...plan,name:'Updated schedule',time:'11:30'};
    await codec.write(f.hass,{kind:'edit',id:codec.id,plan:changed,baseline:f.automations.get(codec.id)});
    await card.refreshHaZoneSchedules(true);
    assert.equal(confirmed(requestFor(codec,changed,context,'edit')),true);
    assert.equal(confirmed(requestFor(codec,plan,context,'edit')),false,'the target must match the requested fields');

    const entity=card.scheduleByToken(codec.id).entity,staleState=f.hass.states[entity];
    await codec.write(f.hass,{kind:'delete',id:codec.id,baseline:f.automations.get(codec.id)});
    card._haZoneDeletedIds.add(codec.id);
    f.hass.states[entity]=staleState;
    await card.refreshHaZoneSchedules(true);
    const deletion={source:'ha',kind:'delete',id:codec.id,context};
    assert.equal(confirmed(deletion),false,'deletion still waits for the target entity to disappear');
    delete f.hass.states[entity];
    await card.refreshHaZoneSchedules(true);
    assert.equal(confirmed(deletion),true);
    assert.equal(card._haZoneError,true,'the separate list warning remains');
    assert.deepEqual(f.automations.get(other.id),custom,'custom actions are preserved');
  });
}

test('a failed read of the target cannot confirm deletion from an incomplete list',async()=>{
  const f=fixture(),{card}=f,codec=codecs[0];
  await card.refreshHaZoneSchedules();
  card._haZonePendingIds.add(codec.id);
  const call=f.hass.callApi;
  f.hass.callApi=async(method,path,...args)=>{
    if(method==='GET' && path.endsWith(codec.id))throw new Error('Permission denied');
    return call(method,path,...args);
  };
  await card.refreshHaZoneSchedules(true);
  assert.equal(card.getScheduleState().haEntities.includes(codec.id),false);
  assert.equal(scheduleRequestConfirmed(card.getScheduleState(),{source:'ha',kind:'delete',id:codec.id}),false);
});

async function openDraft(f,codec){
  const {card}=f;
  await card.refreshHaZoneSchedules();
  if(codec.kind==='zone'){
    card.openHaZoneSchedule(undefined,codec.plan);
    // The real calibrated zone component is exercised in the browser suite.
    card.updateScheduleZoneEditor=()=>{card.scheduleDialog.zoneReady=true;};
  }else card.openSchedule();
  Object.assign(card.scheduleDialog,{source:'ha',nameMode:'manual',name:codec.plan.name,days:['mon'],time:'09:15'});
  card.showScheduleSuccess=kind=>{card.lastSuccess=kind;};
  return card.scheduleDialog;
}

for(const codec of codecs){
  for(const recovery of ['immediate readback','manual retry']){
    test(`HA ${codec.kind} UI confirms a disabled schedule recovered by ${recovery}`,async()=>{
      const f=fixture(),{card}=f,dialog=await openDraft(f,codec),draftId=dialog.haCreateId;
      const call=f.hass.callApi;let saved=false,readsBlocked=recovery==='manual retry';
      const disable=async()=>{
        const [entity]=Object.entries(f.hass.states).find(([,state])=>state.attributes?.id===draftId);
        await f.hass.callService('automation','turn_off',{entity_id:entity});
      };
      // Exercise the real confirmation predicate without waiting ten seconds
      // when running this regression against the broken implementation.
      card.waitForScheduleConfirmation=async operation=>scheduleRequestConfirmed(card.getScheduleState(),operation.request)?'confirmed':'timeout';
      f.hass.callApi=async(method,...args)=>{
        if(method==='GET' && saved && readsBlocked)throw new Error('Readback unavailable');
        const result=await call(method,...args);
        if(method==='POST'){
          saved=true;if(recovery==='immediate readback')await disable();
          throw new Error('Saved, but response lost');
        }
        return result;
      };
      await card.submitHaZoneSchedule();
      if(recovery==='manual retry'){
        assert.equal(card.scheduleDialog,dialog);assert.equal(card.error,true);
        await disable();readsBlocked=false;await card.submitHaZoneSchedule();
      }
      assert.equal(card.scheduleDialog,null);assert.equal(card.lastSuccess,'create');assert.equal(card.error,false);
      assert.equal(card._scheduleUnconfirmed,null);assert.equal(card.scheduleByToken(draftId).enabled,false);
      assert.deepEqual([...f.automations.keys()],[draftId]);assert.equal(f.apiCalls.filter(row=>row.method==='POST').length,1);
      assert.equal(f.calls.length,1,'only the external disable action is sent');
    });
  }

  test(`HA ${codec.kind} UI still requires enabled readback for a genuinely new creation`,async()=>{
    const f=fixture(),{card}=f,dialog=await openDraft(f,codec),draftId=dialog.haCreateId,call=f.hass.callApi;
    card.waitForScheduleConfirmation=async operation=>scheduleRequestConfirmed(card.getScheduleState(),operation.request)?'confirmed':'timeout';
    f.hass.callApi=async(method,...args)=>{
      const result=await call(method,...args);
      if(method==='POST')Object.values(f.hass.states).find(state=>state.attributes?.id===draftId).state='off';
      return result;
    };
    await card.submitHaZoneSchedule();
    assert.equal(card.error,true);assert.equal(card.lastSuccess,undefined);
    assert.equal(card._scheduleUnconfirmed.request.enabled,true);assert.equal(card.scheduleByToken(draftId).enabled,false);
    assert.equal(f.apiCalls.filter(row=>row.method==='POST').length,1);
  });

  test(`HA ${codec.kind} creation recovers a lost POST response without another write`,async()=>{
    const f=fixture(),{card}=f,dialog=await openDraft(f,codec),draftId=dialog.haCreateId;
    assert.ok(draftId,'the draft owns its ID before the first save');
    assert.equal(dialog.id,undefined,'reserving an ID does not turn creation into an edit');
    const call=f.hass.callApi;
    f.hass.callApi=async(method,...args)=>{
      const result=await call(method,...args);
      if(method==='POST')throw new Error('Saved, but response lost');
      return result;
    };
    await card.submitHaZoneSchedule();
    assert.equal(card.scheduleDialog,null);assert.equal(card.lastSuccess,'create');assert.equal(card.error,false);
    assert.deepEqual([...f.automations.keys()],[draftId]);
    assert.equal(f.apiCalls.filter(row=>row.method==='POST').length,1);
    assert.equal(f.calls.length,0,'recovery does not start cleaning or toggle the automation');
  });

  test(`HA ${codec.kind} retry after a lost response and failed read keeps the original draft ID`,async()=>{
    const f=fixture(),{card}=f,dialog=await openDraft(f,codec),draftId=dialog.haCreateId;
    const call=f.hass.callApi;let saved=false,readsBlocked=true;
    f.hass.callApi=async(method,...args)=>{
      if(method==='GET' && saved && readsBlocked)throw new Error('Readback unavailable');
      const result=await call(method,...args);
      if(method==='POST'){saved=true;throw new Error('Saved, but response lost');}
      return result;
    };
    await card.submitHaZoneSchedule();
    assert.equal(card.scheduleDialog,dialog);assert.equal(card.error,true);
    assert.equal(dialog.haCreateId,draftId);assert.equal(dialog.id,undefined);
    assert.equal(f.apiCalls.filter(row=>row.method==='POST').length,1);
    readsBlocked=false;
    await card.submitHaZoneSchedule();
    assert.equal(card.scheduleDialog,null);assert.equal(card.lastSuccess,'create');assert.equal(card.error,false);
    assert.deepEqual([...f.automations.keys()],[draftId]);
    assert.equal(f.apiCalls.filter(row=>row.method==='POST').length,1,'retry discovers the original save instead of posting again');
    const next=await openDraft(f,codec);
    assert.notEqual(next.haCreateId,draftId,'a genuinely new draft gets a new identity');
  });

  test(`HA ${codec.kind} retry after a rejected write creates once under the reserved ID`,async()=>{
    const f=fixture(),{card}=f,dialog=await openDraft(f,codec),draftId=dialog.haCreateId;
    const call=f.hass.callApi;let reject=true,attempts=0;
    f.hass.callApi=async(method,...args)=>{
      if(method==='POST'){attempts++;if(reject)throw new Error('Rejected before saving');}
      return call(method,...args);
    };
    await card.submitHaZoneSchedule();
    assert.equal(card.scheduleDialog,dialog);assert.equal(f.automations.size,0);assert.equal(attempts,1);
    reject=false;dialog.time='10:30';
    await card.submitHaZoneSchedule();
    assert.equal(card.lastSuccess,'create');assert.equal(attempts,2);
    assert.deepEqual([...f.automations.keys()],[draftId]);
    assert.equal(f.automations.get(draftId).triggers[0].at,'10:30:00');
  });

  test(`HA ${codec.kind} retry cannot overwrite a saved draft with changed fields or custom actions`,async()=>{
    const f=fixture(),{card}=f,dialog=await openDraft(f,codec),draftId=dialog.haCreateId;
    const call=f.hass.callApi;let saved=false,readsBlocked=true;
    f.hass.callApi=async(method,...args)=>{
      if(method==='GET' && saved && readsBlocked)throw new Error('Readback unavailable');
      const result=await call(method,...args);
      if(method==='POST'){saved=true;throw new Error('Response lost');}
      return result;
    };
    await card.submitHaZoneSchedule();
    const stored=structuredClone(f.automations.get(draftId));
    readsBlocked=false;dialog.name='Changed after the uncertain save';
    await card.submitHaZoneSchedule();
    assert.equal(card.scheduleDialog,dialog);assert.match(translate('en',dialog.error),/changed outside/);
    assert.deepEqual(f.automations.get(draftId),stored);
    dialog.name=stored.alias;
    f.automations.get(draftId).actions.push({action:'persistent_notification.create',data:{message:'Keep me'}});
    const custom=structuredClone(f.automations.get(draftId));
    await card.submitHaZoneSchedule();
    assert.equal(card.scheduleDialog,dialog);assert.match(translate('en',dialog.error),/changed outside/);
    assert.deepEqual(f.automations.get(draftId),custom);
    assert.equal(f.apiCalls.filter(row=>row.method==='POST').length,1);
    assert.equal(f.automations.size,1);
  });

  test(`HA ${codec.kind} creation needs an explicit 404 and a current context before writing`,async()=>{
    const f=fixture(),plan={...codec.plan,vacuum:f.entity};let posts=0;
    for(const error of [new Error('Network failed'),{status_code:401},{status_code:403},{status_code:500}]){
      f.hass.callApi=async method=>{if(method==='POST')posts++;throw error;};
      await assert.rejects(codec.write(f.hass,{kind:'create',id:codec.id,plan}));
    }
    for(const response of [null,undefined,{}]){
      f.hass.callApi=async method=>{if(method==='POST')posts++;return response;};
      await assert.rejects(codec.write(f.hass,{kind:'create',id:codec.id,plan}),/changed outside/);
    }
    let current=true;
    f.hass.callApi=async method=>{
      if(method==='POST')posts++;
      current=false;throw {status_code:404};
    };
    await assert.rejects(codec.write(f.hass,{kind:'create',id:codec.id,plan},()=>current),/context changed/);
    assert.equal(posts,0);
  });

  test(`HA ${codec.kind} rediscovery of an identical saved ID preserves its disabled state`,async()=>{
    const f=fixture(),plan={...codec.plan,vacuum:f.entity};
    await codec.write(f.hass,{kind:'create',id:codec.id,plan});
    const [entity]=Object.entries(f.hass.states).find(([,state])=>state.attributes?.id===codec.id);
    await f.hass.callService('automation','turn_off',{entity_id:entity});
    const stored=structuredClone(f.automations.get(codec.id));
    await codec.write(f.hass,{kind:'create',id:codec.id,plan});
    assert.equal(f.hass.states[entity].state,'off');assert.deepEqual(f.automations.get(codec.id),stored);
    assert.equal(f.apiCalls.filter(row=>row.method==='POST').length,1);assert.equal(f.calls.length,1);
  });
}
