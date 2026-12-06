import test from 'node:test';
import assert from 'node:assert/strict';
import {haZoneAutomation,readHaZoneAutomation,writeHaZoneAutomation} from '../src/ha-zone-schedules.js';
import {haRoomAutomation,readHaRoomAutomation,writeHaRoomAutomation} from '../src/ha-room-schedules.js';
import {haScheduleCardMethods} from '../src/ha-schedules-ui.js';
import {scheduleCardMethods} from '../src/schedules.js';
import {spotScrubAdapter} from '../src/adapters/spot-scrub.js';
import {escapeHtml} from '../src/shared.js';
import {translate} from '../src/localize.js';
import {spotSchedulesFixture} from './spot-schedules-fixture.mjs';
import {addHaZoneSchedules} from './ha-zone-schedules-fixture.mjs';

const codecs=[
  {kind:'zone',id:'dyson_planner_zone_'+'a'.repeat(32),build:haZoneAutomation,read:readHaZoneAutomation,write:writeHaZoneAutomation,
    plan:{mapId:'123',name:'Morning zone',days:['mon'],time:'09:15',rectangle:[0,0,1,1],
      settings:{clean_type:'vacuum',cleaning_strategy:'auto',water_level:'low',mop_passes:1,dry_passes:1}}},
  {kind:'rooms',id:'dyson_planner_rooms_'+'b'.repeat(32),build:haRoomAutomation,read:readHaRoomAutomation,write:writeHaRoomAutomation,
    plan:{mapId:'123',name:'Morning rooms',days:['mon'],time:'09:15',roomIds:['10'],rooms:['Kitchen "}" \\ cupboard'],
      roomSettings:{'10':{cleaning_mode:'Vacuum',cleaning_strategy:'Auto',mop_repetitions:'One Pass'}}}},
];
const prefix='Personal notes {before}: "quoted" \\ text\n',suffix=' test\nAfter: {"keep":"all of this"}\n';
function fixture(){
  const f=addHaZoneSchedules(spotSchedulesFixture());
  const card={...scheduleCardMethods,...haScheduleCardMethods,_hass:f.hass,config:f.config,adapter:spotScrubAdapter,
    registry:f.registry,supportsZone:true,isConnected:true,update(){},ht:(key,params)=>escapeHtml(translate('de',key,params))};
  return {...f,card};
}

for(const codec of codecs)for(const version of [1,2]){
  test(`HA ${codec.kind} v${version} descriptions accept and retain notes through discovery, toggle and edit`,async()=>{
    const f=fixture(),{card}=f,plan={...codec.plan,vacuum:f.entity,...(version===2?{naming:codec.kind==='rooms'
      ?{nameMode:'manual'}:{nameMode:'manual',zoneLabelMode:'manual',zoneLabel:'Entrance "}" \\ notes'}}:{})};
    const raw=codec.build(codec.id,plan);
    for(const notes of [{prefix:'',suffix:' test'},{prefix:'test ',suffix:''},{prefix,suffix}]){
      const withNotes={...raw,description:notes.prefix+raw.description+notes.suffix};
      const read=codec.read(withNotes);
      assert.ok(read);assert.deepEqual(read.descriptionNotes,notes);
      assert.deepEqual(codec.build(codec.id,read),withNotes);
    }
    const marker=raw.description.slice(0,raw.description.indexOf('\n')+1);
    const metadata=JSON.parse(raw.description.slice(marker.length));
    raw.description=prefix+marker+JSON.stringify(metadata,null,2)+suffix;
    await f.hass.callApi('POST',`config/automation/config/${codec.id}`,raw);
    await card.refreshHaZoneSchedules();
    assert.equal(card._haZoneError,false);assert.equal(card.getScheduleState().enabledCount,2);
    assert.equal(card.getScheduleState().enabledCountIsMinimum,false);
    const entity=card.scheduleByToken(codec.id).entity;
    await codec.write(f.hass,{kind:'toggle',id:codec.id,plan:{enabled:false},entity,baseline:raw});
    assert.equal(f.automations.get(codec.id).description,raw.description,'toggle keeps even JSON formatting untouched');
    const changed={...plan,name:'Updated schedule',time:'11:30',descriptionNotes:{prefix:'Discard this',suffix:'Discard this too'}};
    if(version===1)changed.naming=codec.kind==='rooms'?{nameMode:'manual'}:{nameMode:'manual',zoneLabelMode:'manual',zoneLabel:'Updated zone'};
    await codec.write(f.hass,{kind:'edit',id:codec.id,plan:changed,baseline:raw});
    const saved=f.automations.get(codec.id),read=codec.read(saved);
    assert.ok(saved.description.includes(' v2\n'),'notes also survive the first v1-to-v2 edit');
    assert.deepEqual(read.descriptionNotes,{prefix,suffix},'the fetched baseline supplies the notes, not the editor payload');
    assert.equal(read.name,changed.name);assert.equal(read.time,changed.time);
    assert.equal(f.hass.states[entity].state,'off');assert.equal(f.calls.length,1);
    await card.refreshHaZoneSchedules(true);assert.equal(card._haZoneError,false);
  });
}

for(const codec of codecs){
  test(`HA ${codec.kind} note support still rejects ambiguous metadata and executable customizations`,async()=>{
    const f=fixture(),plan={...codec.plan,vacuum:f.entity},raw=codec.build(codec.id,plan);
    const newline=raw.description.indexOf('\n')+1,marker=raw.description.slice(0,newline),metadata=JSON.parse(raw.description.slice(newline));
    for(const description of ['test',raw.description+'\n'+raw.description,marker+'{broken} test',
      marker+JSON.stringify({...metadata,extra:true})+' test',marker+JSON.stringify({...metadata,mapId:'456'})+' test']){
      assert.equal(codec.read({...raw,description}),null);
    }
    for(const field of ['actions','conditions','triggers']){
      const custom=structuredClone(raw);custom.description=prefix+raw.description+suffix;
      custom[field].push(field==='actions'?{action:'light.turn_on'}:field==='conditions'?{condition:'template',value_template:'true'}:{trigger:'homeassistant',event:'start'});
      assert.equal(codec.read(custom),null);
      f.automations.set(codec.id,custom);
      for(const kind of ['edit','toggle','delete'])await assert.rejects(codec.write(f.hass,{kind,id:codec.id,plan,baseline:custom}),/changed outside/);
      assert.deepEqual(f.automations.get(codec.id),custom);
    }
    assert.equal(f.apiCalls.every(row=>row.method==='GET'),true);
  });

  test(`HA ${codec.kind} notes changed during an open edit cause a conflict without being lost`,async()=>{
    const f=fixture(),plan={...codec.plan,vacuum:f.entity},raw=codec.build(codec.id,plan);
    const stale={...raw,description:raw.description+' old note'},fresh={...raw,description:raw.description+' new note'};
    f.automations.set(codec.id,fresh);
    await assert.rejects(codec.write(f.hass,{kind:'edit',id:codec.id,plan:{...plan,time:'11:30'},baseline:stale}),/changed outside/);
    assert.deepEqual(f.automations.get(codec.id),fresh);
    assert.equal(f.apiCalls.filter(row=>row.method==='POST').length,0);
  });
}

test('HA diagnostics name and link unsupported and unreadable automations, escape names, and recover independently',async()=>{
  const f=fixture(),{card}=f,[zone,rooms]=codecs;
  const custom=zone.build(zone.id,{...zone.plan,vacuum:f.entity,name:'Custom <img src=x> & "plan"',mapId:'456'});
  custom.actions.push({action:'light.turn_on'});
  await f.hass.callApi('POST',`config/automation/config/${zone.id}`,custom);
  const raw=rooms.build(rooms.id,{...rooms.plan,vacuum:f.entity,name:'Room & <plan>'});
  await f.hass.callApi('POST',`config/automation/config/${rooms.id}`,raw);
  const call=f.hass.callApi;
  f.hass.callApi=async(method,path,...args)=>{
    if(method==='GET' && path.endsWith(rooms.id))throw {status_code:403};
    return call(method,path,...args);
  };
  await card.refreshHaZoneSchedules();
  assert.deepEqual(card._haZoneIssues.map(({id,reason})=>({id,reason})),[{id:zone.id,reason:'unsupported'},{id:rooms.id,reason:'unreadable'}]);
  const html=card.haScheduleIssuesHtml();
  assert.ok(html.includes('Custom &lt;img src=x&gt; &amp; &quot;plan&quot;'));
  assert.ok(html.includes('Room &amp; &lt;plan&gt;'));assert.equal(html.includes('<img'),false);
  for(const codec of codecs)assert.ok(html.includes(`href="/config/automation/edit/${codec.id}"`));
  assert.ok(html.includes(translate('de','This configuration is not supported by the card. Edit it in Home Assistant.')));
  assert.ok(html.includes(translate('de','Could not read this automation. Check its availability and permissions.')));
  assert.equal(card.getScheduleState().enabledCount,1);assert.equal(card.getScheduleState().enabledCountIsMinimum,true);
  f.hass.callApi=call;await card.refreshHaZoneSchedules(true);
  assert.deepEqual(card._haZoneIssues.map(row=>row.id),[zone.id]);
  custom.actions.pop();await f.hass.callApi('POST',`config/automation/config/${zone.id}`,custom);
  await card.refreshHaZoneSchedules(true);
  assert.equal(card.haScheduleIssuesHtml(),'');assert.equal(card.getScheduleState().enabledCount,2);
  assert.equal(card.getScheduleState().enabledCountIsMinimum,false);
  f.hass.user={id:'viewer',is_admin:false};await card.refreshHaZoneSchedules();
  assert.deepEqual(card._haZoneIssues,[]);assert.equal(card.haScheduleIssuesHtml(),'');
});

test('HA diagnostics fall back to the stable ID when a pending automation has no entity name',async()=>{
  const f=fixture(),{card}=f,id=codecs[0].id;
  await card.refreshHaZoneSchedules();card._haZonePendingIds.add(id);
  await card.refreshHaZoneSchedules(true);
  assert.equal(card._haZoneIssues[0].name,id);assert.ok(card.haScheduleIssuesHtml().includes(id));
});

test('mixed schedule badges distinguish exact counts, known lower bounds, unavailable data and map scope',()=>{
  const exactNative={supported:true,available:true,inSync:true,enabledCount:3,schedules:[{enabled:true}]};
  const exactHa={supported:true,available:true,complete:true,schedules:[{enabled:true,enabledKnown:true}],entities:[]};
  const scenarios=[
    {native:exactNative,ha:exactHa,count:4,minimum:false},
    {native:exactNative,ha:{...exactHa,complete:false},count:4,minimum:true},
    {native:{...exactNative,enabledCount:null,schedules:[{enabled:true},{enabled:true},{enabled:false}]},ha:exactHa,count:3,minimum:true},
    {native:{supported:false,schedules:[]},ha:{...exactHa,complete:false,schedules:[]},count:0,minimum:true},
    {native:exactNative,ha:{...exactHa,schedules:[{enabled:false,enabledKnown:false}]},count:3,minimum:true},
    {native:{...exactNative,available:false},ha:exactHa,count:1,minimum:true},
    {native:{...exactNative,available:false},ha:{...exactHa,available:false,complete:false},count:null,minimum:false},
  ];
  for(const {native,ha,count,minimum} of scenarios){
    const state=scheduleCardMethods.getScheduleState.call({nativeScheduleState:()=>native,haZoneScheduleState:()=>ha,
      adapter:{roomContext:()=> 'map-a',mapId:()=> '123'},config:{entity:'vacuum.robot'},_hass:{},registry:[]});
    assert.equal(state.enabledCount,count);assert.equal(state.enabledCountIsMinimum,minimum);
  }
});
