'use strict';

/* global ac */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TABS = ['mirror', 'track', 'apps', 'files', 'notifications', 'shell', 'tools', 'controls', 'automate', 'network', 'camera', 'walkie', 'comms', 'gallery', 'broadcast'];

const state = {
  info: null, devices: [], current: null, devicesSig: '',
  activeTab: 'mirror', mirroring: false, mirrorStarting: false,
  frameCount: 0, lastFps: 0, fpsHistory: [], trackTimer: null,
  filesDir: '/sdcard', apps: [], shellHistory: [], shellHistIdx: -1,
  trackData: null, prevTraffic: null, history: { samples: [], locations: [] }, historyClearedAt: 0,
  agentOnline: false, agentInfo: null, lastSync: '',
  logcatLive: false, logcatRaw: [],
  paletteOpen: false, paletteFiltered: [], paletteIdx: 0,
  controls: null, controlsBusy: false, controlsLoadedFor: null,
  automations: [], autoMeta: null, audit: [],
  lan: null, netInfo: null, netScanning: false,
  notifs: [], notifSource: '', otpHistory: JSON.parse(localStorage.getItem('dargo.otp') || '[]'),
};

// ---------------------------------------------------------------- helpers ---

let toastTimer = null;
function toast(msg, type = '') {
  const t = $('#toast');
  const bar = $('.toast-bar', t);
  t.className = 'toast';
  $('#toastMsg').textContent = String(msg ?? '').slice(0, 600);
  if (bar) { bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = ''; }
  void t.offsetWidth;
  t.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.add('hidden'); }, 4200);
}

function errMsg(e) {
  if (!e) return 'Unknown error';
  const s = String(e.message || e);
  return s.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
}

function nowHMS() { return new Date().toLocaleTimeString([], { hour12: false }); }

function fmtBytes(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Number(n), i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function fmtUptime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function fmtTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function askText(title, placeholder, value = '') {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'modal-overlay';
    ov.innerHTML = `<div class="modal">
      <h3>${esc(title)}</h3>
      <input id="mInput" placeholder="${esc(placeholder)}" value="${esc(value)}" spellcheck="false" />
      <div class="modal-actions"><button id="mCancel">Cancel</button><button id="mOk" class="primary">OK</button></div>
    </div>`;
    document.body.appendChild(ov);
    const inp = $('#mInput', ov);
    inp.focus(); inp.select();
    const done = (v) => { ov.remove(); resolve(v); };
    $('#mOk', ov).onclick = () => done(inp.value);
    $('#mCancel', ov).onclick = () => done(null);
    ov.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') done(inp.value);
      if (e.key === 'Escape') done(null);
    });
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) done(null); });
  });
}

function askMultiline(title, value = '', placeholder = '') {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'modal-overlay';
    ov.innerHTML = `<div class="modal wide">
      <h3>${esc(title)}</h3>
      <textarea id="mText" spellcheck="false" placeholder="${esc(placeholder)}"></textarea>
      <div class="modal-actions"><button id="mCancel">Cancel</button><button id="mOk" class="primary">Save to device</button></div>
    </div>`;
    document.body.appendChild(ov);
    const ta = $('#mText', ov);
    ta.value = value == null ? '' : String(value);
    ta.focus();
    const done = (v) => { ov.remove(); resolve(v); };
    $('#mOk', ov).onclick = () => done(ta.value);
    $('#mCancel', ov).onclick = () => done(null);
    ov.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') done(null);
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) done(ta.value);
    });
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) done(null); });
  });
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(String(text));
      return true;
    }
  } catch (_) { /* fall through to legacy path */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = String(text);
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) { return false; }
}

function needDevice() {
  if (!state.current) { toast('No device selected. Connect a device first.', 'error'); return false; }
  return true;
}

function currentDevice() { return state.devices.find((d) => d.serial === state.current) || null; }

function transportOf(d) {
  if (!d) return '—';
  const s = d.serial || '';
  if (d.kind === 'network' || s.includes(':') || /_adb-tls-/.test(s)) return 'wifi';
  if (d.kind === 'emulator' || s.startsWith('emulator-')) return 'emulator';
  return 'usb';
}

// --------------------------------------------------------------- chrome ---

function renderChrome() {
  const d = currentDevice();
  const kind = d ? transportOf(d) : '—';
  const ag = state.agentOnline ? 'online' : 'offline';
  const set = (id, text) => { const el = $('#' + id); if (el) el.textContent = text; };
  $('#chipLed')?.classList.toggle('on', !!d);
  $('#devLed')?.classList.toggle('on', !!d);
  set('sideLink', d ? `${kind} adb` : 'offline');
  set('sideAgent', ag);
  set('topAgent', ag);
  set('topLink', kind);
  set('topMirror', state.mirroring ? 'live' : 'idle');
  set('stAgent', `agent ${ag}`);
  set('sideDevice', d ? `${d.model || d.serial}` : (state.devices.length ? `${state.devices.length} device(s) unavailable` : 'No device linked'));
  const fg = state.trackData?.foreground?.package;
  set('stFg', `foreground ${fg || '—'}`);
  set('stSync', state.lastSync ? `last sync ${state.lastSync}` : 'last sync —');
  let t = 'standby';
  if (d) t = state.mirroring ? `mirroring · ${d.model || d.serial}` : `${state.activeTab} · ${d.model || d.serial}`;
  set('stText', t);
  $('#stDot')?.classList.toggle('on', !!d);
}

// -------------------------------------------------------- devices / topbar ---

async function refreshDevices(silent = false) {
  try {
    const { devices, current } = await ac.devices.list();
    const sig = JSON.stringify(devices.map((d) => [d.serial, d.state, d.model]));
    const changed = sig !== state.devicesSig || current !== state.current;
    state.devices = devices;
    state.devicesSig = sig;
    const prevCurrent = state.current;
    state.current = current;
    state.lastSync = nowHMS();
    renderDeviceSelect();
    renderChrome();
    if (changed && !silent) await onDeviceChanged(prevCurrent !== current);
    if (changed && silent && prevCurrent !== current) await onDeviceChanged(true);
  } catch (e) {
    if (!silent) toast(errMsg(e), 'error');
  }
}

function renderDeviceSelect() {
  const sel = $('#deviceSelect');
  const usable = state.devices.filter((d) => d.state === 'device');
  if (!usable.length) {
    const others = state.devices.map((d) => `${d.serial} (${d.state})`).join(', ');
    sel.innerHTML = `<option value="">— no usable device${others ? ` — ${esc(others)}` : ''} —</option>`;
    return;
  }
  sel.innerHTML = usable.map((d) => {
    const name = d.model || d.device || d.serial;
    return `<option value="${esc(d.serial)}" ${d.serial === state.current ? 'selected' : ''}>${esc(name)} — ${transportOf(d).toUpperCase()} — ${esc(d.serial)}</option>`;
  }).join('');
}

async function onDeviceChanged(isNewDevice) {
  if (state.mirroring || state.mirrorStarting) await stopMirror();
  stopLogcatLive();
  state.prevTraffic = null;
  if (state.paletteOpen) closePalette();
  if (!state.current) { clearDeviceViews(); return; }
  state.trackData = null;
  renderChrome();
  await refreshActiveTab();
  refreshAgentStatus(true).catch(() => {});
}

function clearDeviceViews() {
  state.agentOnline = false; state.agentInfo = null; state.trackData = null;
  state.history = { samples: [], locations: [] }; state.controls = null; state.controlsLoadedFor = null;
  const img = $('#mirrorImg'); img.classList.remove('live'); img.removeAttribute('src');
  $('#mirrorPlaceholder').style.display = '';
  $('#hudLive')?.classList.remove('on');
  $('#hudFps').textContent = '0 fps';
  $('#trackGrid').innerHTML = '<div class="card c-empty"><div class="placeholder small">No device selected.</div></div>';
  const rb = $('#readoutBody');
  if (rb) rb.innerHTML = '<div class="ro-line"><span class="ro-k">sys</span><span class="ro-v muted">waiting for a device…</span></div>';
  $('#appsTable tbody').innerHTML = '';
  $('#appsCount').textContent = '';
  $('#filesTable tbody').innerHTML = '';
  $('#notifList').innerHTML = '';
  $('#notifMeta').textContent = '';
  const pill = $('#agentPill'); if (pill) { pill.className = 'badge off'; pill.textContent = 'no device'; }
  const out = $('#agentOut'); if (out) out.classList.add('hidden');
  stopTrackAuto();
  if (typeof window.dargoReset === 'function') { try { window.dargoReset(); } catch (_) {} }
  renderChrome();
}

async function refreshActiveTab() {
  const tab = state.activeTab;
  try {
    if (tab === 'mirror') { if (state.current && !state.mirroring) await startMirror(); }
    else if (tab === 'track') { await refreshTrack(); startTrackAuto(); }
    else if (tab === 'apps') await loadApps();
    else if (tab === 'files') await loadFiles(state.filesDir);
    else if (tab === 'notifications') await loadNotifs();
    else if (tab === 'tools') await refreshAgentStatus();
    else if (tab === 'controls') await loadControls();
    else if (tab === 'automate') await loadAutomations();
    else if (tab === 'network') await initNetwork();
    else if (tab === 'camera') { await dargoRefreshCaptures(); await dargoScreenStatus(); }
    else if (tab === 'walkie') dargoWalkieStatus();
    else if (tab === 'comms') await dargoCommsRefresh();
    else if (tab === 'gallery') { /* user presses Load media */ }
    else if (tab === 'broadcast') await dargoBroadcastTargets();
  } catch (e) { toast(errMsg(e), 'error'); }
}

// -------------------------------------------------------------------- tabs ---

function switchTab(tab) {
  if (!TABS.includes(tab) || tab === state.activeTab) return;
  const prev = state.activeTab;
  state.activeTab = tab;
  $$('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach((s) => s.classList.toggle('active', s.id === `tab-${tab}`));
  if (prev === 'mirror' && state.mirroring) stopMirror();
  if (prev === 'shell') stopLogcatLive();
  if (prev === 'track') stopTrackAuto();
  if (tab === 'track') { refreshTrack().catch((e) => toast(errMsg(e), 'error')); startTrackAuto(); }
  if (tab === 'mirror' && state.current && !state.mirroring) startMirror().catch((e) => toast(errMsg(e), 'error'));
  if (tab === 'apps') loadApps().catch((e) => toast(errMsg(e), 'error'));
  if (tab === 'files') loadFiles(state.filesDir).catch((e) => toast(errMsg(e), 'error'));
  if (tab === 'notifications') loadNotifs().catch((e) => toast(errMsg(e), 'error'));
  if (tab === 'tools') refreshAgentStatus();
  if (tab === 'controls') loadControls().catch((e) => toast(errMsg(e), 'error'));
  if (tab === 'automate') loadAutomations().catch((e) => toast(errMsg(e), 'error'));
  if (tab === 'network') initNetwork().catch((e) => toast(errMsg(e), 'error'));
  if (tab === 'camera') { dargoRefreshCaptures().catch(() => {}); dargoScreenStatus().catch(() => {}); }
  if (tab === 'walkie') dargoWalkieStatus();
  if (tab === 'comms') dargoCommsRefresh().catch((e) => toast(errMsg(e), 'error'));
  if (tab === 'broadcast') dargoBroadcastTargets().catch(() => {});
  if (prev === 'camera') { if (typeof dargoCamClose === 'function') { dargoCamClose(true).catch(() => {}); } }
  if (prev === 'walkie') { if (typeof dargoWalkieDisconnect === 'function') dargoWalkieDisconnect(); }
  renderChrome();
}

async function refreshAgentStatus(silent = false) {
  const pill = $('#agentPill');
  const out = $('#agentOut');
  if (!state.current) {
    state.agentOnline = false; state.agentInfo = null;
    if (pill) { pill.className = 'badge off'; pill.textContent = 'no device'; }
    renderChrome();
    return;
  }
  try {
    const r = await ac.agentApi.status();
    state.agentOnline = !!(r && r.online);
    state.agentInfo = r && r.online ? r.info : null;
    if (pill && out) {
      if (r.online && r.info) {
        const i = r.info;
        pill.className = 'badge on';
        pill.textContent = `online · v${i.version}`;
        out.textContent = [
          `Agent on ${i.manufacturer} ${i.model} — Android ${i.android} (API ${i.sdk})`,
          `Endpoint: http://${i.ip || 'device'}:${i.port}  →  forwarded to 127.0.0.1:18765`,
          `Battery: ${i.battery}%   Location permission: ${i.locationPermission ? 'granted' : 'missing'}`,
          `Notification access: ${i.notificationAccess ? 'connected' : 'not connected'}   Notifications captured: ${i.notificationCount}`,
        ].join('\n');
      } else {
        pill.className = 'badge off';
        pill.textContent = 'offline';
        out.textContent = 'Agent not answering on port 8765.\nPress "Install & set up agent" (bundled APK) or "Open on phone", then Refresh status.';
      }
      out.classList.remove('hidden');
    }
  } catch (e) {
    state.agentOnline = false;
    if (pill) { pill.className = 'badge warn'; pill.textContent = 'error'; }
    if (!silent) toast(errMsg(e), 'error');
  }
  renderChrome();
}

// ------------------------------------------------------------------ mirror ---

let frameUnsub = null;
function bindMirrorEvents() {
  if (frameUnsub) frameUnsub();
  frameUnsub = ac.onMirrorFrame((f) => {
    const img = $('#mirrorImg');
    img.src = f.dataUrl;
    img.classList.add('live');
    state.frameCount++;
    $('#hudErr')?.classList.add('hidden');
  });
  ac.onMirrorStats((s) => {
    state.lastFps = s.fps;
    const fpsEl = $('#hudFps'); if (fpsEl) fpsEl.textContent = `${s.fps} fps`;
    const resEl = $('#hudRes'); if (resEl) resEl.textContent = `${s.width}×${s.height}`;
    state.fpsHistory.push(s.fps);
    if (state.fpsHistory.length > 30) state.fpsHistory.shift();
    drawFpsSpark();
  });
  ac.onMirrorError((m) => {
    const el = $('#hudErr');
    if (el) { el.textContent = String(m).slice(0, 80); el.classList.remove('hidden'); }
  });
}

function drawFpsSpark() {
  const cv = $('#fpsSpark'); if (!cv) return;
  const ctx = cv.getContext('2d');
  const w = cv.width, h = cv.height;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(111,138,166,.28)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, h - 4.5); ctx.lineTo(w, h - 4.5); ctx.stroke();
  const data = state.fpsHistory;
  if (data.length < 2) return;
  const max = Math.max(4, ...data);
  const step = w / 30;
  const offset = 30 - data.length;
  const pts = data.map((v, i) => [(offset + i) * step, h - 5 - (v / max) * (h - 11)]);
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(45,212,187,.34)');
  grad.addColorStop(1, 'rgba(45,212,187,0)');
  ctx.beginPath();
  ctx.moveTo(pts[0][0], h - 5);
  for (const [x, y] of pts) ctx.lineTo(x, y);
  ctx.lineTo(pts[pts.length - 1][0], h - 5);
  ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = '#5eead4'; ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.stroke();
  const [lx, ly] = pts[pts.length - 1];
  ctx.beginPath(); ctx.arc(lx, ly, 2.2, 0, Math.PI * 2); ctx.fillStyle = '#a7f3e4'; ctx.fill();
}

function applyAspect(size) {
  const bezel = $('#phoneBezel');
  if (bezel && size && size.width && size.height) bezel.style.setProperty('--ar', String(size.width / size.height));
}

async function applyQuality() {
  const b = $('#qualitySeg button.on');
  const q = Number(b ? b.dataset.q : 520);
  await ac.mirror.setQuality({ maxWidth: q, intervalMs: q <= 400 ? 160 : q <= 560 ? 220 : 320 });
}

async function startMirror() {
  if (!needDevice()) return;
  if (state.mirroring || state.mirrorStarting) return;
  state.mirrorStarting = true;
  const st = $('#mirrorStatus'); if (st) st.textContent = 'starting…';
  try {
    const size = await ac.mirror.start();
    state.mirroring = true;
    applyAspect(size);
    $('#hudRes').textContent = `${size.width}×${size.height}`;
    $('#mirrorStatus').textContent = 'live';
    $('#hudLive')?.classList.add('on');
    $('#hudErr')?.classList.add('hidden');
    const btn = $('#btnMirrorToggle');
    btn.textContent = '■ Stop mirror';
    btn.classList.remove('primary');
    await applyQuality();
  } catch (e) {
    toast(errMsg(e), 'error');
    if (st) st.textContent = 'failed';
  } finally {
    state.mirrorStarting = false;
    renderChrome();
  }
}

async function stopMirror() {
  state.mirroring = false;
  state.mirrorStarting = false;
  state.fpsHistory = [];
  try { await ac.mirror.stop(); } catch (_) {}
  const img = $('#mirrorImg'); img.classList.remove('live'); img.removeAttribute('src');
  $('#mirrorPlaceholder').style.display = '';
  $('#hudLive')?.classList.remove('on');
  const fps = $('#hudFps'); if (fps) fps.textContent = '0 fps';
  $('#hudErr')?.classList.add('hidden');
  const btn = $('#btnMirrorToggle');
  if (btn) { btn.textContent = '▶ Start mirror'; btn.classList.add('primary'); }
  const st = $('#mirrorStatus'); if (st) st.textContent = 'idle';
  drawFpsSpark();
  renderChrome();
}

function toggleStageFull(force) {
  const layout = $('.mirror-layout'); if (!layout) return;
  const on = force != null ? force : !layout.classList.contains('stage-full');
  layout.classList.toggle('stage-full', on);
  const btn = $('#btnMirrorFull');
  if (btn) { btn.textContent = on ? '⤡' : '⤢'; btn.title = on ? 'Exit fullscreen stage (Esc)' : 'Fullscreen stage'; }
  setTimeout(drawFpsSpark, 40);
}

function ripple(x, y, kind) {
  const bezel = $('#phoneBezel'); if (!bezel) return;
  const el = document.createElement('span');
  el.className = `tap-ripple ${kind || 'tap'}`;
  el.style.left = `${(x * 100).toFixed(2)}%`;
  el.style.top = `${(y * 100).toFixed(2)}%`;
  bezel.appendChild(el);
  setTimeout(() => el.remove(), 520);
}

function bindMirrorInteraction() {
  const img = $('#mirrorImg');
  let drag = null;
  const norm = (e) => {
    const r = img.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };
  img.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    img.setPointerCapture(e.pointerId);
    drag = { start: norm(e), t0: Date.now(), moved: false };
    e.preventDefault();
  });
  img.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = norm(e);
    const r = img.getBoundingClientRect();
    if (Math.hypot((p.x - drag.start.x) * r.width, (p.y - drag.start.y) * r.height) > 7) drag.moved = true;
  });
  img.addEventListener('pointerup', async (e) => {
    if (!drag) return;
    const d = drag; drag = null;
    const p = norm(e);
    try {
      if (!d.moved) {
        ripple(p.x, p.y, 'tap');
        await ac.input.tap(p.x, p.y);
      } else {
        const dur = Math.max(80, Math.min(1500, Date.now() - d.t0));
        ripple(d.start.x, d.start.y, 'swipe');
        await ac.input.swipe(d.start.x, d.start.y, p.x, p.y, dur);
      }
    } catch (err) { toast(errMsg(err), 'error'); }
  });
  img.addEventListener('pointercancel', () => { drag = null; });
  img.addEventListener('contextmenu', (e) => e.preventDefault());
  img.addEventListener('dragstart', (e) => e.preventDefault());
}

function bindMirrorControls() {
  $('#btnMirrorToggle').addEventListener('click', () => {
    if (state.mirroring) stopMirror();
    else startMirror();
  });
  $('#btnMirrorFull').addEventListener('click', () => toggleStageFull());
  $('#qualitySeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-q]'); if (!b) return;
    $$('#qualitySeg button').forEach((x) => x.classList.toggle('on', x === b));
    applyQuality().catch(() => {});
  });

  const sendText = async () => {
    const inp = $('#textInput');
    const t = inp.value;
    if (!t) return;
    if (!needDevice()) return;
    try {
      await ac.input.text(t);
      inp.value = '';
      inp.focus();
    } catch (e) { toast(errMsg(e), 'error'); }
  };
  $('#btnSendText').addEventListener('click', sendText);
  $('#textInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendText(); });

  $$('[data-quick]').forEach((b) => b.addEventListener('click', async () => {
    if (!needDevice()) return;
    const q = b.dataset.quick;
    try {
      if (q === 'url') {
        const url = await askText('Open URL on device', 'https://example.com');
        if (!url) return;
        const safe = /^[a-z][a-z0-9+.-]*:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
        await ac.shell(`am start -a android.intent.action.VIEW -d '${safe.replace(/'/g, '')}'`);
        toast('Opened on device', 'ok');
      } else if (q === 'unlock') {
        await ac.input.swipe(0.5, 0.85, 0.5, 0.25, 180);
        await ac.input.key('menu');
        toast('Unlock keys sent', 'ok');
      } else if (q === 'screenshot') {
        const r = await ac.tools.screenshot();
        if (!r.canceled) toast(`Saved ${r.savedTo}`, 'ok');
      }
    } catch (e) { toast(errMsg(e), 'error'); }
  }));
}

// ------------------------------------------------------------------ track ---

const roLine = (k, v) => `<div class="ro-line"><span class="ro-k">${esc(k)}</span><span class="ro-v">${v}</span></div>`;

async function refreshTrack() {
  if (!state.current) { $('#trackGrid').innerHTML = '<div class="card c-empty"><div class="placeholder small">No device selected.</div></div>'; return; }
  const s = await ac.track();
  const net = s.network || {};
  const now = { rx: net.rxBytes, tx: net.txBytes, t: s.ts };
  if (state.prevTraffic && now.t > state.prevTraffic.t && now.rx != null && now.tx != null) {
    const dt = (now.t - state.prevTraffic.t) / 1000;
    net.trafficRate = {
      rx: Math.max(0, (now.rx - state.prevTraffic.rx) / dt),
      tx: Math.max(0, (now.tx - state.prevTraffic.tx) / dt),
    };
  }
  state.prevTraffic = now;
  state.trackData = s;
  state.lastSync = nowHMS();
  try {
    const hist = await ac.history.get();
    if (hist && Array.isArray(hist.samples)) state.history = hist;
  } catch (_) { /* history is optional */ }
  renderTrack(s);
  renderChrome();
}

function batteryColor(pct) {
  if (pct == null) return '';
  if (pct <= 15) return 'low';
  if (pct <= 35) return 'mid';
  return '';
}

function parseSize(str) {
  if (!str) return null;
  const m = String(str).match(/([\d.]+)\s*([KMGTP]?)/i);
  if (!m) return null;
  const mult = { '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4, P: 1024 ** 5 }[m[2].toUpperCase()];
  return Number(m[1]) * mult;
}

function renderTrack(s) {
  const b = s.battery || {};
  const net = s.network || {};
  const fg = s.foreground || {};
  const loc = s.location;
  const mem = s.memory || {};
  const dev = s.device || {};
  const ag = s.agent || null;
  const cards = [];

  cards.push(`<div class="card">
    <h3>Device</h3>
    <div class="kv">
      <div class="k">Model</div><div class="v">${esc(dev.model)} ${dev.manufacturer ? `(${esc(dev.manufacturer)})` : ''}</div>
      <div class="k">Android</div><div class="v">${esc(dev.android)} (API ${esc(dev.sdk)})</div>
      <div class="k">Serial</div><div class="v mono">${esc(dev.serial)}</div>
      <div class="k">Uptime</div><div class="v">${fmtUptime(s.uptimeSeconds)}</div>
      <div class="k">Screen</div><div class="v">${s.screen?.on ? '<span class="pill green">ON</span>' : '<span class="pill gray">OFF</span>'} ${esc(s.screen?.wakefulness || '')}</div>
      <div class="k">Companion</div><div class="v">${ag ? `<span class="pill green">Agent online</span> <span class="muted small">notif. access ${ag.notificationAccess ? 'on' : 'off'}${ag.ip ? ` · ${esc(ag.ip)}:${ag.port}` : ''}</span>` : '<span class="pill gray">Agent offline</span> <span class="muted small">(adb-only mode)</span>'}</div>
    </div>
  </div>`);

  cards.push(`<div class="card">
    <h3>Battery</h3>
    <div class="big-num">${b.level != null ? `${b.level}%` : '—'}</div>
    <div class="meter ${batteryColor(b.level)}"><i style="width:${Math.max(0, Math.min(100, b.level || 0))}%"></i></div>
    <div class="kv">
      <div class="k">Status</div><div class="v">${esc(b.status)}${b.plugged ? ' · plugged' : ''}</div>
      <div class="k">Health</div><div class="v">${esc(b.health)}</div>
      <div class="k">Temperature</div><div class="v">${b.temperature != null ? `${b.temperature} °C` : '—'}</div>
      <div class="k">Voltage</div><div class="v">${b.voltage != null ? `${b.voltage} mV` : '—'}</div>
    </div>
  </div>`);

  cards.push(`<div class="card">
    <h3>Foreground activity</h3>
    ${fg.package ? `<div class="big-num" style="font-size:16px; word-break:break-all;">${esc(fg.package)}</div>
      <div class="kv" style="margin-top:8px;"><div class="k">Activity</div><div class="v mono">${esc(fg.activity)}</div></div>`
      : '<div class="muted small">No foreground activity reported (screen off or API restricted).</div>'}
    <div class="kv" style="margin-top:8px;">
      <div class="k">Screen state</div><div class="v">${s.screen?.on ? 'Awake / interactive' : 'Sleeping'}</div>
    </div>
  </div>`);

  const route = net.defaultRoute ? `${net.defaultRoute.via} via ${net.defaultRoute.dev}` : '—';
  const rate = net.trafficRate;
  cards.push(`<div class="card">
    <h3>Network</h3>
    <div class="kv">
      <div class="k">IP address</div><div class="v mono">${esc(net.ip || '—')}${net.interface ? ` <span class="muted">(${esc(net.interface)})</span>` : ''}</div>
      <div class="k">Default route</div><div class="v mono">${esc(route)}</div>
      <div class="k">Traffic</div><div class="v mono">↓ ${fmtBytes(net.rxBytes)} · ↑ ${fmtBytes(net.txBytes)}${rate ? ` <span class="pill blue">↓ ${fmtBytes(rate.rx)}/s · ↑ ${fmtBytes(rate.tx)}/s</span>` : ''}</div>
      <div class="k">Mobile data</div><div class="v">${net.mobileData ? '<span class="pill green">ON</span>' : '<span class="pill gray">OFF</span>'}</div>
      <div class="k">Airplane mode</div><div class="v">${net.airplane ? '<span class="pill amber">ON</span>' : '<span class="pill gray">OFF</span>'}</div>
      <div class="k">Wi-Fi radio</div><div class="v">${net.wifiEnabled ? '<span class="pill green">Enabled</span>' : '<span class="pill gray">Disabled</span>'}</div>
    </div>
    ${(net.interfaces || []).length ? `<div class="mono muted small" style="margin-top:8px;">${net.interfaces.map((i) => `${esc(i.name)}: ${esc(i.ip)}/${i.prefix}`).join('<br>')}</div>` : ''}
  </div>`);

  const storageRows = (s.storage || []).map((d) => `
    <div class="k">${esc(d.mount)}</div>
    <div class="v">${fmtBytes(parseSize(d.used))} / ${fmtBytes(parseSize(d.size))} (${d.usePercent}%)
      <div class="meter ${d.usePercent > 90 ? 'low' : ''}"><i style="width:${d.usePercent}%"></i></div>
    </div>`).join('');
  cards.push(`<div class="card">
    <h3>Storage</h3>
    ${storageRows ? `<div class="kv">${storageRows}</div>` : '<div class="muted small">—</div>'}
  </div>`);

  cards.push(`<div class="card">
    <h3>Memory</h3>
    <div class="big-num">${mem.total ? fmtBytes(mem.total - (mem.available ?? mem.free ?? 0)) : '—'}</div>
    <div class="muted small">used of ${fmtBytes(mem.total)} · available ${fmtBytes(mem.available ?? mem.free)}</div>
    <div class="meter"><i style="width:${mem.total ? Math.round(((mem.total - (mem.available ?? mem.free ?? 0)) / mem.total) * 100) : 0}%"></i></div>
  </div>`);

  const locSource = loc && /agent/i.test(loc.source || '');
  const locBody = loc
    ? `<div class="big-num" style="font-size:18px;">${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}</div>
       <div class="kv" style="margin-top:8px;">
         ${loc.accuracy != null && loc.accuracy >= 0 ? `<div class="k">Accuracy</div><div class="v">±${Math.round(loc.accuracy)} m</div>` : ''}
         ${loc.provider ? `<div class="k">Provider</div><div class="v">${esc(loc.provider)}${loc.ageMs != null ? ` · ${Math.round(loc.ageMs / 1000)}s ago` : ''}</div>` : ''}
         <div class="k">Source</div><div class="v">${esc(loc.source)}</div>
       </div>
       <div class="row" style="margin-top:10px;">
         <button class="small-btn" id="btnOpenLoc">Open in maps</button>
       </div>`
    : `<div class="muted small">${s.locationError === 'no_fix'
        ? 'Agent online, waiting for a GPS/network fix. Make sure Location is on and try near a window.'
        : 'No location yet. Install the Companion Agent and turn Location on for live GPS tracking.'}</div>`;

  cards.push(`<div class="card">
    <h3>Location ${locSource ? '<span class="pill green">live · agent</span>' : '<span class="pill gray">best effort</span>'}</h3>
    ${locBody}
  </div>`);

  // ---- Argo-inspired: 24h battery/thermal curve + GPS trail ----
  const histSamples = (state.history.samples || []).slice();
  if (b.level != null) {
    histSamples.push({ ts: s.ts || Date.now(), level: b.level, temp: b.temperature, voltage: b.voltage, live: true });
  }
  const trailPoints = (state.history.locations || []).slice();

  cards.push(`<div class="card wide">
    <div class="card-head">
      <h3>Battery &amp; thermal history <span class="pill blue">24 h</span></h3>
      <div class="row" style="gap:8px; align-items:center;">
        <span class="muted small">sampled every ~30 s by the desktop engine</span>
        <button class="btn ghost small-btn" id="btnHistClear">Clear</button>
      </div>
    </div>
    <canvas id="batChart" class="chart-canvas" height="150"></canvas>
    <div class="chart-legend" id="batLegend"></div>
  </div>`);

  cards.push(`<div class="card wide">
    <div class="card-head">
      <h3>Location trail <span class="pill green">GPS history</span></h3>
      <span class="muted small" id="trailMeta">—</span>
    </div>
    <canvas id="trailChart" class="chart-canvas" height="170"></canvas>
    <div class="chart-legend">
      <span><i style="background:#5eead4"></i>path</span>
      <span><i style="background:#38bdf8"></i>start</span>
      <span><i style="background:#fb7185"></i>latest</span>
      <span id="trailStats"></span>
    </div>
  </div>`);

  $('#trackGrid').innerHTML = cards.join('');

  const locBtn = $('#btnOpenLoc');
  if (locBtn) locBtn.addEventListener('click', () => {
    ac.openExternal(`https://www.google.com/maps?q=${loc.lat},${loc.lon}`).catch(() => window.open(`https://www.google.com/maps?q=${loc.lat},${loc.lon}`, '_blank'));
  });

  drawBatteryChart(histSamples);
  drawTrailChart(trailPoints, loc && locSource ? loc : null);

  const histBtn = $('#btnHistClear');
  if (histBtn) histBtn.addEventListener('click', async () => {
    try {
      await ac.history.clear();
      state.history = { samples: [], locations: [] };
      toast('Telemetry history cleared', 'ok');
      renderTrack(state.trackData || s);
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  // system readout
  const dataStorage = (s.storage || []).find((d) => d.mount === '/data') || (s.storage || [])[0];
  const ro = [];
  ro.push(roLine('device', `<b>${esc(dev.manufacturer ? dev.manufacturer + ' ' : '')}${esc(dev.model)}</b> · Android ${esc(dev.android)} (API ${esc(dev.sdk)})`));
  ro.push(roLine('serial', `${esc(dev.serial || '—')} · uptime <b>${fmtUptime(s.uptimeSeconds)}</b>`));
  ro.push(roLine('power', `<b>${b.level != null ? b.level + '%' : '—'}</b> · ${esc(b.status)}${b.temperature != null ? ' · ' + b.temperature + ' °C' : ''} · health ${esc(b.health)}`));
  ro.push(roLine('screen', `${s.screen?.on ? '<b>ON</b>' : 'OFF'} ${esc(s.screen?.wakefulness || '')} · fg ${fg.package ? `<b>${esc(fg.package)}</b>` : '—'}`));
  ro.push(roLine('net', `${esc(net.interface || '—')} <b>${esc(net.ip || '—')}</b> · ↓ ${fmtBytes(net.rxBytes)} ↑ ${fmtBytes(net.txBytes)}${rate ? ` · ↓ ${fmtBytes(rate.rx)}/s ↑ ${fmtBytes(rate.tx)}/s` : ''}`));
  ro.push(roLine('agent', ag ? `<b>online</b> v${ag.version} · GPS ${loc ? `<b>${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}</b> ±${Math.round(loc.accuracy || 0)}m` : esc(s.locationError || 'no fix')} · notif ${ag.notificationCount}` : 'offline · adb-only mode'));
  ro.push(roLine('storage', dataStorage ? `${esc(dataStorage.mount)} <b>${esc(dataStorage.used)}</b> / ${esc(dataStorage.size)} (${dataStorage.usePercent}%)` : '—'));
  ro.push(roLine('memory', mem.total ? `<b>${fmtBytes(mem.total - (mem.available ?? mem.free ?? 0))}</b> used / ${fmtBytes(mem.total)} · ${fmtBytes(mem.available ?? mem.free)} free` : '—'));
  $('#readoutBody').innerHTML = ro.join('');
  $('#readoutSync').textContent = `synced ${nowHMS()} · uptime ${fmtUptime(s.uptimeSeconds)}`;
  if (typeof window.dargoOnTrack === 'function') { try { window.dargoOnTrack(s); } catch (_) {} }
}

function startTrackAuto() {
  stopTrackAuto();
  if (!$('#trackAuto').checked) return;
  const iv = Math.max(1000, Number(($('#trackInterval') || {}).value) || 3000);
  state.trackTimer = setInterval(() => {
    if (state.activeTab === 'track' && state.current) refreshTrack().catch(() => {});
  }, iv);
}
function stopTrackAuto() {
  if (state.trackTimer) { clearInterval(state.trackTimer); state.trackTimer = null; }
}

// ------------------------------------------------------------------- apps ---

async function loadApps() {
  if (!state.current) { $('#appsTable tbody').innerHTML = ''; $('#appsCount').textContent = ''; return; }
  const tbody = $('#appsTable tbody');
  tbody.innerHTML = '<tr><td colspan="3" class="muted">Loading package list…</td></tr>';
  state.apps = await ac.apps.list();
  $('#appsCount').textContent = `(${state.apps.length})`;
  renderApps();
}

function renderApps() {
  const tbody = $('#appsTable tbody');
  const q = $('#appsSearch').value.trim().toLowerCase();
  const rows = state.apps.filter((a) => !q || a.package.toLowerCase().includes(q));
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="3" class="muted">${state.apps.length ? 'No packages match the filter.' : 'No third-party packages installed.'}</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map((a) => `
    <tr>
      <td><span class="mono">${esc(a.package)}</span></td>
      <td>
        ${a.running ? '<span class="pill green">running</span>' : '<span class="pill gray">idle</span>'}
        ${a.enabled ? '<span class="pill blue">enabled</span>' : '<span class="pill amber">disabled</span>'}
      </td>
      <td class="actions">
        <button class="small-btn" data-app="launch" data-pkg="${esc(a.package)}">Launch</button>
        <button class="small-btn" data-app="stop" data-pkg="${esc(a.package)}">Stop</button>
        <button class="small-btn" data-app="pullApk" data-pkg="${esc(a.package)}">Export APK</button>
        <button class="small-btn" data-app="details" data-pkg="${esc(a.package)}">Details</button>
        <button class="small-btn" data-app="clear" data-pkg="${esc(a.package)}">Clear data</button>
        <button class="small-btn danger" data-app="uninstall" data-pkg="${esc(a.package)}">Uninstall</button>
      </td>
    </tr>`).join('');
}

function bindApps() {
  $('#btnAppsRefresh').addEventListener('click', () => loadApps().catch((e) => toast(errMsg(e), 'error')));
  $('#appsSearch').addEventListener('input', renderApps);

  $('#btnAppsInstall').addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.apps.install();
      if (r.canceled) return;
      const outEl = $('#appsOutput');
      outEl.textContent = r.output || '(no output)';
      outEl.classList.remove('hidden');
      toast(r.code === 0 ? 'APK installed' : 'Install failed — see output', r.code === 0 ? 'ok' : 'error');
      await loadApps();
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  $('#appsTable tbody').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-app]');
    if (!btn) return;
    if (!needDevice()) return;
    const { app, pkg } = btn.dataset;
    const outEl = $('#appsOutput');
    try {
      if (app === 'launch') {
        const out = await ac.apps.launch(pkg);
        toast(/Events injected: 1/.test(out) ? `Launched ${pkg}` : `Launch sent: ${out.trim().split('\n')[0]}`, 'ok');
      } else if (app === 'stop') {
        await ac.apps.forceStop(pkg);
        toast(`Force-stopped ${pkg}`, 'ok');
      } else if (app === 'pullApk') {
        const r = await ac.apps.pullApk(pkg);
        if (!r.canceled) toast(r.code === 0 ? `APK saved → ${r.savedTo}` : (r.output.trim() || 'APK export failed'), r.code === 0 ? 'ok' : 'error');
      } else if (app === 'details') {
        const out = await ac.apps.details(pkg);
        outEl.textContent = out.trim() || '(no details)';
        outEl.classList.remove('hidden');
      } else if (app === 'clear') {
        if (!confirm(`Clear all app data for ${pkg}?`)) return;
        const out = await ac.apps.clear(pkg);
        toast(out.trim(), /Success/.test(out) ? 'ok' : 'error');
      } else if (app === 'uninstall') {
        if (!confirm(`Uninstall ${pkg} from the device?`)) return;
        const r = await ac.apps.uninstall(pkg);
        toast(r.code === 0 ? `Uninstalled ${pkg}` : r.output.trim(), r.code === 0 ? 'ok' : 'error');
        await loadApps();
      }
    } catch (err) { toast(errMsg(err), 'error'); }
  });
}

// ------------------------------------------------------------------ files ---

function joinRemote(dir, name) {
  if (name.startsWith('/')) return name;
  return `${dir.replace(/\/+$/, '')}/${name}`.replace(/\/+/g, '/');
}
function parentRemote(dir) {
  const clean = dir.replace(/\/+$/, '');
  const i = clean.lastIndexOf('/');
  if (i <= 0) return '/';
  return clean.slice(0, i);
}

async function loadFiles(dir) {
  if (!state.current) { $('#filesTable tbody').innerHTML = ''; return; }
  state.filesDir = dir || '/sdcard';
  $('#filesPath').value = state.filesDir;
  const tbody = $('#filesTable tbody');
  tbody.innerHTML = '<tr><td colspan="4" class="muted">Loading…</td></tr>';
  const entries = await ac.files.list(state.filesDir);
  if (!entries.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted">Empty folder (or permission denied).</td></tr>';
    return;
  }
  tbody.innerHTML = entries.map((e) => {
    const full = joinRemote(state.filesDir, e.name);
    const glyph = e.type === 'dir' ? '▸' : e.type === 'link' ? '⤳' : '•';
    return `<tr>
      <td><span class="file-name ${e.type === 'dir' ? 'dir' : ''}" data-dir="${e.type === 'dir' ? esc(full) : ''}" title="${esc(e.perms || '')} ${esc(e.owner || '')}"><i class="file-ic">${glyph}</i><span>${esc(e.name)}</span></span></td>
      <td class="mono">${e.type === 'dir' ? '—' : fmtBytes(e.size)}</td>
      <td class="mono small muted">${esc(e.date || '')}</td>
      <td class="actions">
        ${e.type === 'dir' ? '' : `<button class="small-btn" data-file="pull" data-path="${esc(full)}">Pull</button>`}
        ${e.type === 'dir' ? '' : `<button class="small-btn" data-file="edit" data-path="${esc(full)}">Edit</button>`}
        <button class="small-btn" data-file="rename" data-path="${esc(full)}">Rename</button>
        <button class="small-btn danger" data-file="delete" data-path="${esc(full)}">Delete</button>
      </td>
    </tr>`;
  }).join('');
}

function bindFiles() {
  const run = (p) => loadFiles(p).catch((e) => toast(errMsg(e), 'error'));
  $('#btnFilesRefresh').addEventListener('click', () => run(state.filesDir));
  $('#btnFilesGo').addEventListener('click', () => run($('#filesPath').value.trim() || '/sdcard'));
  $('#filesPath').addEventListener('keydown', (e) => { if (e.key === 'Enter') run($('#filesPath').value.trim() || '/sdcard'); });
  $('#btnFilesUp').addEventListener('click', () => run(parentRemote(state.filesDir)));

  $('#btnFilesMkdir').addEventListener('click', async () => {
    if (!needDevice()) return;
    const name = await askText('New folder name', 'folder-name');
    if (!name || !name.trim()) return;
    try {
      await ac.files.mkdir(joinRemote(state.filesDir, name.trim()));
      toast(`Created ${name.trim()}`, 'ok');
      await loadFiles(state.filesDir);
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  $('#btnFilesPush').addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.files.push(state.filesDir);
      if (r.canceled) return;
      const out = $('#filesOutput');
      out.textContent = r.results.map((x) => `→ ${x.target}\n${x.output || ''}`).join('\n');
      out.classList.remove('hidden');
      const failed = r.results.some((x) => x.code !== 0);
      toast(failed ? 'Some files failed to push' : `Pushed ${r.results.length} file(s)`, failed ? 'error' : 'ok');
      await loadFiles(state.filesDir);
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  $('#filesTable tbody').addEventListener('click', async (e) => {
    const dirEl = e.target.closest('[data-dir]');
    if (dirEl && dirEl.dataset.dir) { run(dirEl.dataset.dir); return; }
    const btn = e.target.closest('button[data-file]');
    if (!btn) return;
    if (!needDevice()) return;
    const { file, path } = btn.dataset;
    try {
      if (file === 'pull') {
        const r = await ac.files.pull(path);
        if (!r.canceled) toast(r.code === 0 ? `Saved to ${r.savedTo}` : r.output.trim(), r.code === 0 ? 'ok' : 'error');
      } else if (file === 'edit') {
        const r = await ac.files.readText(path);
        const edited = await askMultiline(`Edit ${path.split('/').pop()}`, r.text, 'File contents…');
        if (edited == null) return;
        if (edited === r.text) { toast('No changes'); return; }
        const w = await ac.files.writeText(path, edited);
        toast(w.code === 0 ? `Saved ${path.split('/').pop()} to device` : (w.output.trim() || 'Save failed'), w.code === 0 ? 'ok' : 'error');
      } else if (file === 'rename') {
        const oldName = path.split('/').pop();
        const name = await askText(`Rename ${oldName}`, 'new name', oldName);
        if (!name || !name.trim() || name.trim() === oldName) return;
        await ac.files.rename(path, name.trim());
        toast(`Renamed to ${name.trim()}`, 'ok');
        await loadFiles(state.filesDir);
      } else if (file === 'delete') {
        const r = await ac.files.delete(path);
        if (!r.canceled) { toast('Deleted', 'ok'); await loadFiles(state.filesDir); }
      }
    } catch (err) { toast(errMsg(err), 'error'); }
  });
}

// ----------------------------------------------------------- notifications ---

/** Best-effort OTP / verification code extractor (Argo-inspired one-tap copy). */
function extractOtp(n) {
  const text = `${n.title || ''} ${n.text || ''}`.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const patterns = [
    /\b(?:otp|o\.t\.p|verification code|verify code|security code|login code|passcode|one[- ]time (?:password|code))\D{0,24}(\d{4,8})\b/i,
    /\b(\d{4,8})\b\s*(?:is your|as your|for your)?\s*(?:otp|o\.t\.p|verification code|verification|security code|login code|passcode)\b/i,
    /\b(?:code|pin)\s*(?:is|:|-)?\s*(\d{4,8})\b/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

function saveOtpHistory() {
  try { localStorage.setItem('dargo.otp', JSON.stringify(state.otpHistory.slice(0, 40))); } catch (_) {}
}

function rememberOtps(items) {
  let changed = false;
  for (const n of items) {
    const code = extractOtp(n);
    if (!code) continue;
    if (state.otpHistory.some((o) => o.code === code && (o.text || '') === (n.text || '') && (o.title || '') === (n.title || ''))) continue;
    state.otpHistory.unshift({ code, title: n.title || '', text: n.text || '', package: n.package || '', when: n.when || Date.now() });
    changed = true;
  }
  if (changed) {
    state.otpHistory = state.otpHistory.sort((a, b) => (b.when || 0) - (a.when || 0)).slice(0, 40);
    saveOtpHistory();
  }
}

function renderOtpVault() {
  const el = $('#otpHistory');
  if (!el) return;
  const list = state.otpHistory || [];
  if (!list.length) {
    el.innerHTML = '<span class="muted small">Codes detected in notifications appear here for one-tap copy.</span>';
    return;
  }
  el.innerHTML = list.slice(0, 14).map((o) => `
    <button class="otp-history-chip" data-otp="${esc(o.code)}" title="${esc(o.title || o.package)} — ${esc(o.text || '')}">
      <b>${esc(o.code)}</b>
      <span>${esc((o.title || o.package || '').slice(0, 18))}</span>
      <em>${fmtTime(o.when)}</em>
    </button>`).join('');
}

function notifFilter() {
  const q = ($('#notifSearch')?.value || '').trim().toLowerCase();
  const mode = $('#notifFilter')?.value || 'all';
  let items = state.notifs.slice().sort((a, b) => (b.when || 0) - (a.when || 0));
  if (mode === 'reply') items = items.filter((n) => n.hasReply);
  if (mode === 'otp') items = items.filter((n) => !!extractOtp(n));
  if (q) items = items.filter((n) => `${n.package || ''} ${n.title || ''} ${n.text || ''}`.toLowerCase().includes(q));
  return items;
}

function renderNotifs() {
  const el = $('#notifList');
  const meta = $('#notifMeta');
  if (!el) return;
  const source = state.notifSource;
  const all = state.notifs;
  const items = notifFilter();
  if (meta) meta.textContent = `${items.length}/${all.length} shown · via ${source === 'agent' ? 'Companion Agent' : 'dumpsys'}`;
  const srcNote = source === 'agent'
    ? '<div class="muted small" style="margin-bottom:2px;">Live via D-Argo Agent (notification listener) — auto-captured on device. Reply inline where a chat notification offers it.</div>'
    : '<div class="muted small" style="margin-bottom:2px;">Via dumpsys — may be redacted on Android 12+. Install the D-Argo Agent for full content and inline replies.</div>';
  if (!items.length) {
    el.innerHTML = srcNote + `<div class="placeholder small">${all.length ? 'No notifications match the current filter.' : 'No notifications returned.'}</div>`;
    return;
  }
  el.innerHTML = srcNote + items.slice(0, 120).map((n, i) => {
    const otp = extractOtp(n);
    const canReply = source === 'agent' && n.hasReply && n.key;
    return `
    <div class="notif" style="animation-delay:${Math.min(i, 12) * 18}ms" data-key="${esc(n.key || '')}">
      <div class="notif-head">
        <span class="pill blue">${esc(n.package)}</span>
        ${otp ? `<button class="otp-chip" data-otp="${esc(otp)}" title="Copy code to clipboard">OTP ${esc(otp)} ⧉</button>` : ''}
        ${n.ongoing ? '<span class="pill gray">ongoing</span>' : ''}
        <span class="spacer"></span>
        <span class="notif-time">${fmtTime(n.when)}</span>
      </div>
      ${n.title ? `<div class="notif-title">${esc(n.title)}</div>` : ''}
      ${n.text ? `<div class="notif-text">${esc(n.text)}</div>` : ''}
      ${canReply ? `<div class="notif-reply"><input placeholder="Reply from PC…" spellcheck="false" /><button class="small-btn primary" data-notif-reply>Send</button></div>` : ''}
    </div>`;
  }).join('');
}

async function loadNotifs() {
  if (!state.current) { $('#notifList').innerHTML = ''; return; }
  const el = $('#notifList');
  el.innerHTML = '<div class="placeholder small">Reading notifications…</div>';
  const res = await ac.notifications();
  state.notifs = Array.isArray(res) ? res : (res.items || []);
  state.notifSource = Array.isArray(res) ? 'dumpsys' : (res.source || 'dumpsys');
  rememberOtps(state.notifs);
  renderOtpVault();
  renderNotifs();
}

// ------------------------------------------------------------------ shell ---

let logFlushTimer = null;

function flushLogcat() {
  if (!state.logcatLive || !state.logcatRaw.length) return;
  const out = $('#logcatOut'); if (!out) return;
  const filter = ($('#logFilter')?.value || '').trim().toLowerCase();
  const lines = filter ? state.logcatRaw.filter((l) => l.toLowerCase().includes(filter)) : state.logcatRaw;
  out.textContent = lines.join('\n');
  out.scrollTop = out.scrollHeight;
}

function startLogcatLive() {
  if (!needDevice()) return;
  if (state.logcatLive) return;
  state.logcatLive = true;
  state.logcatRaw = [];
  const btn = $('#btnLogcatLive');
  if (btn) { btn.textContent = '■ STOP'; btn.classList.add('on'); }
  const out = $('#logcatOut');
  if (out) out.textContent = '● streaming logcat (`adb logcat -T 60`)…';
  ac.logcatStart().catch((e) => { stopLogcatLive(); toast(errMsg(e), 'error'); });
  if (logFlushTimer) clearInterval(logFlushTimer);
  logFlushTimer = setInterval(flushLogcat, 250);
}

function stopLogcatLive() {
  if (logFlushTimer) { clearInterval(logFlushTimer); logFlushTimer = null; }
  if (!state.logcatLive) return;
  state.logcatLive = false;
  const btn = $('#btnLogcatLive');
  if (btn) { btn.textContent = '● LIVE'; btn.classList.remove('on'); }
  ac.logcatStop().catch(() => {});
}

function bindShell() {
  const log = $('#shellLog');
  const inp = $('#shellInput');

  const appendCmd = (cmd) => {
    const d = document.createElement('div');
    d.className = 'cmd';
    d.textContent = `$ ${cmd}`;
    log.appendChild(d);
  };
  const appendOut = (text, cls = '') => {
    const d = document.createElement('div');
    if (cls) d.className = cls;
    d.textContent = text;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
  };

  appendOut('ADB shell ready. Each command runs as `adb shell <command>` on the selected device.', 'dim');

  const runCmd = async (cmd) => {
    const c = cmd.trim();
    if (!c) return;
    if (!needDevice()) return;
    state.shellHistory.push(c);
    state.shellHistIdx = state.shellHistory.length;
    appendCmd(c);
    try {
      const out = await ac.shell(c);
      appendOut(out && out.length ? out.replace(/\s+$/, '') : '(no output)');
    } catch (e) {
      appendOut(errMsg(e), 'err');
    }
  };

  $('#btnShellRun').addEventListener('click', () => { const v = inp.value; inp.value = ''; runCmd(v); });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const v = inp.value; inp.value = ''; runCmd(v); }
    else if (e.key === 'ArrowUp') {
      if (state.shellHistIdx > 0) { state.shellHistIdx--; inp.value = state.shellHistory[state.shellHistIdx] || ''; }
      e.preventDefault();
    } else if (e.key === 'ArrowDown') {
      if (state.shellHistIdx < state.shellHistory.length - 1) { state.shellHistIdx++; inp.value = state.shellHistory[state.shellHistIdx] || ''; }
      else { state.shellHistIdx = state.shellHistory.length; inp.value = ''; }
      e.preventDefault();
    }
  });
  $('#btnShellClear').addEventListener('click', () => { log.innerHTML = ''; });

  ac.onLogcatLine((line) => {
    if (!state.logcatLive) return;
    state.logcatRaw.push(line);
    if (state.logcatRaw.length > 800) state.logcatRaw.splice(0, state.logcatRaw.length - 800);
  });
  ac.onLogcatExit((code) => {
    if (!state.logcatLive) return;
    state.logcatRaw.push(`[stream ended · code ${code}]`);
    flushLogcat();
    stopLogcatLive();
  });

  $('#btnLogcatLive').addEventListener('click', () => {
    if (state.logcatLive) stopLogcatLive();
    else startLogcatLive();
  });
  $('#btnLogcatDump').addEventListener('click', async () => {
    if (!needDevice()) return;
    stopLogcatLive();
    const out = $('#logcatOut');
    out.textContent = 'Dumping logcat…';
    try {
      const text = await ac.logcat(Number($('#logLines').value), $('#logFilter').value);
      out.textContent = text.trim() || '(empty)';
      out.scrollTop = out.scrollHeight;
    } catch (e) { out.textContent = errMsg(e); }
  });
  $('#logFilter').addEventListener('input', () => { if (state.logcatLive) flushLogcat(); });
  $('#btnLogcatClear').addEventListener('click', () => {
    state.logcatRaw = [];
    $('#logcatOut').textContent = '';
  });
}

// ------------------------------------------------------------------ tools ---

function bindTools() {
  const agentOut = $('#agentOut');
  $('#btnAgentRefresh').addEventListener('click', () => refreshAgentStatus());
  $('#btnAgentOpen').addEventListener('click', async () => {
    if (!needDevice()) return;
    try { await ac.agentApi.launch(); toast('Opened Commander Agent on the phone', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  $('#btnAgentSetup').addEventListener('click', async () => {
    if (!needDevice()) return;
    const btn = $('#btnAgentSetup');
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Setting up…';
    try {
      const r = await ac.agentApi.setup();
      if (r.canceled) return;
      agentOut.textContent = (r.log || []).join('\n');
      agentOut.classList.remove('hidden');
      toast(r.ok ? 'Agent installed, permissions granted, started' : 'Agent setup finished with warnings — see log', r.ok ? 'ok' : 'error');
      await refreshAgentStatus();
      if (state.activeTab === 'track') refreshTrack().catch(() => {});
    } catch (e) { toast(errMsg(e), 'error'); }
    finally { btn.disabled = false; btn.textContent = label; }
  });

  $('#btnScreenshot').addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.tools.screenshot();
      if (!r.canceled) toast(`Screenshot saved: ${r.savedTo}`, 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  $$('[data-reboot]').forEach((b) => b.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.tools.reboot(b.dataset.reboot);
      if (!r.canceled) toast(`Reboot (${b.dataset.reboot}) sent`);
    } catch (e) { toast(errMsg(e), 'error'); }
  }));

  document.addEventListener('click', async (e) => {
    const kb = e.target.closest('[data-key]');
    if (!kb) return;
    if (!needDevice()) return;
    try { await ac.input.key(kb.dataset.key); }
    catch (err) { toast(errMsg(err), 'error'); }
  });
}

// ------------------------------------------------------------------ connect ---

function bindConnect() {
  $('#toggleConnect').addEventListener('click', () => {
    const panel = $('#connectPanel');
    const open = !panel.classList.contains('hidden');
    panel.classList.toggle('hidden', open);
    $('#toggleConnect').textContent = open ? '＋ Link device' : '✕ Close';
  });

  $('#btnNetConnect').addEventListener('click', async () => {
    try {
      const r = await ac.devices.connect($('#netAddr').value);
      const text = (r.stdout + r.stderr).trim();
      toast(text || 'Connect sent', /connected/.test(r.stdout) ? 'ok' : '');
      await refreshDevices();
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  $('#btnNetDisconnect').addEventListener('click', async () => {
    try {
      const r = await ac.devices.disconnect($('#netAddr').value);
      toast((r.stdout + r.stderr).trim() || 'Disconnect sent');
      await refreshDevices();
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  $('#btnEnableWifi').addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.devices.enableWifi();
      toast(`Wi-Fi ADB enabled at ${r.ip}:${r.port} — now unplug USB if you like`, 'ok');
      await refreshDevices();
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  $('#btnUseUsb').addEventListener('click', async () => {
    if (!needDevice()) return;
    try { await ac.devices.useUsb(); toast('Switched back to USB mode', 'ok'); await refreshDevices(); }
    catch (e) { toast(errMsg(e), 'error'); }
  });

  $('#btnPair').addEventListener('click', async () => {
    try {
      const r = await ac.devices.pair($('#pairAddr').value, $('#pairCode').value);
      const text = (r.stdout + r.stderr).trim();
      $('#pairStatus').textContent = text || (r.code === 0 ? 'Paired.' : 'Pairing failed.');
      toast(/Successfully paired/i.test(text) ? 'Paired — now connect using the Wireless debugging IP:port' : (text || 'Pairing failed'), /Successfully paired/i.test(text) ? 'ok' : '');
      await refreshDevices();
    } catch (e) { toast(errMsg(e), 'error'); $('#pairStatus').textContent = errMsg(e); }
  });
}

// ------------------------------------------- charts & history (Argo-inspired) ---

function setupCanvas(canvas, cssHeight) {
  if (!canvas) return null;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(220, Math.round(canvas.clientWidth || 600));
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(cssHeight * dpr);
  canvas.style.height = `${cssHeight}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h: cssHeight };
}

function drawEmptyChart(canvas, h, msg) {
  const g = setupCanvas(canvas, h);
  if (!g) return;
  const { ctx, w } = g;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(111, 138, 166, .88)';
  ctx.font = '12px "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(msg, w / 2, h / 2);
}

function drawBatteryChart(samples) {
  const canvas = $('#batChart');
  if (!canvas) return;
  const legend = $('#batLegend');
  const pts = (samples || []).filter((p) => p && p.ts && p.level != null).sort((a, b) => a.ts - b.ts);
  if (pts.length < 2) {
    drawEmptyChart(canvas, 150, 'Collecting samples — the battery curve fills in as the desktop engine polls (~30 s).');
    if (legend) legend.innerHTML = pts.length ? `<span><i style="background:#2dd4bf"></i>battery ${pts[0].level}%</span>` : '';
    return;
  }
  const g = setupCanvas(canvas, 150);
  if (!g) return;
  const { ctx, w, h } = g;
  const padL = 36, padR = 36, padT = 12, padB = 20;
  const t0 = pts[0].ts;
  const t1 = Math.max(pts[pts.length - 1].ts, t0 + 60000);
  const x = (ts) => padL + ((ts - t0) / (t1 - t0)) * (w - padL - padR);
  const yPct = (v) => padT + (1 - Math.max(0, Math.min(100, v)) / 100) * (h - padT - padB);

  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(125, 211, 252, .10)';
  ctx.lineWidth = 1;
  ctx.font = '10px "Cascadia Code", monospace';
  ctx.fillStyle = 'rgba(111, 138, 166, .9)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const pct of [0, 25, 50, 75, 100]) {
    const y = yPct(pct);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillText(`${pct}%`, padL - 6, y);
  }

  // temperature scale (right axis)
  const temps = pts.map((p) => p.temp).filter((v) => v != null);
  if (temps.length) {
    const tMin = Math.min(...temps) - 3;
    const tMax = Math.max(...temps) + 3;
    const yTemp = (v) => padT + (1 - (v - tMin) / Math.max(1, tMax - tMin)) * (h - padT - padB);
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(251, 191, 36, .78)';
    ctx.fillText(`${Math.round(tMax)}°`, w - padR + 6, yTemp(tMax));
    ctx.fillText(`${Math.round(tMin)}°`, w - padR + 6, yTemp(tMin));

    ctx.beginPath();
    let started = false;
    for (const p of pts) {
      if (p.temp == null) continue;
      const px = x(p.ts), py = yTemp(p.temp);
      if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = 'rgba(251, 191, 36, .85)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // battery area + line
  ctx.beginPath();
  pts.forEach((p, i) => { const px = x(p.ts), py = yPct(p.level); if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
  ctx.lineTo(x(pts[pts.length - 1].ts), h - padB);
  ctx.lineTo(x(pts[0].ts), h - padB);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
  grad.addColorStop(0, 'rgba(45, 212, 187, .32)');
  grad.addColorStop(1, 'rgba(45, 212, 187, 0)');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  pts.forEach((p, i) => { const px = x(p.ts), py = yPct(p.level); if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
  ctx.strokeStyle = '#5eead4';
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  const lastPt = pts[pts.length - 1];
  ctx.beginPath();
  ctx.arc(x(lastPt.ts), yPct(lastPt.level), 3, 0, Math.PI * 2);
  ctx.fillStyle = '#5eead4';
  ctx.fill();

  // x axis labels
  ctx.fillStyle = 'rgba(111, 138, 166, .9)';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(new Date(t0).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), padL, h - padB + 5);
  ctx.textAlign = 'right';
  ctx.fillText(new Date(t1).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), w - padR, h - padB + 5);

  if (legend) {
    const levels = pts.map((p) => p.level);
    const maxTemp = temps.length ? Math.max(...temps) : null;
    legend.innerHTML = `
      <span><i style="background:#5eead4"></i>battery ${lastPt.level}% (min ${Math.min(...levels)}% · max ${Math.max(...levels)}%)</span>
      ${maxTemp != null ? `<span><i style="background:#fbbf24"></i>temperature (max ${Math.round(maxTemp)} °C)</span>` : ''}
      <span>${pts.length} sample${pts.length === 1 ? '' : 's'}</span>`;
  }
}

function drawTrailChart(points, liveLoc) {
  const canvas = $('#trailChart');
  if (!canvas) return;
  const meta = $('#trailMeta');
  const stats = $('#trailStats');
  const all = (points || [])
    .map((p) => ({ lat: Number(p.lat), lon: Number(p.lon), ts: p.ts }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (liveLoc && Number.isFinite(Number(liveLoc.lat)) && Number.isFinite(Number(liveLoc.lon))) {
    const lastP = all[all.length - 1];
    const same = lastP && Math.abs(lastP.lat - liveLoc.lat) < 1e-5 && Math.abs(lastP.lon - liveLoc.lon) < 1e-5;
    if (!same) all.push({ lat: Number(liveLoc.lat), lon: Number(liveLoc.lon), ts: Date.now(), live: true });
  }
  const haversine = (a, b) => {
    const R = 6371000, rad = (x) => (x * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  };
  let span = 0;
  for (let i = 1; i < all.length; i++) span += haversine(all[i - 1], all[i]);
  const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);
  if (meta) meta.textContent = all.length ? `${all.length} fix${all.length === 1 ? '' : 'es'} · ~${fmtDist(span)} travelled` : 'no fixes yet';
  if (stats) stats.textContent = all.length ? `latest ${all[all.length - 1].lat.toFixed(5)}, ${all[all.length - 1].lon.toFixed(5)}` : '';

  if (all.length < 2) {
    drawEmptyChart(canvas, 170, 'No GPS trail yet — keep the Companion Agent running with Location on; the desktop engine records a point every ~15 s when you move.');
    return;
  }

  const g = setupCanvas(canvas, 170);
  if (!g) return;
  const { ctx, w, h } = g;
  const pad = 22;
  const lats = all.map((p) => p.lat), lons = all.map((p) => p.lon);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLon = Math.min(...lons), maxLon = Math.max(...lons);
  // aspect-correct projection: scale longitude by cos(latitude)
  const midLat = (minLat + maxLat) / 2;
  const kx = Math.cos((midLat * Math.PI) / 180) || 1;
  const spanX = Math.max(1e-6, (maxLon - minLon) * kx);
  const spanY = Math.max(1e-6, maxLat - minLat);
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  const offX = (w - spanX * scale) / 2;
  const offY = (h - spanY * scale) / 2;
  const px = (lon) => offX + (lon - minLon) * kx * scale;
  const py = (lat) => h - offY - (lat - minLat) * scale;

  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(125, 211, 252, .07)';
  ctx.lineWidth = 1;
  for (let gx = pad; gx < w; gx += 50) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke(); }
  for (let gy = pad; gy < h; gy += 50) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke(); }

  ctx.beginPath();
  all.forEach((p, i) => { const X = px(p.lon), Y = py(p.lat); if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y); });
  ctx.strokeStyle = 'rgba(94, 234, 212, .9)';
  ctx.lineWidth = 2.2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();

  const startPt = all[0];
  ctx.beginPath(); ctx.arc(px(startPt.lon), py(startPt.lat), 4.5, 0, Math.PI * 2);
  ctx.fillStyle = '#38bdf8'; ctx.fill();

  const step = Math.max(1, Math.floor(all.length / 24));
  ctx.fillStyle = 'rgba(94, 234, 212, .8)';
  for (let i = step; i < all.length - 1; i += step) {
    ctx.beginPath(); ctx.arc(px(all[i].lon), py(all[i].lat), 2, 0, Math.PI * 2); ctx.fill();
  }

  const endPt = all[all.length - 1];
  ctx.beginPath(); ctx.arc(px(endPt.lon), py(endPt.lat), 5.5, 0, Math.PI * 2);
  ctx.fillStyle = '#fb7185'; ctx.fill();
  ctx.strokeStyle = 'rgba(251, 113, 133, .35)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(px(endPt.lon), py(endPt.lat), 9, 0, Math.PI * 2); ctx.stroke();
}

// ---------------------------------------------- device controls (Argo-inspired) ---

const CTL_TOGGLES = [
  ['ctlWifi', 'wifi'], ['ctlBluetooth', 'bluetooth'], ['ctlMobile', 'mobileData'],
  ['ctlAirplane', 'airplane'], ['ctlLocation', 'location'],
];

function setBadgePill(el, text, on) {
  if (!el) return;
  el.textContent = text;
  el.className = `badge ${on ? 'on' : 'off'}`;
}

async function loadControls() {
  const meta = $('#ctlMeta');
  if (!state.current) {
    if (meta) meta.textContent = 'no device selected';
    return;
  }
  const c = await ac.controls.get();
  state.controls = c;
  state.controlsLoadedFor = state.current;
  renderControls(c);
}

function renderControls(c) {
  if (!c) return;
  const meta = $('#ctlMeta');
  if (meta) meta.textContent = `read from device · ${nowHMS()}`;
  const setVal = (id, v) => { const el = $(`#${id}`); if (el) el.value = v == null ? '' : String(v); };
  const setChk = (id, v) => { const el = $(`#${id}`); if (el) el.checked = !!v; };
  if (c.brightness != null) setVal('ctlBrightness', c.brightness);
  const bv = $('#ctlBrightVal'); if (bv) bv.textContent = c.brightness != null ? `${c.brightness} / 255` : '—';
  setChk('ctlAutoBright', c.autoBrightness);
  const pickNearest = (id, value) => {
    const el = $(`#${id}`);
    if (!el) return;
    if (value == null) { el.value = ''; return; }
    const opts = Array.from(el.options).map((o) => Number(o.value)).filter((n) => !Number.isNaN(n));
    el.value = String(opts.reduce((a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a), opts[0]));
  };
  pickNearest('ctlTimeout', c.timeout);
  pickNearest('ctlFont', c.fontScale);
  pickNearest('ctlAnim', c.animScale);
  setChk('ctlAutoRotate', c.autoRotate);
  for (const [id, key] of CTL_TOGGLES) setChk(id, c[key]);
  setBadgePill($('#ctlDisplayPill'), c.brightness != null ? `${c.brightness}/255` : 'display', c.brightness != null);
  const connOn = !!(c.wifi || c.mobileData || c.bluetooth);
  setBadgePill($('#ctlConnPill'), connOn ? 'radios on' : 'all off', connOn);
}

async function applyCtl(key, value, label) {
  if (!state.current) { toast('No device selected. Connect a device first.', 'error'); return; }
  if (state.controlsBusy) { loadControls().catch(() => {}); return; }
  state.controlsBusy = true;
  try {
    await ac.controls.set(key, value);
    toast(label || `${key} updated`, 'ok');
    if (['wifi', 'bluetooth', 'mobileData', 'airplane', 'location'].includes(key)) {
      await new Promise((r) => setTimeout(r, 600));
    }
    await loadControls();
  } catch (e) {
    toast(errMsg(e), 'error');
    try { await loadControls(); } catch (_) {}
  } finally {
    state.controlsBusy = false;
  }
}

function bindControls() {
  const refresh = $('#btnControlsRefresh');
  if (refresh) refresh.addEventListener('click', async () => {
    if (!needDevice()) return;
    try { await loadControls(); toast('Device settings refreshed', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });

  const bright = $('#ctlBrightness');
  if (bright) {
    bright.addEventListener('input', () => { const bv = $('#ctlBrightVal'); if (bv) bv.textContent = `${bright.value} / 255`; });
    bright.addEventListener('change', () => applyCtl('brightness', Number(bright.value), `Brightness set to ${bright.value} / 255`));
  }
  const onChk = (id, key, label) => {
    const el = $(`#${id}`);
    if (el) el.addEventListener('change', () => applyCtl(key, el.checked, `${label} ${el.checked ? 'enabled' : 'disabled'}`));
  };
  onChk('ctlAutoBright', 'autoBrightness', 'Auto-brightness');
  onChk('ctlAutoRotate', 'autoRotate', 'Auto-rotate');
  for (const [id, key] of CTL_TOGGLES) {
    const el = $(`#${id}`);
    if (el) el.addEventListener('change', () => applyCtl(key, el.checked, `${key} ${el.checked ? 'ON' : 'OFF'}`));
  }
  const onSel = (id, key, label) => {
    const el = $(`#${id}`);
    if (el) el.addEventListener('change', () => {
      const txt = el.options[el.selectedIndex] ? el.options[el.selectedIndex].textContent : el.value;
      applyCtl(key, key === 'timeout' || key === 'fontScale' || key === 'animScale' ? Number(el.value) : el.value, `${label} → ${txt}`);
    });
  };
  onSel('ctlTimeout', 'timeout', 'Screen timeout');
  onSel('ctlFont', 'fontScale', 'Font scale');
  onSel('ctlAnim', 'animScale', 'Animation scale');

  const grid = $('#controlsGrid');
  if (grid) grid.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-ctlkey]');
    if (!btn) return;
    if (!needDevice()) return;
    try {
      await ac.input.key(btn.dataset.ctlkey);
      toast(`Key sent: ${btn.dataset.ctlkey}`, 'ok');
    } catch (err) { toast(errMsg(err), 'error'); }
  });
}

// ---------------------------------------------------- automations (Argo-inspired) ---

const RULE_TEMPLATES = [
  { label: 'Low battery alert', rule: { name: 'Low battery alert', condition: { type: 'battery_low', value: 20 }, action: { type: 'notify', value: '' }, cooldownMin: 30 } },
  { label: 'Charger unplugged', rule: { name: 'Charger unplugged', condition: { type: 'unplugged', value: 0 }, action: { type: 'notify', value: '' }, cooldownMin: 5 } },
  { label: 'Full charge → lock', rule: { name: 'Charge complete — lock phone', condition: { type: 'battery_high', value: 100 }, action: { type: 'key', value: 'lock' }, cooldownMin: 60 } },
  { label: 'Overheating → screenshot', rule: { name: 'Thermal snapshot', condition: { type: 'battery_temp', value: 42 }, action: { type: 'screenshot', value: '' }, cooldownMin: 10 } },
  { label: 'Storage ≥ 90% warning', rule: { name: 'Storage almost full', condition: { type: 'storage_high', value: 90 }, action: { type: 'notify', value: '' }, cooldownMin: 240 } },
  { label: 'Screen on → shell', rule: { name: 'Screen on — log battery', condition: { type: 'screen_on', value: 0 }, action: { type: 'shell', value: 'dumpsys battery | head -3' }, cooldownMin: 5 } },
];

function ruleConditionText(rule, meta) {
  const m = (meta.conditions || {})[rule.condition && rule.condition.type];
  if (!m) return (rule.condition && rule.condition.type) || '—';
  return m.value ? `${m.label} ${rule.condition.value}${m.unit || ''}` : m.label;
}

function ruleActionText(rule, meta) {
  const m = (meta.actions || {})[rule.action && rule.action.type];
  if (!m) return (rule.action && rule.action.type) || '—';
  const v = rule.action && rule.action.value ? ` “${rule.action.value}”` : '';
  return `${m.label}${v}`;
}

function fmtAgo(ts) {
  if (!ts) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

async function loadAutomations() {
  const el = $('#autoRules');
  try {
    const [rules, meta] = await Promise.all([
      ac.automations.list(),
      state.autoMeta ? Promise.resolve(state.autoMeta) : ac.automations.meta(),
    ]);
    state.automations = Array.isArray(rules) ? rules : [];
    state.autoMeta = meta;
  } catch (e) {
    if (el && !state.automations.length) el.innerHTML = `<div class="placeholder small">${esc(errMsg(e))}</div>`;
    return;
  }
  renderAutomations();
  await refreshAudit();
}

async function refreshAudit() {
  try { state.audit = await ac.audit.list(); } catch (_) { state.audit = state.audit || []; }
  renderAudit();
}

function renderAutomations() {
  const el = $('#autoRules'); if (!el) return;
  const meta = state.autoMeta || { conditions: {}, actions: {} };
  const rules = state.automations || [];
  const count = $('#autoCount'); if (count) count.textContent = String(rules.length);
  setBadgePill($('#autoEnginePill'), state.current ? 'engine active · 15 s' : 'no device linked', !!state.current);
  if (!rules.length) {
    el.innerHTML = '<div class="placeholder small">No automation rules yet. Click “＋ New rule” — e.g. notify when battery drops below 20%, save a screenshot when the phone overheats, or lock it at 100% charge.</div>';
    return;
  }
  el.innerHTML = rules.map((r) => `
    <div class="auto-rule ${r.enabled ? '' : 'off'}" data-id="${esc(r.id)}">
      <label class="switch" title="${r.enabled ? 'Disable rule' : 'Enable rule'}">
        <input type="checkbox" data-auto="toggle" ${r.enabled ? 'checked' : ''} />
        <span class="sw-track"><span class="sw-knob"></span></span>
      </label>
      <div class="auto-rule-main">
        <div class="auto-name">${esc(r.name)} ${r.enabled ? '<span class="pill green">enabled</span>' : '<span class="pill gray">paused</span>'}</div>
        <div class="auto-flow"><b>IF</b> ${esc(ruleConditionText(r, meta))} <span class="arrow">→</span> <b>THEN</b> ${esc(ruleActionText(r, meta))}</div>
        <div class="auto-meta">cooldown ${Number(r.cooldownMin) || 0} min · last fired ${fmtAgo(r.lastFired)}</div>
      </div>
      <div class="auto-actions">
        <button class="small-btn" data-auto="run" title="Run this rule now">▶ Run</button>
        <button class="small-btn" data-auto="edit">Edit</button>
        <button class="small-btn danger" data-auto="delete">Delete</button>
      </div>
    </div>`).join('');
}

function renderAudit() {
  const el = $('#auditLog'); if (!el) return;
  const list = state.audit || [];
  if (!list.length) { el.innerHTML = '<div class="placeholder small">No activity recorded yet.</div>'; return; }
  el.innerHTML = list.slice(0, 160).map((a) => `
    <div class="log-item ${a.ok === false ? 'bad' : ''}">
      <span class="log-time">${new Date(a.ts).toLocaleString([], { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
      <span class="pill blue" style="flex:none;">${esc(a.kind || 'general')}</span>
      <span class="log-msg">${esc(a.message)}</span>
    </div>`).join('');
}

function openRuleModal(existing) {
  const meta = state.autoMeta || { conditions: {}, actions: {} };
  const condKeys = Object.keys(meta.conditions || {});
  const actKeys = Object.keys(meta.actions || {});
  if (!condKeys.length || !actKeys.length) { toast('Automation metadata not loaded yet', 'error'); return; }
  const base = existing ? JSON.parse(JSON.stringify(existing)) : {
    name: '',
    condition: { type: condKeys[0], value: meta.conditions[condKeys[0]].def },
    action: { type: actKeys[0], value: meta.actions[actKeys[0]].def },
    cooldownMin: 15,
  };
  const ov = document.createElement('div');
  ov.className = 'modal-overlay';
  ov.innerHTML = `<div class="modal wide" style="width:min(640px, calc(100vw - 40px));">
    <h3>${existing ? 'Edit' : 'New'} automation rule</h3>
    <div class="tpl-row" id="tplRow">
      <span class="muted">Templates:</span>
      ${RULE_TEMPLATES.map((t, i) => `<button type="button" class="small-btn" data-tpl="${i}">${esc(t.label)}</button>`).join('')}
    </div>
    <div class="form-grid">
      <label class="field full">Rule name
        <input id="rName" placeholder="e.g. Low battery alert" value="${esc(base.name || '')}" spellcheck="false" />
      </label>
      <label class="field">IF condition
        <select id="rCond">${condKeys.map((k) => `<option value="${esc(k)}" ${k === base.condition.type ? 'selected' : ''}>${esc(meta.conditions[k].label)}</option>`).join('')}</select>
      </label>
      <label class="field" id="rCondValWrap"><span id="rCondValLabel">Threshold</span>
        <input id="rCondVal" type="number" step="any" value="${esc(base.condition.value ?? '')}" />
      </label>
      <label class="field">THEN action
        <select id="rAct">${actKeys.map((k) => `<option value="${esc(k)}" ${k === base.action.type ? 'selected' : ''}>${esc(meta.actions[k].label)}</option>`).join('')}</select>
      </label>
      <label class="field" id="rActValWrap"><span>Action value</span>
        <input id="rActVal" value="${esc(base.action.value ?? '')}" spellcheck="false" />
      </label>
      <label class="field">Cooldown (minutes)
        <input id="rCool" type="number" min="0" max="1440" step="1" value="${esc(base.cooldownMin ?? 15)}" />
      </label>
      <div class="field" style="justify-content:flex-end;"><span class="muted small">The desktop engine evaluates rules every 15 s while Android Commander is open.</span></div>
    </div>
    <div class="modal-actions">
      <button type="button" id="rCancel">Cancel</button>
      <button type="button" id="rSave" class="primary">${existing ? 'Save changes' : 'Create rule'}</button>
    </div>
  </div>`;
  document.body.appendChild(ov);

  const $r = (sel) => $(sel, ov);
  const condSel = $r('#rCond'), actSel = $r('#rAct');
  const condVal = $r('#rCondVal'), actVal = $r('#rActVal');
  const condWrap = $r('#rCondValWrap'), actWrap = $r('#rActValWrap');
  const condLabel = $r('#rCondValLabel');

  const syncCond = (keepValue) => {
    const m = meta.conditions[condSel.value];
    if (!m) return;
    condWrap.style.visibility = m.value ? 'visible' : 'hidden';
    condLabel.textContent = `Threshold${m.unit ? ` (${m.unit})` : ''}`;
    condVal.disabled = !m.value;
    if (!m.value) { condVal.value = ''; return; }
    if (!keepValue) condVal.value = m.def;
  };
  const syncAct = (keepValue) => {
    const m = meta.actions[actSel.value];
    if (!m) return;
    actWrap.style.visibility = m.value ? 'visible' : 'hidden';
    actVal.disabled = !m.value;
    if (!m.value) { actVal.value = ''; actVal.placeholder = ''; return; }
    const hints = {
      key: 'lock / sleep / wakeup / home / back / power / appswitch',
      url: 'https://example.com',
      shell: 'e.g. dumpsys battery | head -3',
    };
    actVal.placeholder = hints[actSel.value] || '';
    if (!keepValue) actVal.value = m.def || '';
  };
  const applyRuleToForm = (r) => {
    $r('#rName').value = r.name || '';
    if (r.condition && meta.conditions[r.condition.type]) condSel.value = r.condition.type;
    syncCond(true);
    if (r.condition && meta.conditions[condSel.value] && meta.conditions[condSel.value].value) condVal.value = r.condition.value ?? meta.conditions[condSel.value].def;
    if (r.action && meta.actions[r.action.type]) actSel.value = r.action.type;
    syncAct(true);
    if (r.action && meta.actions[actSel.value] && meta.actions[actSel.value].value) actVal.value = r.action.value ?? meta.actions[actSel.value].def;
    $r('#rCool').value = r.cooldownMin ?? 15;
  };

  condSel.addEventListener('change', () => syncCond(false));
  actSel.addEventListener('change', () => syncAct(false));
  $r('#tplRow').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tpl]');
    if (!b) return;
    const tpl = RULE_TEMPLATES[Number(b.dataset.tpl)];
    if (tpl) applyRuleToForm(tpl.rule);
  });
  syncCond(true); syncAct(true);
  if (existing) applyRuleToForm(existing);

  const close = () => ov.remove();
  $r('#rCancel').onclick = close;
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
  ov.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  $r('#rSave').onclick = async () => {
    const condType = condSel.value, actType = actSel.value;
    const cm = meta.conditions[condType], am = meta.actions[actType];
    const payload = {
      id: existing ? existing.id : undefined,
      name: ($r('#rName').value || '').trim() || `${cm.label}${cm.value ? ' ' + condVal.value : ''} → ${am.label}`,
      enabled: existing ? existing.enabled !== false : true,
      condition: { type: condType, value: cm.value ? Number(condVal.value) : 0 },
      action: { type: actType, value: am.value ? String(actVal.value || '').trim() : '' },
      cooldownMin: Math.max(0, Math.min(1440, Number($r('#rCool').value) || 0)),
    };
    if (cm.value && Number.isNaN(payload.condition.value)) { toast('Condition threshold must be a number', 'error'); return; }
    if (actType === 'shell' && !payload.action.value) { toast('Enter a shell command for the action', 'error'); return; }
    if (actType === 'url' && !payload.action.value) { toast('Enter a URL for the action', 'error'); return; }
    if (actType === 'key') {
      const allowed = ['lock', 'sleep', 'wakeup', 'home', 'back', 'power', 'appswitch', 'notification', 'volumeup', 'volumedown', 'mute', 'playpause'];
      const k = payload.action.value.toLowerCase();
      if (!allowed.includes(k)) { toast(`Unknown key "${payload.action.value}" — try lock, wakeup, home, back, power…`, 'error'); return; }
      payload.action.value = k;
    }
    const btn = $r('#rSave');
    btn.disabled = true;
    try {
      await ac.automations.save(payload);
      close();
      toast(existing ? 'Rule updated' : 'Rule created', 'ok');
      await loadAutomations();
    } catch (e) {
      btn.disabled = false;
      toast(errMsg(e), 'error');
    }
  };
  requestAnimationFrame(() => $r('#rName').focus());
}

function bindAutomations() {
  const newBtn = $('#btnAutoNew');
  if (newBtn) newBtn.addEventListener('click', async () => {
    try {
      if (!state.autoMeta) state.autoMeta = await ac.automations.meta();
      openRuleModal(null);
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  const list = $('#autoRules');
  if (list) {
    list.addEventListener('change', async (e) => {
      const chk = e.target.closest('input[data-auto="toggle"]');
      if (!chk) return;
      const row = chk.closest('.auto-rule');
      if (!row) return;
      try {
        await ac.automations.toggle(row.dataset.id, chk.checked);
        await loadAutomations();
      } catch (err) { toast(errMsg(err), 'error'); }
    });
    list.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-auto]');
      if (!btn) return;
      const row = btn.closest('.auto-rule');
      if (!row) return;
      const id = row.dataset.id;
      const rule = (state.automations || []).find((r) => r.id === id);
      if (!rule) return;
      const action = btn.dataset.auto;
      try {
        if (action === 'edit') {
          if (!state.autoMeta) state.autoMeta = await ac.automations.meta();
          openRuleModal(rule);
        } else if (action === 'delete') {
          if (!confirm(`Delete automation "${rule.name}"?`)) return;
          await ac.automations.remove(id);
          toast('Rule deleted', 'ok');
          await loadAutomations();
        } else if (action === 'run') {
          if (!needDevice()) return;
          btn.disabled = true;
          const r = await ac.automations.run(id);
          toast(r.ok ? `⚡ ${rule.name}: ${r.detail}` : `Rule failed: ${r.detail}`, r.ok ? 'ok' : 'error');
          await loadAutomations();
        }
      } catch (err) {
        toast(errMsg(err), 'error');
        if (action === 'run') btn.disabled = false;
      }
    });
  }

  const auditRefresh = $('#btnAuditRefresh');
  if (auditRefresh) auditRefresh.addEventListener('click', () => refreshAudit().catch(() => {}));
  const auditClear = $('#btnAuditClear');
  if (auditClear) auditClear.addEventListener('click', async () => {
    try { await ac.audit.clear(); state.audit = []; renderAudit(); toast('Audit log cleared', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });

  ac.onAutomationFired((d) => {
    if (!d) return;
    toast(`⚡ ${(d.rule && d.rule.name) || 'Automation'}: ${d.detail || ''}`, d.ok ? 'ok' : 'error');
    if (state.activeTab === 'automate') loadAutomations().catch(() => {});
  });
}

// -------------------------------------------------- LAN scanner (Argo-inspired) ---

async function initNetwork() {
  try {
    state.netInfo = await ac.network.info();
  } catch (_) { state.netInfo = state.netInfo || []; }
  renderNetCards();
  if (state.lan) renderLan();
}

function renderNetCards() {
  const el = $('#netCards'); if (!el) return;
  const infos = state.netInfo || [];
  const localEl = $('#netLocal');
  if (localEl) localEl.textContent = infos.length ? `${infos[0].ip} · ${infos[0].name}` : 'no LAN interface';
  let html = infos.map((i) => `
    <div class="net-card">
      <div class="nc-name">${esc(i.name)}</div>
      <div class="nc-ip">${esc(i.ip)}</div>
      <div class="nc-sub">mask ${esc(i.netmask || '—')}${i.mac ? ` · ${esc(i.mac)}` : ''}</div>
    </div>`).join('');
  if (state.lan && Array.isArray(state.lan.hosts)) {
    const candidates = state.lan.hosts.filter((h) => h.ports.includes(5555) || h.ports.includes(8765)).length;
    html += `<div class="net-card">
      <div class="nc-name">Last scan</div>
      <div class="nc-ip">${state.lan.hosts.length} host${state.lan.hosts.length === 1 ? '' : 's'}</div>
      <div class="nc-sub">${candidates} ADB / agent candidate${candidates === 1 ? '' : 's'} · ${new Date(state.lan.scannedAt).toLocaleTimeString()}</div>
    </div>`;
  }
  el.innerHTML = html || '<div class="net-card"><div class="nc-name">Interfaces</div><div class="nc-ip">—</div><div class="nc-sub">Connect this PC to Wi-Fi / Ethernet and rescan.</div></div>';
}

function renderLan() {
  const tbody = $('#netTable tbody'); if (!tbody) return;
  const hosts = (state.lan && state.lan.hosts) || [];
  if (!hosts.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">No hosts responded on the local /24.</td></tr>';
    return;
  }
  const labelFor = { 5555: 'ADB', 8765: 'Agent', 80: 'Web', 443: 'HTTPS', 8080: 'Web', 22: 'SSH' };
  tbody.innerHTML = hosts.map((h) => `
    <tr>
      <td class="mono">${esc(h.ip)}${h.self ? ' <span class="pill gray">this PC</span>' : ''}</td>
      <td>${esc(h.hostname || '—')}</td>
      <td class="mono small muted">${esc(h.mac || '—')}</td>
      <td>${h.ports.length ? h.ports.map((p) => `<span class="pill ${p === 5555 || p === 8765 ? 'green' : 'blue'}" style="margin-right:4px;">${esc(labelFor[p] || 'Port')} ${p}</span>`).join('') : '<span class="muted small">none open</span>'}</td>
      <td class="actions">
        <button class="small-btn" data-net="ping" data-ip="${esc(h.ip)}">Ping</button>
        ${h.ports.includes(5555) ? `<button class="small-btn" data-net="adb" data-ip="${esc(h.ip)}">ADB connect</button>` : ''}
        ${h.ports.includes(8765) ? `<button class="small-btn" data-net="agent" data-ip="${esc(h.ip)}">Agent :8765</button>` : ''}
      </td>
    </tr>`).join('');
}

function bindNetwork() {
  const scanBtn = $('#btnNetScan');
  const tbody = $('#netTable tbody');
  const btnHtml = scanBtn ? scanBtn.innerHTML : '';
  if (scanBtn) scanBtn.addEventListener('click', async () => {
    if (state.netScanning) return;
    state.netScanning = true;
    scanBtn.disabled = true;
    scanBtn.textContent = '◌ Scanning /24…';
    if (tbody) tbody.innerHTML = '<tr><td colspan="5" class="muted">Pinging 254 addresses on the local subnet in parallel, then probing ARP / DNS / ports…</td></tr>';
    try {
      state.lan = await ac.network.scan();
      try { state.netInfo = await ac.network.info(); } catch (_) {}
      renderNetCards();
      renderLan();
      toast(`LAN scan complete — ${state.lan.hosts.length} host(s) responded`, 'ok');
    } catch (e) {
      toast(errMsg(e), 'error');
      if (tbody) tbody.innerHTML = '<tr><td colspan="5" class="muted">Scan failed.</td></tr>';
    } finally {
      state.netScanning = false;
      scanBtn.disabled = false;
      scanBtn.innerHTML = btnHtml;
    }
  });
  if (tbody) tbody.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-net]');
    if (!btn) return;
    const { net, ip } = btn.dataset;
    try {
      if (net === 'ping') {
        btn.disabled = true;
        const r = await ac.network.ping(ip);
        toast(r.ok ? `${ip} replied${r.ms != null ? ` in ${r.ms} ms` : ''}` : `${ip} did not respond`, r.ok ? 'ok' : 'error');
        btn.disabled = false;
      } else if (net === 'adb') {
        btn.disabled = true;
        const out = await ac.devices.connect(`${ip}:5555`);
        const text = `${out.stdout || ''}${out.stderr || ''}`.trim();
        toast(text || `ADB connect ${ip}:5555 sent`, /connected to|already connected/i.test(text) ? 'ok' : 'error');
        await refreshDevices(true);
        btn.disabled = false;
      } else if (net === 'agent') {
        await ac.openExternal(`http://${ip}:8765/ping`);
      }
    } catch (err) {
      toast(errMsg(err), 'error');
      if (btn) btn.disabled = false;
    }
  });
}

// ------------------------------------------------------------------ palette ---

function paletteActions() {
  const none = () => needDevice();
  return [
    { group: 'Navigate', ic: '◈', label: 'Mirror & Control', hint: '1', run: () => switchTab('mirror') },
    { group: 'Navigate', ic: '◎', label: 'Tracking', hint: '2', run: () => switchTab('track') },
    { group: 'Navigate', ic: '▦', label: 'Installed apps', hint: '3', run: () => switchTab('apps') },
    { group: 'Navigate', ic: '▤', label: 'Files', hint: '4', run: () => switchTab('files') },
    { group: 'Navigate', ic: '◉', label: 'Notifications', hint: '5', run: () => switchTab('notifications') },
    { group: 'Navigate', ic: '›_', label: 'Shell & Logcat', hint: '6', run: () => switchTab('shell') },
    { group: 'Navigate', ic: '⚙', label: 'Tools & Companion Agent', hint: '7', run: () => switchTab('tools') },
    { group: 'Navigate', ic: '◐', label: 'Device controls', hint: '8', run: () => switchTab('controls') },
    { group: 'Navigate', ic: '⚡', label: 'Smart automations', hint: '9', run: () => switchTab('automate') },
    { group: 'Navigate', ic: '⌁', label: 'LAN scanner', hint: '0', run: () => switchTab('network') },
    { group: 'Device', ic: '↻', label: 'Refresh devices', run: () => refreshDevices() },
    { group: 'Device', ic: '＋', label: 'Show / hide link device panel', run: () => $('#toggleConnect').click() },
    { group: 'Device', ic: '◎', label: 'Refresh tracking snapshot', run: () => refreshTrack() },
    { group: 'Device', ic: '◆', label: 'Open Companion Agent on phone', run: () => { switchTab('tools'); $('#btnAgentOpen').click(); } },
    { group: 'Device', ic: '⬇', label: 'Install & set up Companion Agent', run: () => { switchTab('tools'); $('#btnAgentSetup').click(); } },
    { group: 'Mirror', ic: state.mirroring ? '■' : '▶', label: state.mirroring ? 'Stop mirror' : 'Start mirror', run: () => (state.mirroring ? stopMirror() : (switchTab('mirror'), startMirror())) },
    { group: 'Mirror', ic: '⤢', label: 'Toggle fullscreen stage', hint: 'Esc', run: () => { switchTab('mirror'); toggleStageFull(); } },
    { group: 'Mirror', ic: '◉', label: 'Take screenshot to PC', run: () => { switchTab('tools'); $('#btnScreenshot').click(); } },
    { group: 'Controls', ic: '◐', label: 'Read device controls from phone', run: () => switchTab('controls') },
    { group: 'Controls', ic: '☾', label: 'Lock phone screen', run: () => { if (!none()) return; return ac.input.key('sleep').then(() => toast('Screen locked', 'ok')); } },
    { group: 'Controls', ic: '☀', label: 'Wake phone screen', run: () => { if (!none()) return; return ac.input.key('wakeup').then(() => toast('Wake sent', 'ok')); } },
    { group: 'Automations', ic: '⚡', label: 'New automation rule', run: () => { switchTab('automate'); $('#btnAutoNew').click(); } },
    { group: 'Automations', ic: '⌫', label: 'Clear telemetry history', run: async () => {
      if (!none()) return;
      await ac.history.clear(); state.history = { samples: [], locations: [] };
      toast('Telemetry history cleared', 'ok');
      if (state.activeTab === 'track') await refreshTrack();
    } },
    { group: 'Network', ic: '◎', label: 'Scan local network (LAN)', run: () => { switchTab('network'); $('#btnNetScan').click(); } },
    { group: 'Logcat', ic: state.logcatLive ? '■' : '●', label: state.logcatLive ? 'Stop live logcat' : 'Start live logcat', run: () => { switchTab('shell'); $('#btnLogcatLive').click(); } },
    { group: 'Logcat', ic: '↧', label: 'Dump logcat', run: () => { switchTab('shell'); $('#btnLogcatDump').click(); } },
    { group: 'Logcat', ic: '⌫', label: 'Clear logcat output', run: () => { switchTab('shell'); $('#btnLogcatClear').click(); } },
    { group: 'Lists', ic: '▦', label: 'Refresh installed apps', run: () => { switchTab('apps'); } },
    { group: 'Lists', ic: '▤', label: 'Refresh files', run: () => { switchTab('files'); } },
    { group: 'Lists', ic: '◉', label: 'Refresh notifications', run: () => { switchTab('notifications'); } },
    { group: 'Lists', ic: '›_', label: 'Clear shell history', run: () => { state.shellHistory = []; state.shellHistIdx = -1; toast('Shell history cleared'); } },
  ];
}

function openPalette() {
  state.paletteOpen = true;
  state.paletteIdx = 0;
  const pal = $('#palette');
  pal.classList.remove('hidden');
  const inp = $('#paletteInput');
  inp.value = '';
  renderPalette('');
  requestAnimationFrame(() => inp.focus());
}

function closePalette() {
  state.paletteOpen = false;
  $('#palette').classList.add('hidden');
}

function renderPalette(query) {
  const q = String(query || '').trim().toLowerCase();
  const all = paletteActions();
  const items = q ? all.filter((a) => `${a.group} ${a.label}`.toLowerCase().includes(q)) : all;
  state.paletteFiltered = items;
  if (state.paletteIdx >= items.length) state.paletteIdx = 0;
  const list = $('#paletteList');
  if (!items.length) { list.innerHTML = '<div class="pal-empty">No matching command</div>'; return; }
  let html = '';
  let lastGroup = '';
  items.forEach((a, i) => {
    if (a.group !== lastGroup) { html += `<div class="pal-group">${esc(a.group)}</div>`; lastGroup = a.group; }
    html += `<div class="pal-item ${i === state.paletteIdx ? 'active' : ''}" data-idx="${i}">
      <span class="pal-ic">${esc(a.ic || '›')}</span>
      <span class="pal-label">${esc(a.label)}</span>
      ${a.hint ? `<span class="pal-hint">${esc(a.hint)}</span>` : ''}
    </div>`;
  });
  list.innerHTML = html;
  const active = list.querySelector('.pal-item.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

function runPalette(idx) {
  const item = state.paletteFiltered[idx];
  if (!item) return;
  closePalette();
  try { const r = item.run(); if (r && r.catch) r.catch((e) => toast(errMsg(e), 'error')); }
  catch (e) { toast(errMsg(e), 'error'); }
}

function bindPalette() {
  const pal = $('#palette');
  const inp = $('#paletteInput');
  const list = $('#paletteList');

  $('#openPalette').addEventListener('click', () => (state.paletteOpen ? closePalette() : openPalette()));
  pal.addEventListener('mousedown', (e) => { if (e.target === pal) closePalette(); });
  inp.addEventListener('input', () => { state.paletteIdx = 0; renderPalette(inp.value); });
  inp.addEventListener('keydown', (e) => {
    const len = state.paletteFiltered.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); if (len) { state.paletteIdx = (state.paletteIdx + 1) % len; renderPalette(inp.value); } }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (len) { state.paletteIdx = (state.paletteIdx - 1 + len) % len; renderPalette(inp.value); } }
    else if (e.key === 'Enter') { e.preventDefault(); runPalette(state.paletteIdx); }
    else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
  });
  list.addEventListener('click', (e) => {
    const it = e.target.closest('.pal-item');
    if (it) runPalette(Number(it.dataset.idx));
  });
  list.addEventListener('mousemove', (e) => {
    const it = e.target.closest('.pal-item');
    if (!it) return;
    const idx = Number(it.dataset.idx);
    if (idx === state.paletteIdx) return;
    state.paletteIdx = idx;
    $$('.pal-item', list).forEach((el) => el.classList.toggle('active', Number(el.dataset.idx) === idx));
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (state.paletteOpen) closePalette(); else openPalette();
      return;
    }
    if (e.key === 'Escape') {
      if (state.paletteOpen) { closePalette(); return; }
      const layout = $('.mirror-layout');
      if (layout && layout.classList.contains('stage-full')) { toggleStageFull(false); return; }
    }
    const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);
    if (!typing && !state.paletteOpen && !mod && !e.altKey && /^[0-9]$/.test(e.key)) {
      const idx = e.key === '0' ? 9 : Number(e.key) - 1;
      if (TABS[idx]) switchTab(TABS[idx]);
    }
  });
}

// -------------------------------------------------------------------- clock ---

function updateClock() {
  const now = new Date();
  const tEl = $('#clockTime');
  const dEl = $('#clockDate');
  if (tEl) tEl.textContent = now.toLocaleTimeString([], { hour12: false });
  if (dEl) dEl.textContent = now.toLocaleDateString([], { weekday: 'short', day: '2-digit', month: 'short' });
}

// -------------------------------------------------------------------- init ---

async function init() {
  bindConnect();
  bindMirrorEvents();
  bindMirrorInteraction();
  bindMirrorControls();
  bindApps();
  bindFiles();
  bindShell();
  bindTools();
  bindControls();
  bindAutomations();
  bindNetwork();
  bindPalette();
  updateClock();
  setInterval(updateClock, 1000);

  const notifList = $('#notifList');
  if (notifList) notifList.addEventListener('click', async (e) => {
    const chip = e.target.closest('.otp-chip');
    if (!chip) return;
    const code = chip.dataset.otp;
    const ok = await copyText(code);
    toast(ok ? `Copied code ${code} to clipboard` : `Could not copy — code is ${code}`, ok ? 'ok' : 'error');
  });

  $('#nav').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b) switchTab(b.dataset.tab);
  });

  $('#refreshDevices').addEventListener('click', () => refreshDevices());
  $('#deviceSelect').addEventListener('change', async (e) => {
    const serial = e.target.value;
    if (!serial) return;
    try {
      await ac.devices.select(serial);
      state.current = serial;
      renderChrome();
      await onDeviceChanged(true);
    } catch (err) { toast(errMsg(err), 'error'); }
  });

  $('#btnTrackRefresh').addEventListener('click', () => refreshTrack().catch((e) => toast(errMsg(e), 'error')));
  $('#trackAuto').addEventListener('change', () => {
    if (state.activeTab !== 'track') return;
    if ($('#trackAuto').checked) startTrackAuto(); else stopTrackAuto();
  });
  $('#btnNotifRefresh').addEventListener('click', () => loadNotifs().catch((e) => toast(errMsg(e), 'error')));

  try {
    state.info = await ac.appInfo();
    const base = String(state.info.adbPath).split(/[\\/]/).pop();
    const el = $('#sideAdb');
    el.textContent = base;
    el.title = state.info.adbPath;
    el.style.color = state.info.found ? '' : 'var(--amber)';
  } catch (_) {}

  await refreshDevices(true);
  refreshAgentStatus(true).catch(() => {});

  setInterval(() => { refreshDevices(true).catch(() => {}); }, 3000);
  setInterval(() => { if (state.current) refreshAgentStatus(true).catch(() => {}); }, 7000);

  window.addEventListener('beforeunload', () => { try { ac.logcatStop(); } catch (_) {} });
}

window.addEventListener('DOMContentLoaded', init);


