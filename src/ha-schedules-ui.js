import { haZoneCandidates, readHaZoneAutomation, writeHaZoneAutomation, newHaZoneId, validateHaZonePlan } from './ha-zone-schedules.js';
import { uiMessage } from './localize.js';

export const haScheduleCardMethods = {
  haZoneScheduleSupport() {
    return typeof this._hass?.callApi === 'function' && this.adapter.id === 'dyson_spot_scrub' && !!this.supportsZone;
  },
  haZoneScheduleWritable() {
    return this.haZoneScheduleSupport() && this._hass.user?.is_admin === true && this._hass.connected !== false && !this._previewDialog;
  },
  resetHaZoneSchedules() {
    if(this.scheduleDialog?.source==='ha'){this.scheduleDialog=null;this.scheduleMenu=null;}
    if(['ha','ha_saved'].includes(this.scheduleSending?.request?.source))this.cancelScheduleFeedback();
    this.resetSavedZones?.();
    this._haZoneRevision = (this._haZoneRevision ?? 0)+1;
    this._haZoneConfigs = new Map(); this._haZoneSignature = null; this._haZoneRead = null;
    this._haZoneLoaded = false; this._haZoneError = false; this._haZonePendingIds = new Set();
    this._haZoneDeletedIds = new Set();
    this._haZoneRefreshAgain=false;
  },
  async refreshHaZoneSchedules(force = false) {
    if (!this.haZoneScheduleSupport() || !this.isConnected || this._previewDialog) return;
    const hass = this._hass, config = this.config, connection = hass.connection;
    const access = `${config.entity}:${hass.user?.id}:${hass.user?.is_admin}:${this.adapter.id}`;
    if (this._haZoneAccess !== access || this._haZoneConnection !== connection) {
      this.resetHaZoneSchedules(); this._haZoneAccess = access; this._haZoneConnection = connection;
    }
    // The configuration API is admin-only. Do not retain privileged cached
    // configuration after a user/connection change.
    if (hass.user?.is_admin !== true || hass.connected === false) return;
    if (this._haZoneRead) { if (force) this._haZoneRefreshAgain = true; return this._haZoneRead; }
    const candidates = haZoneCandidates(hass);
    for (const id of this._haZoneDeletedIds ?? []) if (!candidates.some(row => row.id===id)) this._haZoneDeletedIds.delete(id);
    for (const row of candidates) this._haZonePendingIds?.delete(row.id);
    const signature = JSON.stringify(candidates);
    if (!force && signature === this._haZoneSignature) return;
    this._haZoneSignature = signature;
    const revision = this._haZoneRevision;
    const current = () => this.isConnected && this.config === config && this._hass.connection === connection && this._haZoneRevision === revision;
    const ids = [...new Set([...candidates.map(row => row.id),...(this._haZonePendingIds ?? [])])].filter(id => !this._haZoneDeletedIds?.has(id));
    this._haZoneRead = (async () => {
      const configs = new Map();
      let failed = false;
      // Bound concurrent API reads, including when many other robots have plans.
      for (let offset=0;offset<ids.length;offset+=4) {
        const results = await Promise.allSettled(ids.slice(offset,offset+4).map(async id => {
          const raw = await hass.callApi('GET',`config/automation/config/${id}`);
          const plan = readHaZoneAutomation(raw);
          if (!plan) throw new Error('Unsupported managed automation');
          return plan;
        }));
        if (!current()) return;
        results.forEach(result => { if (result.status === 'fulfilled') configs.set(result.value.id,result.value); else failed = true; });
      }
      if (!current()) return;
      this._haZoneConfigs = configs; this._haZoneLoaded = true; this._haZoneError = failed;
    })();
    try { await this._haZoneRead; }
    finally {
      if (current()) {
        this._haZoneRead = null;
        if (this._haZoneRefreshAgain) { this._haZoneRefreshAgain=false; this._haZoneSignature=null; }
        this.update();
      }
    }
  },
  haZoneScheduleState() {
    const supported = this.haZoneScheduleSupport(), writable = this.haZoneScheduleWritable();
    const mapId = String(this.adapter.mapId?.(this._hass,this.config.entity) ?? '');
    const candidates = haZoneCandidates(this._hass), rows = [];
    if (this._hass?.user?.is_admin === true && this._haZoneAccess?.startsWith(this.config.entity+':')
        && this._haZoneConnection === this._hass.connection) {
      for (const plan of this._haZoneConfigs?.values() ?? []) {
        if (plan.vacuum !== this.config.entity || plan.mapId !== mapId) continue;
        const matches = candidates.filter(row => row.id === plan.id);
        const entity = matches.length === 1 ? matches[0] : null;
        rows.push({...plan,entity:entity?.entity,enabled:entity?.state === 'on',
          writable:writable && !!entity && ['on','off'].includes(entity.state),editable:writable && !!entity,
          deleteSupported:writable,roomSelectionKnown:true});
      }
    }
    return {supported,writable,available:supported && this._haZoneLoaded && this._hass.connected !== false,
      complete:this._haZoneLoaded && !this._haZoneError, schedules:rows,entities:candidates.map(row=>row.id)};
  },
  scheduleByToken(token) {
    return this.scheduleDialog?.zoneKind==='saved' ? this.savedZoneById(token)
      : this.getScheduleState().schedules.find(row => String(row.id) === String(token));
  },
  scheduleCanWrite(schedule) { return schedule?.source === 'ha' ? !!schedule.writable : !!this.nativeScheduleState().writable; },
  scheduleCanEdit(schedule) { return schedule?.source === 'ha' ? !!schedule.editable : !!this.nativeScheduleState().writable; },
  scheduleCanDelete(schedule) { return schedule?.source === 'ha' ? !!schedule.deleteSupported : !!this.nativeScheduleState().deleteSupported && !!this.nativeScheduleState().writable; },
  scheduleDialogWritable() {
    return this.scheduleDialog?.source === 'ha' ? this.haZoneScheduleWritable() : !!this.nativeScheduleState().writable;
  },
  openHaZoneSchedule(id, zonePlan, mode = 'edit', zoneKind = 'schedule') {
    if (!this.haZoneScheduleWritable() || this.busy || this._mapRequest || this.scheduleSending || this.view.active || !this.isConnected) return;
    const schedule = id ? zoneKind==='saved' ? this.savedZoneById(id) : this.scheduleByToken(id) : null;
    if (id && (!schedule || schedule.source !== 'ha' || !this.scheduleCanEdit(schedule))) return;
    const plan = schedule ?? zonePlan;
    if (!plan || plan.mapId !== String(this.adapter.mapId(this._hass,this.config.entity))) return;
    const context = this.adapter.roomContext(this._hass,this.config.entity,this.registry);
    this.closeScheduleMenu();
    this.scheduleDialog = {id,source:'ha',zoneKind,mode,name:schedule?.name ?? '',days:[...(schedule?.days ?? [])],
      time:schedule?.time ?? '',zonePlan:structuredClone({mapId:plan.mapId,rectangle:plan.rectangle,settings:plan.settings}),
      zoneReady:false,baseline:schedule?.raw,entity:schedule?.entity,config:this.config,context};
    this.render();
    this.shadowRoot.querySelector(mode === 'delete' ? '[data-focus="schedule-cancel"]' : '[data-focus="schedule-name"]')?.focus({preventScroll:true});
  },
  updateScheduleZoneEditor() {
    const editor = this.shadowRoot.querySelector('[data-schedule-zone]'), dialog = this.scheduleDialog;
    if (!editor || dialog?.source !== 'ha') return;
    editor.inert=!!this.scheduleSending;
    editor.setOptions({hass:this._hass,vacuum:this.config.entity,adapter:this.adapter,camera:this.model.cameraEntity,
      trusted:this.adapter.trustedCamera(this.registry,this.config.entity,this.model.cameraEntity),
      dimensionUnit:this.config.zone_dimension_unit,supported:this.supportsZone,capabilities:this.adapter.zoneDeviceOptions(this.model.rooms),
      theme:this.config.theme,rotation:this.mapRotation,language:this.language,preview:!!this._previewDialog,
      editorOnly:true,editorPlan:dialog.zonePlan});
    dialog.zoneReady=editor.exportReady();
  },
  async submitHaZoneSchedule(id, enabled) {
    const dialog = enabled === undefined ? this.scheduleDialog : null;
    const schedule = this.scheduleByToken(dialog?.id ?? id);
    if (!this.haZoneScheduleWritable() || this.scheduleSending || this.busy || this._mapRequest || !this.isConnected || this.view.active) return;
    if (dialog && (dialog.source !== 'ha' || dialog.config !== this.config || dialog.context !== this.getScheduleState().context)) return;
    const kind = !dialog ? 'toggle' : dialog.mode === 'delete' ? 'delete' : dialog.id ? 'edit' : 'create';
    if (kind !== 'create' && (!schedule || schedule.source !== 'ha'
        || !(kind==='toggle' ? this.scheduleCanWrite(schedule) : kind==='delete' ? this.scheduleCanDelete(schedule) : this.scheduleCanEdit(schedule)))) return;
    let plan;
    try {
      if (kind === 'create' || kind === 'edit') {
        this.updateScheduleZoneEditor();
        if (!dialog.zoneReady || dialog.timePicker) return;
        plan = validateHaZonePlan({...dialog.zonePlan,vacuum:this.config.entity,name:dialog.name,days:dialog.days,time:dialog.time});
      } else plan = {enabled};
    } catch (error) { dialog.error=error; this.updateScheduleDialog(); return; }
    const config=this.config,detach=this._detachRevision,context=this.getScheduleState().context;
    const request={source:'ha',kind,id:dialog?.id ?? id ?? newHaZoneId(),context,...(kind==='create'?{enabled:true}:{}),
      ...(kind === 'toggle' ? {enabled} : kind === 'delete' ? {} : {name:plan.name,zone:plan,days:plan.days,time:plan.time})};
    const operation={request,config,detach,progress:dialog ? uiMessage(kind === 'delete' ? 'Deleting schedule …' : 'Saving schedule …') : null};
    const current=()=>this.isConnected && this.config===config && this._detachRevision===detach && !operation.cancelled
      && this.getScheduleState().context===context && this.haZoneScheduleWritable();
    this.clearScheduleNotice();this._scheduleUnconfirmed=null;this.scheduleSending=operation;
    this.message=operation.progress ?? '';this.error=false;this._dismissedNotice='';if(dialog)dialog.error='';this.render();
    try {
      await writeHaZoneAutomation(this._hass,{kind,id:request.id,plan,baseline:dialog?.baseline ?? schedule?.raw,entity:schedule?.entity},current);
      if (!current()) return;
      if (kind === 'delete') {
        this._haZoneConfigs.delete(request.id);this._haZonePendingIds.delete(request.id);
        this._haZoneDeletedIds.add(request.id);
      } else if (kind !== 'toggle') this._haZonePendingIds.add(request.id);
      await this.refreshHaZoneSchedules(true);
      if (!current()) return;
      this.scheduleDialog=null;this.render();
      const result=await this.waitForScheduleConfirmation(operation);
      if (!current() || result==='cancelled') return;
      if(result==='confirmed')this.showScheduleSuccess(kind);
      else {
        const notice=uiMessage('The change has not been confirmed by Home Assistant. Check the automation before trying again.');
        this._scheduleUnconfirmed={request,config,detach,notice};this.message=notice;this.error=true;
      }
    } catch(error) {
      if(!current())return;
      const detail=error instanceof Error ? error : new Error(error?.body?.message ?? error?.message ?? error?.error ?? 'Home Assistant rejected the request.');
      const message=uiMessage('HA schedule request failed. Check the automation before trying again. {error}',{error:detail});
      if(dialog)dialog.error=message;this.message=message;this.error=true;
    } finally {
      if(this.scheduleSending===operation){this.scheduleSending=null;if(this.isConnected && this.config===config)this.render();}
    }
  },
};
