// Browser-local estimate, never robot-reported progress or a completion signal.
export function createSessionEstimate(minutes, context, telemetry, now = Date.now()) {
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  return {version:1, context, totalMs:minutes * 60000, elapsedMs:0, updatedAt:now,
    phase:telemetry.phase, signature:telemetry.signature};
}
export function advanceSessionEstimate(record, telemetry, now = Date.now()) {
  if (!record) return null;
  // Attribute-only transitions (dock activity, connection) have no reliable time.
  // Stop at the last observation rather than charging unknown time to cleaning.
  let end = now;
  if (record.signature !== telemetry.signature || record.phase !== telemetry.phase) {
    end = Number.isFinite(telemetry.changedAt) && telemetry.changedAt >= record.updatedAt
      ? Math.min(now, telemetry.changedAt) : record.updatedAt;
  }
  return {...record, elapsedMs:record.elapsedMs + (record.phase === 'running' ? Math.max(0,end-record.updatedAt) : 0),
    updatedAt:Math.max(record.updatedAt,now), phase:telemetry.phase, signature:telemetry.signature,
    disconnected:false, resumePhase:null};
}
// Accept the timestamp string used by the first test build as well as epoch ms.
function normalizedEstimateSignature(signature) {
  try {
    const parts = JSON.parse(signature);
    if (!Array.isArray(parts) || parts.length !== 3) return signature;
    const timestamp = typeof parts[1] === 'number' ? parts[1] : Date.parse(parts[1]);
    return Number.isFinite(timestamp) ? JSON.stringify([parts[0],timestamp,parts[2]]) : signature;
  } catch { return signature; }
}
export function restoreSessionEstimate(raw, context, telemetry, now = Date.now()) {
  const phase = raw?.disconnected === true && raw.phase === 'waiting' ? raw.resumePhase : raw?.phase;
  if (!raw || raw.version !== 1 || raw.context !== context || !telemetry.signature
      || normalizedEstimateSignature(raw.signature) !== normalizedEstimateSignature(telemetry.signature) || phase !== telemetry.phase
      || !['running','paused'].includes(phase)
      || !Number.isFinite(raw.totalMs) || raw.totalMs <= 0
      || !Number.isFinite(raw.elapsedMs) || raw.elapsedMs < 0
      || !Number.isFinite(raw.updatedAt) || raw.updatedAt > now
      || now - raw.updatedAt > 24 * 60 * 60000) return null;
  return advanceSessionEstimate({...raw,signature:telemetry.signature},telemetry,now);
}
export function sessionEstimateDisplay(record) {
  const remaining = Math.max(0, record.totalMs - record.elapsedMs);
  const seconds = Math.ceil(remaining / 1000);
  return {remaining, percent:Math.max(0,Math.min(100,remaining/record.totalMs*100)),
    time:`${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`};
}

export const sessionEstimateCardMethods = {
  estimateContext() {
    return JSON.stringify([this.adapter.id, this.config.entity,
      this.adapter.roomContext(this._hass,this.config.entity,this.registry)]);
  },
  clearCleaningEstimate() {
    if (this._cleaningEstimate && this._cleaningEstimateKey) {
      try { sessionStorage.removeItem(this._cleaningEstimateKey); } catch { /* Storage is optional. */ }
    }
    this._cleaningEstimate = null;
  },
  beginCleaningEstimate(minutes) {
    this.clearCleaningEstimate();
    const telemetry = this.adapter.estimateTelemetry?.(this._hass,this.config.entity);
    if (!telemetry || this._previewDialog) return;
    const context = this.estimateContext();
    this._cleaningEstimateKey = `dyson-planner:estimate:${context}`;
    this._cleaningEstimate = createSessionEstimate(minutes,context,telemetry);
    this._estimateRestoreKey = this._cleaningEstimateKey;
    this.updateCleaningEstimate();
  },
  updateCleaningEstimate() {
    if (!this.config || !this.model || this._previewDialog) return;
    // An observed disconnect holds an existing timer, even during registry reload.
    // A fresh instance must leave the saved snapshot alone until HA is ready.
    if (this._hass?.connected === false) {
      if (this._cleaningEstimate) {
        const record = this._cleaningEstimate;
        // Reload can close the HA connection before the page unloads. Preserve
        // identity but store a held checkpoint, never a running offline interval.
        this._cleaningEstimate = {...record, phase:'waiting', disconnected:true,
          resumePhase:record.disconnected ? record.resumePhase : record.phase,
          updatedAt:Math.max(record.updatedAt,Date.now())};
        try {
          sessionStorage.setItem(this._cleaningEstimateKey,JSON.stringify(this._cleaningEstimate));
        } catch { /* Storage is optional. */ }
        this.paintCleaningEstimate();
      }
      return;
    }
    // A card can receive cached/disconnected HA data before registry loading.

    // Do not consume or delete a saved session until live identity is established.
    if (!this._registryLoaded || this.registryError
        || !this._hass?.states?.[this.config.entity]) return;
    const telemetry = this.adapter.estimateTelemetry?.(this._hass,this.config.entity);
    if (!this._cleaningEstimate && telemetry && (!telemetry.signature
        || this.adapter.mapId?.(this._hass,this.config.entity) == null)) return;
    const context = this.estimateContext();
    const key = `dyson-planner:estimate:${context}`;
    if (this._cleaningEstimate && this._cleaningEstimate.context !== context) this.clearCleaningEstimate();
    if (!telemetry) { this.clearCleaningEstimate(); return; }
    if (!this._cleaningEstimate && this._estimateRestoreKey !== key) {
      try {
        this._cleaningEstimate = restoreSessionEstimate(JSON.parse(sessionStorage.getItem(key)),context,telemetry);
        // Startup snapshots may be incomplete. Retry without deleting the saved
        // record; restore still requires the exact robot, map and state signature.
        if (this._cleaningEstimate) this._estimateRestoreKey = key;
      } catch { /* A missing/corrupt snapshot must not affect robot controls. */ }
    }
    this._cleaningEstimateKey = key;
    if (this._cleaningEstimate) {
      this._cleaningEstimate = advanceSessionEstimate(this._cleaningEstimate,telemetry);
      // Do not recover across unknown offline/error/dock intervals after reload.
      try {
        if (telemetry.signature && ['running','paused'].includes(telemetry.phase))
          sessionStorage.setItem(key,JSON.stringify(this._cleaningEstimate));
        else sessionStorage.removeItem(key);
      } catch { /* Continue the in-memory countdown when storage is disabled. */ }
    }
    this.paintCleaningEstimate();
  },
  cleaningEstimateHtml() {
    return `<div class="cleaning-estimate" hidden><span class="cleaning-estimate-text"></span><div class="cleaning-estimate-track" role="progressbar" aria-label="${this.ht('Estimated cleaning time remaining')}" aria-valuemin="0" aria-valuemax="100"><span></span></div></div>`;
  },
  paintCleaningEstimate() {
    const element = this.shadowRoot.querySelector('.cleaning-estimate');
    if (!element) return;
    const record = this._cleaningEstimate;
    element.hidden = !record;
    const section = element.closest('.session');
    section.classList.toggle('has-countdown',!!record);
    if (!record) return;
    section.hidden = false;
    const {remaining,percent,time} = sessionEstimateDisplay(record);
    const text = remaining > 0 ? this.t('Approx. {time} remaining', {time}) : this.t('Cleaning is taking longer than estimated');
    const label = element.querySelector('.cleaning-estimate-text');
    label.textContent = text; label.title = text;
    const bar = element.querySelector('.cleaning-estimate-track');
    bar.setAttribute('aria-valuenow',String(Math.round(percent)));
    bar.setAttribute('aria-valuetext',text);
    bar.firstElementChild.style.width = `${percent}%`;
    element.classList.toggle('estimate-held', record.phase !== 'running');
  },
};
