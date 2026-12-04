// In-memory HA config API. This fixture never talks to a real HA instance.
export function addHaZoneSchedules(f) {
  f.automations=new Map();f.apiCalls=[];
  f.hass.user={id:'demo-admin',is_admin:true};
  f.hass.services.automation={turn_on:{},turn_off:{}};
  const notify=()=>f.onChange?.();
  let sequence=0;
  f.hass.callApi=async(method,path,body)=>{
    f.apiCalls.push({method,path,body:structuredClone(body)});
    const id=path.split('/').at(-1);
    if(method==='GET') {
      if(!f.automations.has(id))throw Object.assign(new Error('Automation not found'),{status_code:404});
      return structuredClone(f.automations.get(id));
    }
    const entry=Object.entries(f.hass.states).find(([entity,state])=>entity.startsWith('automation.')&&state.attributes.id===id);
    if(method==='DELETE') {
      if(!f.automations.delete(id))throw new Error('Automation not found');
      if(entry)delete f.hass.states[entry[0]];
    } else if(method==='POST') {
      f.automations.set(id,structuredClone({...body,id}));
      const entity=entry?.[0]??`automation.zone_schedule_${++sequence}`;
      f.hass.states[entity]={state:entry?.[1].state??'on',attributes:{id,friendly_name:body.alias},last_updated:String(++sequence)};
    } else throw new Error('Unsupported test API');
    notify();return {result:'ok'};
  };
  const call=f.hass.callService;
  f.hass.callService=async(domain,service,data)=>{
    if(domain!=='automation')return call(domain,service,data);
    if(!['turn_on','turn_off'].includes(service))throw new Error('Unsupported test automation action');
    f.calls.push({domain,service,data:structuredClone(data)});
    const state=f.hass.states[data.entity_id];
    if(!state)throw new Error('Unknown automation');
    state.state=service==='turn_on'?'on':'off';state.last_updated=String(++sequence);notify();
  };
  return f;
}
