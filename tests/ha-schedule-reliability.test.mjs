import test from 'node:test';
import assert from 'node:assert/strict';
import {haZoneAutomation,writeHaZoneAutomation} from '../src/ha-zone-schedules.js';
import {haRoomAutomation,writeHaRoomAutomation} from '../src/ha-room-schedules.js';
import {haScheduleCardMethods} from '../src/ha-schedules-ui.js';
import {scheduleCardMethods,scheduleRequestConfirmed} from '../src/schedules.js';
import {spotScrubAdapter} from '../src/adapters/spot-scrub.js';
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
