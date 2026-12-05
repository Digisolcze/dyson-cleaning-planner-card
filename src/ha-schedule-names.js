import { UiError } from './localize.js';

const haNameWeekdays=['mon','tue','wed','thu','fri','sat','sun'];
const haNameDayLabels=['mo','di','mi','do','fr','sa','so'];

export function haZoneDimensionLabel(rectangle) {
  if(!Array.isArray(rectangle) || rectangle.length!==4)return '';
  const width=Math.round((rectangle[2]-rectangle[0])*100),height=Math.round((rectangle[3]-rectangle[1])*100);
  return Number.isFinite(width) && Number.isFinite(height) && width>0 && height>0 ? `${width} × ${height} cm` : '';
}

const haNameSlug=value=>String(value??'').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-+|-+$/g,'');
export function automaticHaScheduleName(plan) {
  const days=haNameWeekdays.flatMap((day,index)=>plan.days?.includes(day)?[haNameDayLabels[index]]:[]);
  const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(plan.time)?plan.time.replace(':',''):'';
  const zone=plan.targetKind!=='rooms';
  const label=plan.naming?.zoneLabel ?? plan.zoneLabel ?? haZoneDimensionLabel(plan.rectangle);
  const labelMode=plan.naming?.zoneLabelMode ?? plan.zoneLabelMode;
  const destination=zone ? ['zone',haNameSlug(labelMode==='auto'?label.replaceAll(' × ','x').replaceAll(' ',''):label)]
    : (plan.rooms?.map(haNameSlug).filter(Boolean).length?plan.rooms.map(haNameSlug).filter(Boolean):['rooms']);
  const full=['clean',...days,time,...destination].filter(Boolean).join('-');
  // HA names are limited to 100 UTF-16 code units by the existing editor.
  // Truncate complete code points so long Unicode room names remain valid text.
  let name='';for(const character of full){if(name.length+character.length>100)break;name+=character;}
  return name.replace(/-+$/,'');
}

export function validateHaScheduleNaming(naming,zone=false) {
  if(naming===undefined)return undefined;
  const allowed=zone?['nameMode','zoneLabelMode','zoneLabel']:['nameMode'];
  if(!naming || typeof naming!=='object' || Array.isArray(naming) || Object.keys(naming).some(key=>!allowed.includes(key))
    || !['auto','manual'].includes(naming.nameMode)
    || (zone && (!['auto','manual'].includes(naming.zoneLabelMode) || typeof naming.zoneLabel!=='string' || !naming.zoneLabel.trim() || naming.zoneLabel.trim().length>100))) {
    throw new UiError('The schedule name or zone label is invalid.');
  }
  return {nameMode:naming.nameMode,...(zone?{zoneLabelMode:naming.zoneLabelMode,zoneLabel:naming.zoneLabel.trim()}:{})};
}

export function effectiveHaNameMode(plan) {
  return plan.naming?.nameMode==='auto' && plan.name===automaticHaScheduleName(plan)?'auto':'manual';
}
