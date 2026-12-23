/* D-Argo renderer extensions — hacker visuals + Argo-parity feature panels.
   Classic script sharing the global lexical scope with app.js ($ , esc, toast, state, ac…). */

// ============================================================ matrix rain ===

function initMatrixRain() {
  const cv = document.getElementById('matrixBg');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const chars = 'アカサタナハマヤラワ0123456789ABCDEF<>[]{}#$%&@*+=';
  let cols = 0;
  let drops = [];
  const size = 15;
  function resize() {
    cv.width = window.innerWidth;
    cv.height = window.innerHeight;
    cols = Math.ceil(cv.width / size);
    drops = new Array(cols).fill(0).map(() => Math.random() * -40);
    ctx.fillStyle = '#020604';
    ctx.fillRect(0, 0, cv.width, cv.height);
  }
  resize();
  window.addEventListener('resize', resize);
  let last = 0;
  function step(ts) {
    requestAnimationFrame(step);
    if (document.hidden) return;
    if (ts - last < 64) return;
    last = ts;
    ctx.fillStyle = 'rgba(2, 6, 4, 0.10)';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.font = `${size - 2}px "Cascadia Mono", Consolas, monospace`;
    for (let i = 0; i < cols; i++) {
      const ch = chars[Math.floor(Math.random() * chars.length)];
      const y = drops[i] * size;
      const bright = Math.random() < 0.06;
      ctx.fillStyle = bright ? '#b9ffb0' : (Math.random() < 0.5 ? '#1fd65f' : '#0f8a3c');
      ctx.fillText(ch, i * size, y);
      if (y > cv.height && Math.random() > 0.975) drops[i] = 0;
      drops[i] = drops[i] + 1;
    }
  }
  requestAnimationFrame(step);
  // soft teal sweep lines in the background glow
  const glow = document.createElement('div');
  glow.className = 'matrix-glow';
  cv.parentElement.appendChild(glow);
}

function initBootOverlay() {
  const ov = document.getElementById('bootOverlay');
  if (!ov) return;
  const hide = () => {
    if (ov.classList.contains('done')) return;
    ov.classList.add('done');
    setTimeout(() => { ov.style.display = 'none'; }, 700);
  };
  const lines = Array.from(ov.querySelectorAll('.boot-lines > div'));
  lines.forEach((el, i) => {
    el.style.opacity = '0';
    setTimeout(() => { el.style.opacity = '1'; }, 180 + i * 190);
  });
  setTimeout(hide, 1500);
  ov.addEventListener('click', hide);
}

// =========================================================== shared helpers ===

function sortByDateDesc(list, key = 'date') {
  return list.slice().sort((a, b) => (Number(b[key]) || 0) - (Number(a[key]) || 0));
}

function fmtDateTime(ts) {
  if (!ts) return '—';
  return new Date(Number(ts)).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function el(id) { return document.getElementById(id); }
function setText(id, text) { const e = el(id); if (e) e.textContent = text; }
function setBadge(id, text, on) {
  const e = el(id);
  if (!e) return;
  e.textContent = text;
  e.className = `badge ${on ? 'on' : 'off'}`;
}

// ============================================================ tracking extras ===

let geoTabLoadedFor = null;
let lastGeoKey = '';
let lastGeoCity = '';

async function dargoOnTrack(s) {
  // diagnostics card
  const sim = s.sim || {};
  const mem = s.memory || {};
  const b = s.battery || {};
  const diag = el('diagInfo');
  if (diag) {
    const rows = [
      ['Carrier', sim.carrier || sim.simOperator || '—'],
      ['SIM state', sim.simState || '—'],
      ['Network', sim.networkType || '—'],
      ['SIM code', sim.simNumeric || '—'],
      ['Memory', mem.total ? `${fmtBytes(mem.available ?? mem.free ?? 0)} free of ${fmtBytes(mem.total)}` : '—'],
      ['Battery', b.level != null ? `${b.level}% · ${b.temperature != null ? b.temperature + ' °C' : '—'} · ${b.status || ''}` : '—'],
      ['Foreground', (s.foreground && s.foreground.package) || '—'],
    ];
    diag.innerHTML = rows.map(([k, v]) => `<div class="k">${esc(k)}</div><div class="v">${esc(String(v))}</div>`).join('');
  }
  setBadge('diagPill', sim.carrier || sim.networkType ? 'live' : 'ready', !!(sim.carrier || sim.networkType));

  // reverse geocode the live location (cached in main process)
  const loc = s.location;
  if (loc && loc.lat != null && loc.lon != null) {
    const card = Array.from(document.querySelectorAll('#trackGrid .card')).find((c) => {
      const h = c.querySelector('h3');
      return h && /^Location\b/.test(h.textContent || '');
    });
    if (card) {
      let line = card.querySelector('.geo-addr');
      if (!line) {
        line = document.createElement('div');
        line.className = 'geo-addr muted small';
        line.style.marginTop = '8px';
        card.appendChild(line);
      }
      const key = `${Number(loc.lat).toFixed(4)},${Number(loc.lon).toFixed(4)}`;
      if (key !== lastGeoKey) {
        lastGeoKey = key;
        line.textContent = 'resolving address…';
        ac.geo.reverse(loc.lat, loc.lon).then((r) => {
          if (key !== lastGeoKey) return;
          lastGeoCity = r && r.ok ? (r.displayName || '') : '';
          line.textContent = r && r.ok
            ? `📍 ${r.displayName}`
            : `📍 address lookup unavailable (${(r && r.error) || 'offline'})`;
        }).catch(() => { line.textContent = '📍 address lookup unavailable'; });
      } else if (lastGeoCity) {
        line.textContent = `📍 ${lastGeoCity}`;
      }
    }
  }

  // refresh geofence / unlock state on device change
  if (state.current && geoTabLoadedFor !== state.current) {
    geoTabLoadedFor = state.current;
    renderGeoList().catch(() => {});
    refreshUnlockStatus().catch(() => {});
    dargoLostStatus().catch(() => {});
  }
}

async function renderGeoList() {
  const wrap = el('geoList');
  if (!wrap) return;
  let fences = [];
  try { fences = await ac.geo.geofences(); } catch (_) { fences = []; }
  fences = Array.isArray(fences) ? fences : [];
  setText('geoCount', String(fences.length));
  if (!fences.length) {
    wrap.innerHTML = dgEmptyHtml({ icon: '◎', title: 'No zones yet', body: 'Add a geofence above: name it, load the live position, pick a radius and choose enter/exit alerts.' });
    return;
  }
  wrap.innerHTML = fences.map((f) => `
    <div class="geo-item ${f.inside ? 'inside' : ''}" data-geo="${esc(f.id)}">
      <div class="geo-main">
        <b>${esc(f.name)}</b>
        <span class="pill ${f.inside ? 'green' : 'gray'}">${f.inside ? 'INSIDE' : 'outside'}</span>
        <span class="pill blue">${Math.round(f.radius)} m</span>
        <div class="muted small mono">${Number(f.lat).toFixed(5)}, ${Number(f.lon).toFixed(5)} · ${f.onEnter ? 'enter' : ''}${f.onEnter && f.onExit ? ' + ' : ''}${f.onExit ? 'exit' : ''}${f.vibrate ? ' · vibrate' : ''}</div>
      </div>
      <div class="row" style="gap:6px;">
        <button class="small-btn" data-geo-act="center" title="Load into the form">Edit</button>
        <button class="small-btn" data-geo-act="map" title="Open in maps">Map</button>
        <button class="small-btn danger" data-geo-act="del">✕</button>
      </div>
    </div>`).join('');
}

function bindTrackExtras() {
  const useLive = el('btnGeoUseLive');
  if (useLive) useLive.addEventListener('click', () => {
    const loc = state.trackData && state.trackData.location;
    if (!loc) { toast('No live location yet — refresh tracking first', 'error'); return; }
    el('geoLat').value = Number(loc.lat).toFixed(6);
    el('geoLon').value = Number(loc.lon).toFixed(6);
    if (!el('geoName').value) el('geoName').value = `Zone @ ${nowHMS()}`;
    toast('Filled form with the live position', 'ok');
  });

  const saveGeo = el('btnGeoSave');
  if (saveGeo) saveGeo.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const fence = {
        name: el('geoName').value.trim() || 'Zone',
        lat: Number(el('geoLat').value),
        lon: Number(el('geoLon').value),
        radius: Number(el('geoRadius').value) || 150,
        onEnter: el('geoOnEnter').checked,
        onExit: el('geoOnExit').checked,
        vibrate: el('geoVibrate').checked,
      };
      if (!Number.isFinite(fence.lat) || !Number.isFinite(fence.lon)) { toast('Enter a valid latitude and longitude (or press “Use live position”)', 'error'); return; }
      await ac.geo.saveGeofence(fence);
      toast(`Zone “${fence.name}” saved`, 'ok');
      el('geoName').value = '';
      await renderGeoList();
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  const geoList = el('geoList');
  if (geoList) geoList.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-geo-act]');
    if (!btn) return;
    const row = btn.closest('[data-geo]');
    const id = row && row.dataset.geo;
    const act = btn.dataset.geoAct;
    try {
      const fences = await ac.geo.geofences();
      const f = (fences || []).find((x) => x.id === id);
      if (!f) return;
      if (act === 'del') {
        await ac.geo.removeGeofence(id);
        toast('Zone removed', 'ok');
        await renderGeoList();
      } else if (act === 'map') {
        ac.openExternal(`https://www.google.com/maps?q=${f.lat},${f.lon}`).catch(() => {});
      } else if (act === 'center') {
        el('geoName').value = f.name;
        el('geoLat').value = f.lat;
        el('geoLon').value = f.lon;
        el('geoRadius').value = f.radius;
        el('geoOnEnter').checked = f.onEnter !== false;
        el('geoOnExit').checked = f.onExit !== false;
        el('geoVibrate').checked = !!f.vibrate;
        el('geoName').focus();
      }
    } catch (err) { toast(errMsg(err), 'error'); }
  });

  ac.geo.onEvent((ev) => {
    if (!ev || !ev.fence) return;
    toast(`Geofence ${String(ev.type).toUpperCase()}: ${ev.fence.name} (${ev.dist} m)`, ev.type === 'enter' ? 'ok' : '');
    renderGeoList().catch(() => {});
  });

  // ---- remote unlock ----
  const uSave = el('btnUnlockSave');
  if (uSave) uSave.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const type = el('unlockType').value;
      const value = el('unlockValue').value.trim();
      if (!value) { toast('Enter the PIN or pattern digits first', 'error'); return; }
      await ac.unlock.save(type, value);
      el('unlockValue').value = '';
      toast(`Saved ${type} for this device (stored locally)`, 'ok');
      await refreshUnlockStatus();
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  const uClear = el('btnUnlockClear');
  if (uClear) uClear.addEventListener('click', async () => {
    if (!needDevice()) return;
    try { await ac.unlock.clear(); toast('Saved secret forgotten'); await refreshUnlockStatus(); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  const uNow = el('btnUnlockNow');
  if (uNow) uNow.addEventListener('click', async () => {
    if (!needDevice()) return;
    setText('unlockStatus', 'unlocking…');
    try {
      const r = await ac.unlock.run();
      setText('unlockStatus', `unlocked via ${r.method} (${nowHMS()})`);
      toast(`Phone unlocked via ${r.method}`, 'ok');
    } catch (e) {
      setText('unlockStatus', 'unlock failed');
      toast(errMsg(e), 'error');
    }
  });

  // ---- lost-phone mode ----
  const lostBtn = el('btnLostToggle');
  if (lostBtn) lostBtn.addEventListener('click', async () => {
    if (!needDevice()) return;
    const active = lostBtn.dataset.active === '1';
    lostBtn.disabled = true;
    try {
      if (!active) {
        setText('lostStatus', 'activating…');
        const r = await ac.lost.activate();
        const out = el('lostOut');
        if (out) {
          out.classList.remove('hidden');
          out.textContent = `> LOST-PHONE MODE ACTIVE ${nowHMS()}\n` + (r.actions || []).map((a) => `  ✓ ${a}`).join('\n') + (r.capture ? `\n  capture: ${r.capture.name}` : '') + '\n> polling GPS every 1s — watch the location card / trail.';
        }
        setLostUi(true);
        toast('Lost-Phone mode ACTIVE — siren on, screen locked, GPS polling', 'ok');
        dargoRefreshCaptures().catch(() => {});
      } else {
        await ac.lost.deactivate();
        setLostUi(false);
        toast('Lost-Phone mode deactivated', 'ok');
      }
    } catch (e) { toast(errMsg(e), 'error'); }
    finally { lostBtn.disabled = false; }
  });
  ac.lost.onLocation((loc) => {
    const out = el('lostOut');
    if (out && loc) {
      const line = `> ${nowHMS()}  ${Number(loc.lat).toFixed(5)}, ${Number(loc.lon).toFixed(5)}  ±${Math.round(loc.accuracy || 0)}m`;
      out.textContent = (out.textContent || '') + '\n' + line;
      out.scrollTop = out.scrollHeight;
      if (state.activeTab === 'track') refreshTrack().catch(() => {});
    }
  });
}

function setLostUi(active) {
  const btn = el('btnLostToggle');
  if (!btn) return;
  btn.dataset.active = active ? '1' : '0';
  btn.textContent = active ? '☠ DEACTIVATE LOST-PHONE MODE' : '☠ ACTIVATE LOST-PHONE MODE';
  btn.classList.toggle('pulsing', active);
  setText('lostStatus', active ? `ACTIVE since ${nowHMS()} · siren + GPS 1 s` : 'inactive');
}

async function dargoLostStatus() {
  try {
    const r = await ac.lost.status();
    if (r && r.active && r.serial === state.current) {
      const btn = el('btnLostToggle');
      if (btn && btn.dataset.active !== '1') {
        btn.dataset.active = '1';
        btn.textContent = '☠ DEACTIVATE LOST-PHONE MODE';
        btn.classList.add('pulsing');
        setText('lostStatus', 'ACTIVE · siren + GPS 1 s');
      }
    } else if (el('btnLostToggle')) {
      setLostUi(false);
    }
  } catch (_) {}
}

async function refreshUnlockStatus() {
  const s = el('unlockStatus');
  if (!s) return;
  if (!state.current) { s.textContent = 'no device selected'; return; }
  try {
    const u = await ac.unlock.get();
    if (u && u.value) {
      s.textContent = `${u.type === 'pattern' ? 'pattern' : 'PIN'} saved (${u.type === 'pattern' ? u.value.length : '•'.repeat(String(u.value).length)} chars) · updated ${fmtDateTime(u.updatedAt)}`;
    } else {
      s.textContent = 'no secret saved for this device';
    }
  } catch (_) { s.textContent = 'no secret saved for this device'; }
}

// ======================================================== controls extras ===

const origRenderControls = renderControls;
renderControls = function (c) {
  origRenderControls(c);
  try {
    if (!c) return;
    const key = el('ctlDevToggle') ? el('ctlDevToggle').value : 'developerOptions';
    if (el('ctlDevState')) el('ctlDevState').checked = key === 'wirelessDebugging' ? !!c.wirelessDebugging : !!c.developerOptions;
    setBadge('ctlAgentPill', 'agent extras', state.agentOnline);
  } catch (_) {}
};

async function applyDevToggle() {
  if (!needDevice()) return;
  const key = el('ctlDevToggle').value;
  const on = el('ctlDevState').checked;
  try {
    await ac.controls.set(key, on);
    toast(`${key === 'wirelessDebugging' ? 'Wireless debugging' : 'Developer options'} ${on ? 'enabled' : 'disabled'}`, 'ok');
    await loadControls();
  } catch (e) { toast(errMsg(e), 'error'); try { await loadControls(); } catch (_) {} }
}

function bindControlsExtras() {
  const devSel = el('ctlDevToggle');
  if (devSel) devSel.addEventListener('change', () => { if (state.controls) origRenderControls(state.controls), dargoOnControlsSync(); });
  const devChk = el('ctlDevState');
  if (devChk) devChk.addEventListener('change', applyDevToggle);
  const applyBtn = el('btnCtlDevApply');
  if (applyBtn) applyBtn.addEventListener('click', applyDevToggle);

  const diagBtn = el('btnDiag');
  if (diagBtn) diagBtn.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const s = await ac.track();
      state.trackData = s;
      await dargoOnTrack(s);
      toast('Diagnostics read from phone', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  const boostBtn = el('btnBoost');
  if (boostBtn) boostBtn.addEventListener('click', async () => {
    if (!needDevice()) return;
    const out = el('boostOut');
    const busy = dgBusy(boostBtn, 'Boosting…');
    try {
      const r = await ac.tools.boost();
      const b = r.before || {}, a = r.after || {};
      const freed = Math.max(0, (a.available || 0) - (b.available || 0));
      if (out) {
        out.classList.remove('hidden');
        out.textContent = `> memory before: ${fmtBytes(b.available)} available / ${fmtBytes(b.total)}\n> memory after : ${fmtBytes(a.available)} available / ${fmtBytes(a.total)}\n> freed ${fmtBytes(freed)} by killing background apps${r.output ? '\n' + r.output : ''}`;
      }
      toast(`Memory boost done — freed ${fmtBytes(freed)}`, 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
    finally { busy.done(); }
  });

  // ---- storage analyzer & backups ----
  const analyze = el('btnAnalyzeStorage');
  if (analyze) analyze.addEventListener('click', async () => {
    if (!needDevice()) return;
    const body = el('storageBody');
    setBadge('storagePill', 'scanning…', false);
    const prog = dgProgress(body, { indeterminate: true });
    try {
      const r = await ac.storage.analyze();
      prog.done();
      renderStorage(r);
      setBadge('storagePill', `scanned ${nowHMS()}`, true);
      toast('Storage analysis complete', 'ok');
    } catch (e) { prog.done(); setBadge('storagePill', 'failed', false); toast(errMsg(e), 'error'); }
  });
  const pull = el('btnBackupPull');
  if (pull) pull.addEventListener('click', async () => {
    if (!needDevice()) return;
    const out = el('backupOut');
    const src = (el('backupPath').value || '').trim() || '/sdcard/DCIM';
    const busy = dgBusy(pull, 'Backing up…');
    try {
      if (out) { out.classList.remove('hidden'); out.textContent = `> pulling ${src} → Documents\\D-Argo Backups …`; }
      const r = await ac.storage.pullBackup(src);
      if (out) out.textContent = `> backup ${r.ok ? 'complete' : 'finished with warnings'}\n> source: ${r.source}\n> destination: ${r.destDir}\n${r.output || ''}`;
      toast(r.ok ? `Backup saved to ${r.destDir}` : 'Backup finished with warnings', r.ok ? 'ok' : 'error');
    } catch (e) { if (out) out.textContent = `> backup failed: ${errMsg(e)}`; toast(errMsg(e), 'error'); }
    finally { busy.done(); }
  });
  const openB = el('btnBackupOpen');
  if (openB) openB.addEventListener('click', () => ac.storage.openBackups().catch((e) => toast(errMsg(e), 'error')));

  // ---- volume / clipboard / alarm / vibrate / MDM ----
  const volGet = el('btnVolGet');
  if (volGet) volGet.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.volume.get();
      const streams = ['music', 'ring', 'alarm', 'call', 'notification'];
      for (const s of streams) {
        const info = r && r[s];
        const slider = document.querySelector(`.vol-range[data-stream="${s}"]`);
        if (info && slider) { slider.value = info.percent; const lbl = el(`vol-${s}-val`); if (lbl) lbl.textContent = `${info.percent}%`; }
      }
      toast('Volume streams read', 'ok');
      setBadge('ctlAgentPill', 'agent online', true);
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.querySelectorAll('.vol-range').forEach((slider) => {
    slider.addEventListener('input', () => { const lbl = el(`vol-${slider.dataset.stream}-val`); if (lbl) lbl.textContent = `${slider.value}%`; });
    slider.addEventListener('change', async () => {
      if (!needDevice()) return;
      try {
        await ac.volume.set(slider.dataset.stream, Number(slider.value));
        toast(`Volume ${slider.dataset.stream} → ${slider.value}%`, 'ok');
      } catch (e) { toast(errMsg(e), 'error'); }
    });
  });
  const clipGet = el('btnClipGet');
  if (clipGet) clipGet.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.clipboard.get();
      const text = r && r.text != null ? String(r.text) : '';
      setText('clipStatus', `clipboard: ${text ? text.slice(0, 60) : '(empty)'}`);
      if (text) { el('clipValue').value = text; const ok = await copyText(text); toast(ok ? 'Phone clipboard copied to PC clipboard' : 'Read phone clipboard', 'ok'); }
      else toast('Phone clipboard is empty', '');
    } catch (e) { setText('clipStatus', 'clipboard read failed'); toast(errMsg(e), 'error'); }
  });
  const clipSet = el('btnClipSet');
  if (clipSet) clipSet.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const text = el('clipValue').value;
      if (!text) { toast('Type text to push first', 'error'); return; }
      await ac.clipboard.set(text);
      setText('clipStatus', `clipboard: pushed ${text.length} chars`);
      toast('Text copied into phone clipboard', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  const alarmStart = el('btnAlarmStart');
  if (alarmStart) alarmStart.addEventListener('click', async () => {
    if (!needDevice()) return;
    try { await ac.alarm.start(); toast('Alarm siren started on phone', 'ok'); } catch (e) { toast(errMsg(e), 'error'); }
  });
  const alarmStop = el('btnAlarmStop');
  if (alarmStop) alarmStop.addEventListener('click', async () => {
    if (!needDevice()) return;
    try { await ac.alarm.stop(); toast('Alarm stopped', 'ok'); } catch (e) { toast(errMsg(e), 'error'); }
  });
  const vib = el('btnVibrate');
  if (vib) vib.addEventListener('click', async () => {
    if (!needDevice()) return;
    try { await ac.vibrate(700); toast('Phone vibrating', 'ok'); } catch (e) { toast(errMsg(e), 'error'); }
  });
  const mdmOut = (text) => { const o = el('mdmOut'); if (o) { o.classList.remove('hidden'); o.textContent = text; } };
  const mdmStatus = el('btnMdmStatus');
  if (mdmStatus) mdmStatus.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.mdm.status();
      mdmOut(`> deviceOwner: ${!!r.deviceOwner}\n> adminActive: ${!!r.adminActive}`);
      setBadge('mdmPill', r.deviceOwner ? 'device owner' : r.adminActive ? 'admin active' : 'not active', !!(r.deviceOwner || r.adminActive));
    } catch (e) { mdmOut(`> ${errMsg(e)}`); setBadge('mdmPill', 'error', false); toast(errMsg(e), 'error'); }
  });
  const mdmCamOff = el('btnMdmCamOff');
  if (mdmCamOff) mdmCamOff.addEventListener('click', async () => { try { await ac.mdm.camera(true); mdmOut('> camera disabled via device admin'); toast('Camera disabled', 'ok'); } catch (e) { mdmOut(`> ${errMsg(e)}`); toast(errMsg(e), 'error'); } });
  const mdmCamOn = el('btnMdmCamOn');
  if (mdmCamOn) mdmCamOn.addEventListener('click', async () => { try { await ac.mdm.camera(false); mdmOut('> camera enabled'); toast('Camera enabled', 'ok'); } catch (e) { mdmOut(`> ${errMsg(e)}`); toast(errMsg(e), 'error'); } });
  const mdmLock = el('btnMdmLock');
  if (mdmLock) mdmLock.addEventListener('click', async () => { try { await ac.mdm.lock(); mdmOut('> device locked'); toast('Device locked', 'ok'); } catch (e) { mdmOut(`> ${errMsg(e)}`); toast(errMsg(e), 'error'); } });
  const mdmHide = el('btnMdmHide');
  if (mdmHide) mdmHide.addEventListener('click', async () => {
    const pkg = (el('mdmPkg').value || '').trim();
    if (!pkg) { toast('Enter a package name to hide', 'error'); return; }
    try { await ac.mdm.hide(pkg, true); mdmOut(`> hidden: ${pkg}`); toast(`Hidden ${pkg}`, 'ok'); } catch (e) { mdmOut(`> ${errMsg(e)}`); toast(errMsg(e), 'error'); }
  });
  const mdmUnhide = el('btnMdmUnhide');
  if (mdmUnhide) mdmUnhide.addEventListener('click', async () => {
    const pkg = (el('mdmPkg').value || '').trim();
    if (!pkg) { toast('Enter a package name to unhide', 'error'); return; }
    try { await ac.mdm.hide(pkg, false); mdmOut(`> visible: ${pkg}`); toast(`Unhid ${pkg}`, 'ok'); } catch (e) { mdmOut(`> ${errMsg(e)}`); toast(errMsg(e), 'error'); }
  });

  // ---- UI tree modal ----
  const modal = el('uiTreeModal');
  const openTree = () => { if (!needDevice()) return; modal.classList.remove('hidden'); refreshUiTree(); };
  const closeTree = () => modal.classList.add('hidden');
  const treeBtn = el('btnUiTree');
  if (treeBtn) treeBtn.addEventListener('click', openTree);
  const treeClose = el('btnUiTreeClose');
  if (treeClose) treeClose.addEventListener('click', closeTree);
  const treeRefresh = el('btnUiTreeRefresh');
  if (treeRefresh) treeRefresh.addEventListener('click', refreshUiTree);
  if (modal) modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeTree(); });
  const treeList = el('uiTreeList');
  if (treeList) treeList.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-tap]');
    if (!btn) return;
    const row = btn.closest('.uitree-row');
    if (row) treeList.querySelectorAll('.uitree-row').forEach((x) => x.classList.toggle('dg-selected', x === row));
    try { await ac.a11y.tap(Number(btn.dataset.tap)); toast(`Tapped node #${btn.dataset.tap}`, 'ok'); setTimeout(refreshUiTree, 900); }
    catch (err) { toast(errMsg(err), 'error'); }
  });
  if (modal) modal.addEventListener('click', async (e) => {
    const g = e.target.closest('button[data-a11yglobal]');
    if (!g) return;
    try { await ac.a11y.global(g.dataset.a11yglobal); toast(`Global action: ${g.dataset.a11yglobal}`, 'ok'); setTimeout(refreshUiTree, 900); }
    catch (err) { toast(errMsg(err), 'error'); }
  });
  const gestBtn = el('btnA11yGesture');
  if (gestBtn) gestBtn.addEventListener('click', async () => {
    const raw = (el('a11yGestureInput').value || '').trim();
    const pts = raw.split(';').map((p) => p.trim()).filter(Boolean);
    if (pts.length < 2 || !pts.every((p) => /^\d+\s*,\s*\d+$/.test(p))) { toast('Use at least two points like 540,1600;540,600', 'error'); return; }
    try {
      await ac.a11y.gesture(pts.map((p) => p.replace(/\s+/g, '')), Number(el('a11yGestureMs').value) || 400);
      toast('Gesture drawn on phone', 'ok');
    } catch (err) { toast(errMsg(err), 'error'); }
  });
}

function dargoOnControlsSync() {
  if (!state.controls) return;
  origRenderControls(state.controls);
  const key = el('ctlDevToggle') ? el('ctlDevToggle').value : 'developerOptions';
  if (el('ctlDevState')) el('ctlDevState').checked = key === 'wirelessDebugging' ? !!state.controls.wirelessDebugging : !!state.controls.developerOptions;
}

function renderStorage(r) {
  const body = el('storageBody');
  if (!body) return;
  const cats = (r && r.categories) || [];
  const largest = (r && r.largest) || [];
  const maxKb = Math.max(1, ...cats.map((c) => c.kb), 1);
  const catHtml = cats.length ? cats.map((c) => `
    <div class="st-row">
      <span class="st-path mono" title="${esc(c.path)}">${esc(c.path)}</span>
      <div class="st-bar"><i style="width:${Math.max(2, Math.round((c.kb / maxKb) * 100))}%"></i></div>
      <span class="st-size mono">${fmtBytes(c.bytes)}</span>
    </div>`).join('') : '<div class="placeholder small">No folders reported.</div>';
  const bigHtml = largest.length ? largest.map((c) => `
    <div class="st-big" title="${esc(c.path)}"><span class="mono">${esc(c.path)}</span><b>${fmtBytes(c.bytes)}</b></div>`).join('') : '<div class="muted small">—</div>';
  body.innerHTML = `<div class="st-col"><div class="st-title">Top-level folders</div>${catHtml}</div><div class="st-col"><div class="st-title">Largest items</div>${bigHtml}</div>`;
}

async function refreshUiTree() {
  const list = el('uiTreeList');
  const meta = el('uiTreeMeta');
  dgSkeleton(list, 4);
  try {
    const r = await ac.a11y.tree();
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not read UI tree');
    const rows = [];
    const walk = (node, depth) => {
      if (!node) return;
      rows.push({ ...node, depth });
      (node.kids || []).forEach((k) => walk(k, depth + 1));
    };
    walk(r.tree, 0);
    if (meta) meta.textContent = `${r.count || rows.length} nodes`;
    if (!list) return;
    if (!rows.length) {
      list.innerHTML = dgEmptyHtml({ icon: '◐', title: 'Nothing in the tree', body: 'The accessibility service may be off on the phone. Enable D-Argo Accessibility in Android Settings › Accessibility.', act: 'refresh-tree', actLabel: 'Read again' });
      return;
    }
    list.innerHTML = rows.map((n) => `
      <div class="uitree-row" data-node="${n.i}">
        <span class="uitree-indent" style="width:${Math.min(160, n.depth * 16)}px"></span>
        <span class="uicls">${esc(n.cls || 'Node')}</span>
        ${n.text ? `<span class="uitext">“${esc(String(n.text).slice(0, 80))}”</span>` : ''}
        ${n.desc && n.desc !== n.text ? `<span class="uidesc">${esc(String(n.desc).slice(0, 60))}</span>` : ''}
        ${n.id ? `<span class="uiid mono">${esc(n.id)}</span>` : ''}
        <span class="uibounds mono">${esc((n.b || []).join(','))}</span>
        ${n.click ? '<span class="pill green">click</span>' : ''}${n.edit ? '<span class="pill amber">edit</span>' : ''}
        <span class="spacer" style="flex:1;"></span>
        <button class="small-btn" data-tap="${n.i}">Tap</button>
      </div>`).join('');
  } catch (e) {
    if (meta) meta.textContent = 'error';
    if (list) list.innerHTML = `<div class="placeholder small">${esc(errMsg(e))}</div>`;
  }
}

// ================================================================== camera ===

let camPoll = null, camOpen = false, camBusy = false, camTorchOn = false, camRecording = false, camFrames = 0;
let voiceRecording = false, screenRecording = false, screenPoll = null;
let capLoading = false;

async function dargoCamOpen() {
  if (!needDevice()) return;
  const lens = el('camLens').value || 'back';
  const btn = el('btnCamOpen');
  if (btn) { btn.disabled = true; btn.textContent = '… opening'; }
  try {
    await ac.camera.open(lens);
    camOpen = true;
    camFrames = 0;
    setBadge('camLivePill', 'LIVE', true);
    setText('camStatus', `camera open (${lens})`);
    const ph = el('camPlaceholder');
    if (ph) ph.style.display = 'none';
    stopCamPoll();
    camPoll = setInterval(async () => {
      if (camBusy || !camOpen) return;
      camBusy = true;
      try {
        const url = await ac.camera.frame();
        if (url) {
          const img = el('camFrame');
          if (img) { img.src = url; img.classList.add('live'); }
          camFrames++;
          const ph2 = el('camPlaceholder'); if (ph2) ph2.style.display = 'none';
        }
      } catch (_) {} finally { camBusy = false; }
    }, 450);
    toast(`Camera opened (${lens})`, 'ok');
  } catch (e) {
    camOpen = false;
    setBadge('camLivePill', 'OFFLINE', false);
    setText('camStatus', 'camera failed');
    toast(errMsg(e), 'error');
  } finally { if (btn) { btn.disabled = false; btn.textContent = '▶ Open camera'; } }
}

function stopCamPoll() {
  if (camPoll) { clearInterval(camPoll); camPoll = null; }
}

async function dargoCamClose(silent) {
  stopCamPoll();
  const img = el('camFrame');
  if (img) { img.removeAttribute('src'); img.classList.remove('live'); }
  if (camOpen) {
    camOpen = false;
    try { await ac.camera.close(); } catch (_) {}
  }
  setBadge('camLivePill', 'OFFLINE', false);
  setText('camStatus', 'camera idle');
  const ph = el('camPlaceholder');
  if (ph) ph.style.display = '';
  if (!silent && state.current) toast('Camera closed', 'ok');
}

async function dargoCamPhoto() {
  if (!needDevice()) return;
  const lens = el('camLens').value || 'back';
  const btn = el('btnCamPhoto');
  if (btn) { btn.disabled = true; btn.textContent = '… capturing'; }
  try {
    const r = await ac.camera.photo(lens, true);
    if (r && r.capture) toast(`Photo saved → ${r.capture.name}`, 'ok');
    else toast('Photo captured', 'ok');
    await dargoRefreshCaptures();
  } catch (e) { toast(errMsg(e), 'error'); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '◉ Capture photo'; } }
}

async function dargoCamRecordToggle() {
  if (!needDevice()) return;
  const btn = el('btnCamRecord');
  const lens = el('camLens').value || 'back';
  if (btn) btn.disabled = true;
  try {
    if (!camRecording) {
      await ac.camera.videoStart(lens);
      camRecording = true;
      if (btn) { dgSwapText(btn, '■ Stop video'); btn.classList.add('recording'); }
      toast('Video recording started on phone', 'ok');
      setText('camStatus', 'recording video…');
    } else {
      if (btn) dgSwapText(btn, '… saving');
      const cap = await ac.camera.videoStop();
      camRecording = false;
      if (btn) { dgSwapText(btn, '● Record video'); btn.classList.remove('recording'); }
      toast(`Video saved → ${cap.name} (${fmtBytes(cap.size)})`, 'ok');
      setText('camStatus', 'camera idle');
      await dargoRefreshCaptures();
    }
  } catch (e) {
    camRecording = false;
    if (btn) { dgSwapText(btn, '● Record video'); btn.classList.remove('recording'); }
    toast(errMsg(e), 'error');
  } finally { if (btn) btn.disabled = false; }
}

function bindCamera() {
  const open = el('btnCamOpen'); if (open) open.addEventListener('click', dargoCamOpen);
  const close = el('btnCamClose'); if (close) close.addEventListener('click', () => dargoCamClose(false));
  const photo = el('btnCamPhoto'); if (photo) photo.addEventListener('click', dargoCamPhoto);
  const rec = el('btnCamRecord'); if (rec) rec.addEventListener('click', dargoCamRecordToggle);
  const torch = el('btnCamTorch');
  if (torch) torch.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      camTorchOn = !camTorchOn;
      await ac.camera.torch(camTorchOn);
      torch.classList.toggle('primary', camTorchOn);
      toast(camTorchOn ? 'Torch ON' : 'Torch OFF', 'ok');
    } catch (e) { camTorchOn = !camTorchOn; toast(errMsg(e), 'error'); }
  });
  const zoom = el('camZoom');
  let zoomTimer = null;
  if (zoom) zoom.addEventListener('input', () => {
    setText('camZoomVal', `${zoom.value}%`);
    clearTimeout(zoomTimer);
    zoomTimer = setTimeout(async () => {
      if (!needDevice()) return;
      try { await ac.camera.zoom(Number(zoom.value)); } catch (e) { toast(errMsg(e), 'error'); }
    }, 350);
  });
  const lensSel = el('camLens');
  if (lensSel) lensSel.addEventListener('change', async () => {
    if (camOpen) { await dargoCamClose(true); await dargoCamOpen(); }
  });
  const listBtn = el('btnCamList');
  if (listBtn) listBtn.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.camera.list();
      const cams = (r && r.cameras) || [];
      setText('camInfo', cams.length ? cams.map((c) => `${c.lens || (c.facing === 'front' ? 'front' : 'back')} #${c.id} ${c.width || ''}x${c.height || ''}`).join(' · ') : 'no cameras reported');
      toast(`Detected ${cams.length} camera(s)`, 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  // voice recorder
  const vStart = el('btnVoiceStart');
  if (vStart) vStart.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      await ac.recorder.voiceStart();
      voiceRecording = true;
      setBadge('voicePill', 'REC', true);
      toast('Voice recording started on phone', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  const vStop = el('btnVoiceStop');
  if (vStop) vStop.addEventListener('click', async () => {
    if (!needDevice()) return;
    vStop.disabled = true;
    try {
      const cap = await ac.recorder.voiceStop();
      voiceRecording = false;
      setBadge('voicePill', 'idle', false);
      toast(`Voice clip saved → ${cap.name} (${fmtBytes(cap.size)})`, 'ok');
      await dargoRefreshCaptures();
    } catch (e) { toast(errMsg(e), 'error'); }
    finally { vStop.disabled = false; }
  });

  // screen recorder
  const sStart = el('btnScreenStart');
  if (sStart) sStart.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const secs = Number(el('screenSecs').value) || 180;
      const r = await ac.screenRec.start(secs);
      screenRecording = true;
      setBadge('screenPill', 'REC', true);
      toast(`Screen recording started (max ${r.limit}s)`, 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  const sStop = el('btnScreenStop');
  if (sStop) sStop.addEventListener('click', async () => {
    if (!needDevice()) return;
    sStop.disabled = true;
    try {
      const cap = await ac.screenRec.stop();
      screenRecording = false;
      setBadge('screenPill', 'idle', false);
      toast(`Screen recording saved → ${cap.name} (${fmtBytes(cap.size)})`, 'ok');
      await dargoRefreshCaptures();
    } catch (e) { toast(errMsg(e), 'error'); }
    finally { sStop.disabled = false; }
  });

  // captures
  const capRefresh = el('btnCapRefresh'); if (capRefresh) capRefresh.addEventListener('click', () => dargoRefreshCaptures());
  const capFolder = el('btnCapFolder'); if (capFolder) capFolder.addEventListener('click', () => ac.captures.openFolder().catch((e) => toast(errMsg(e), 'error')));
  const grid = el('capturesGrid');
  if (grid) grid.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-cap-id]');
    if (!item) return;
    const id = item.dataset.capId;
    const btn = e.target.closest('button[data-cap-act]');
    if (!btn || btn.dataset.capAct === 'open') {
      grid.querySelectorAll('[data-cap-id]').forEach((x) => x.classList.toggle('dg-selected', x === item));
    }
    try {
      if (btn && btn.dataset.capAct === 'del') {
        await ac.captures.remove(id);
        toast('Capture deleted', 'ok');
        await dargoRefreshCaptures();
        return;
      }
      if ((btn && btn.dataset.capAct === 'open') || !btn) {
        const preview = item.querySelector('.cap-preview');
        if (!preview || preview.dataset.loaded === '1') return;
        preview.innerHTML = '<span class="muted small">loading…</span>';
        const r = await ac.captures.read(id);
        preview.dataset.loaded = '1';
        if (r.mime.startsWith('image/')) preview.innerHTML = `<img src="${r.dataUrl}" alt="${esc(r.name)}" />`;
        else if (r.mime.startsWith('video/')) preview.innerHTML = `<video src="${r.dataUrl}" controls preload="metadata"></video>`;
        else if (r.mime.startsWith('audio/')) preview.innerHTML = `<audio src="${r.dataUrl}" controls></audio>`;
        else preview.innerHTML = '<span class="muted small">No inline preview — open the captures folder.</span>';
      }
    } catch (err) { toast(errMsg(err), 'error'); }
  });
}

async function dargoRefreshCaptures() {
  const grid = el('capturesGrid');
  if (!grid || capLoading) return;
  capLoading = true;
  if (!grid.dataset.loaded) dgSkeleton(grid, 3, 'thumb');
  try {
    const items = await ac.captures.list();
    setText('capCount', String(items.length));
    if (!items.length) {
      grid.innerHTML = dgEmptyHtml({ icon: '▣', title: 'No captures yet', body: 'Photos, videos, voice clips and screen recordings land here once you capture them.', act: 'open-camera', actLabel: 'Open camera' });
      grid.dataset.loaded = '1';
      return;
    }
    const icon = { image: '▣', video: '▶', audio: '♪', file: '▤' };
    grid.innerHTML = items.slice(0, 60).map((c) => `
      <div class="cap-item" data-cap-id="${esc(c.id)}">
        <div class="cap-preview" data-kind="${esc(c.kind)}"><span class="cap-ic">${icon[c.kind] || '▤'}</span></div>
        <div class="cap-meta">
          <b title="${esc(c.name)}">${esc(c.name)}</b>
          <span class="muted small">${fmtBytes(c.size)} · ${esc(c.kind)} · ${fmtDateTime(c.mtime)}</span>
        </div>
        <div class="cap-actions row-actions">
          <button class="small-btn" data-cap-act="open">Preview</button>
          <button class="dg-kebab" data-kebab aria-label="More actions" title="More actions">⋯</button>
          <div class="dg-row-menu hidden">
            <div class="dg-menu-sep"></div>
            <button class="danger" data-cap-act="del">Delete capture</button>
          </div>
        </div>
      </div>`).join('');
    grid.dataset.loaded = '1';
    dgHandoff(grid);
    // auto-preview the newest few images
    const newestImgs = items.filter((c) => c.kind === 'image' && c.size < 6 * 1024 * 1024).slice(0, 4);
    for (const c of newestImgs) {
      try {
        const r = await ac.captures.read(c.id);
        const node = grid.querySelector(`[data-cap-id="${CSS.escape(c.id)}"] .cap-preview`);
        if (node && !node.dataset.loaded) { node.innerHTML = `<img src="${r.dataUrl}" alt="${esc(r.name)}" />`; node.dataset.loaded = '1'; }
      } catch (_) {}
    }
  } catch (e) {
    grid.innerHTML = dgEmptyHtml({ icon: '⚠', title: 'Could not list captures', body: errMsg(e), act: 'load-captures', actLabel: 'Retry' });
  } finally { capLoading = false; }
}

async function dargoScreenStatus() {
  try {
    const r = await ac.screenRec.status();
    screenRecording = !!(r && r.running);
    setBadge('screenPill', screenRecording ? 'REC' : 'idle', screenRecording);
  } catch (_) {}
  if (!screenPoll) {
    screenPoll = setInterval(async () => {
      if (state.activeTab !== 'camera') return;
      try {
        const r = await ac.screenRec.status();
        const on = !!(r && r.running);
        if (on !== screenRecording) { screenRecording = on; setBadge('screenPill', on ? 'REC' : 'idle', on); }
      } catch (_) {}
    }, 3000);
  }
}

// ================================================================== walkie ===

const walkie = {
  connected: false, audioCtx: null, micStream: null, micSource: null, processor: null,
  ptt: false, nextPlay: 0, rxLevel: 0, txLevel: 0, meterTimer: null, statsTimer: null,
};
let walkieLogLines = [];

function walkieLog(msg) {
  walkieLogLines.unshift(`${nowHMS()}  ${msg}`);
  walkieLogLines = walkieLogLines.slice(0, 80);
  const box = el('walkieLog');
  if (box) box.innerHTML = walkieLogLines.map((l) => `<div class="log-line mono small">${esc(l)}</div>`).join('');
}

function walkiePcm16Base64(f32) {
  const buf = new ArrayBuffer(f32.length * 2);
  const view = new Int16Array(buf);
  for (let i = 0; i < f32.length; i++) {
    const v = Math.max(-1, Math.min(1, f32[i]));
    view[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}

function walkieDownsample(f32, inRate) {
  if (inRate === 16000) return f32;
  const ratio = inRate / 16000;
  const outLen = Math.max(1, Math.floor(f32.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = i * ratio;
    const i0 = Math.floor(idx);
    const i1 = Math.min(i0 + 1, f32.length - 1);
    out[i] = f32[i0] + (f32[i1] - f32[i0]) * (idx - i0);
  }
  return out;
}

function walkieDecode(b64) {
  const bin = atob(b64);
  const len = bin.length >> 1;
  const f = new Float32Array(len);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    let v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    const s = v / 32768;
    f[i] = s;
    sum += s * s;
  }
  return { f, rms: Math.sqrt(sum / Math.max(1, len)) };
}

function walkiePlay(f32) {
  if (!walkie.audioCtx || !el('walkieSpeaker') || !el('walkieSpeaker').checked) return;
  const ctx = walkie.audioCtx;
  const buf = ctx.createBuffer(1, f32.length, 16000);
  buf.copyToChannel(f32, 0);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  const nowT = ctx.currentTime;
  if (walkie.nextPlay < nowT) walkie.nextPlay = nowT + 0.04;
  src.start(walkie.nextPlay);
  walkie.nextPlay += f32.length / 16000;
}

function walkieMeterTick() {
  const bar = el('walkieLevel');
  if (!bar) return;
  walkie.rxLevel = Math.max(0, walkie.rxLevel - 0.06);
  walkie.txLevel = Math.max(0, walkie.txLevel - 0.06);
  const level = Math.max(walkie.rxLevel, walkie.txLevel);
  const pct = Math.min(100, Math.round(level * 320));
  bar.style.width = `${pct}%`;
  bar.classList.toggle('tx', walkie.ptt && walkie.txLevel >= walkie.rxLevel);
  bar.classList.toggle('rx', !(walkie.ptt && walkie.txLevel >= walkie.rxLevel));
}

function dargoWalkieStatus() {
  let stats = { connected: false, txBytes: 0, rxBytes: 0 };
  try { stats = ac.walkie.stats(); } catch (_) {}
  if (stats && typeof stats.then === 'function') {
    stats.then((s) => { if (s) setText('walkieStats', `tx ${fmtBytes(s.txBytes || 0)} · rx ${fmtBytes(s.rxBytes || 0)}`); }).catch(() => {});
  }
}

async function dargoWalkieConnect() {
  if (!needDevice()) return;
  const btn = el('btnWalkieStart');
  const busy = dgBusy(btn, 'Connecting…');
  try {
    walkieLog('requesting microphone access…');
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
    } catch (e) {
      throw new Error(`Microphone unavailable: ${e.message || e}. Check Windows microphone privacy settings.`);
    }
    const r = await ac.walkie.start(state.current);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not connect to the walkie bridge');
    walkie.micStream = stream;
    walkie.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (walkie.audioCtx.state === 'suspended') { try { await walkie.audioCtx.resume(); } catch (_) {} }
    walkie.nextPlay = 0;
    walkie.micSource = walkie.audioCtx.createMediaStreamSource(stream);
    walkie.processor = walkie.audioCtx.createScriptProcessor(2048, 1, 1);
    const inRate = walkie.audioCtx.sampleRate;
    walkie.processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < input.length; i += 4) sum += input[i] * input[i];
      const rms = Math.sqrt(sum / (input.length / 4));
      if (walkie.ptt && !(el('walkieMicMute') && el('walkieMicMute').checked)) {
        walkie.txLevel = Math.max(walkie.txLevel, rms);
        const pcm = walkieDownsample(input, inRate);
        const b64 = walkiePcm16Base64(pcm);
        ac.walkie.send(b64).catch(() => {});
      }
    };
    walkie.micSource.connect(walkie.processor);
    walkie.processor.connect(walkie.audioCtx.destination);
    walkie.connected = true;
    const ptt = el('btnPTT');
    if (ptt) ptt.disabled = false;
    setBadge('walkiePill', 'CONNECTED', true);
    setText('walkieHint', 'Hold PUSH TO TALK (or hold Space) to transmit. Phone audio plays automatically.');
    walkieLog(`bridge connected · mic ${inRate} Hz → 16 kHz PCM`);
    if (walkie.meterTimer) clearInterval(walkie.meterTimer);
    walkie.meterTimer = setInterval(walkieMeterTick, 90);
    if (walkie.statsTimer) clearInterval(walkie.statsTimer);
    walkie.statsTimer = setInterval(dargoWalkieStatus, 1500);
    toast('Walkie-Talkie connected', 'ok');
  } catch (e) {
    walkieLog('connect failed: ' + errMsg(e));
    toast(errMsg(e), 'error');
    dargoWalkieTeardown();
    await ac.walkie.stop().catch(() => {});
  } finally { busy.done(); }
}

function dargoWalkieTeardown() {
  walkie.connected = false;
  walkie.ptt = false;
  if (walkie.meterTimer) { clearInterval(walkie.meterTimer); walkie.meterTimer = null; }
  if (walkie.statsTimer) { clearInterval(walkie.statsTimer); walkie.statsTimer = null; }
  try { if (walkie.processor) walkie.processor.disconnect(); } catch (_) {}
  try { if (walkie.micSource) walkie.micSource.disconnect(); } catch (_) {}
  try { if (walkie.micStream) walkie.micStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
  try { if (walkie.audioCtx) walkie.audioCtx.close(); } catch (_) {}
  walkie.processor = null; walkie.micSource = null; walkie.micStream = null; walkie.audioCtx = null;
  const ptt = el('btnPTT');
  if (ptt) { ptt.disabled = true; ptt.classList.remove('talking'); }
  const level = el('walkieLevel');
  if (level) level.style.width = '0%';
}

function dargoWalkieDisconnect() {
  const was = walkie.connected;
  dargoWalkieTeardown();
  ac.walkie.stop().catch(() => {});
  setBadge('walkiePill', 'disconnected', false);
  if (was) { walkieLog('bridge disconnected'); toast('Walkie-Talkie disconnected'); }
}

function bindWalkie() {
  const start = el('btnWalkieStart'); if (start) start.addEventListener('click', dargoWalkieConnect);
  const stopW = el('btnWalkieStop'); if (stopW) stopW.addEventListener('click', dargoWalkieDisconnect);
  const ptt = el('btnPTT');
  if (ptt) {
    const down = (e) => {
      if (!walkie.connected) return;
      e.preventDefault();
      walkie.ptt = true;
      ptt.classList.add('talking');
      dgSwapText(ptt, '🎙 TRANSMITTING…');
    };
    const up = () => {
      if (!walkie.ptt) return;
      walkie.ptt = false;
      ptt.classList.remove('talking');
      dgSwapText(ptt, '🎙 HOLD TO TALK');
    };
    ptt.addEventListener('pointerdown', down);
    ptt.addEventListener('pointerup', up);
    ptt.addEventListener('pointercancel', up);
    ptt.addEventListener('pointerleave', up);
    window.addEventListener('blur', up);
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || state.activeTab !== 'walkie') return;
      const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button') return;
      if (!walkie.connected || walkie.ptt) return;
      e.preventDefault();
      down(e);
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space' && state.activeTab === 'walkie') up();
    });
  }
  ac.walkie.onStatus((s) => {
    if (!s) return;
    if (s.type === 'connected') walkieLog('socket open on 127.0.0.1:18766');
    else if (s.type === 'closed') { if (walkie.connected) { walkieLog('socket closed by phone'); dargoWalkieDisconnect(); } }
    else if (s.type === 'error') walkieLog('socket error: ' + (s.message || 'unknown'));
  });
  ac.walkie.onAudio((b64) => {
    try {
      const { f, rms } = walkieDecode(b64);
      walkie.rxLevel = Math.max(walkie.rxLevel, rms);
      walkiePlay(f);
    } catch (_) {}
  });
}

// =================================================================== comms ===

let commsPane = 'sms';
let smsItems = [], contactItems = [], callItems = [];

function showCommsPane(pane) {
  commsPane = pane;
  ['sms', 'contacts', 'calls', 'dialer'].forEach((p) => {
    const sec = el(`comms-${p}`);
    if (sec) sec.classList.toggle('hidden', p !== pane);
  });
  document.querySelectorAll('#commsSeg button').forEach((b) => b.classList.toggle('on', b.dataset.comms === pane));
  if (pane === 'sms') loadSms().catch((e) => toast(errMsg(e), 'error'));
  else if (pane === 'contacts') loadContacts().catch((e) => toast(errMsg(e), 'error'));
  else if (pane === 'calls') loadCallLog().catch((e) => toast(errMsg(e), 'error'));
}

async function dargoCommsRefresh() {
  showCommsPane(commsPane);
}

const SMS_TYPES = { 1: ['inbox', 'green'], 2: ['sent', 'blue'], 3: ['draft', 'gray'], 4: ['outbox', 'amber'], 5: ['failed', 'red'], 6: ['queued', 'amber'] };

function renderSms() {
  const box = el('smsList');
  if (!box) return;
  dgWithScroll(box, () => {
    const q = (el('smsSearch') && el('smsSearch').value || '').trim().toLowerCase();
    const unreadOnly = el('smsUnreadOnly') && el('smsUnreadOnly').checked;
    let items = sortByDateDesc(smsItems);
    if (unreadOnly) items = items.filter((m) => !m.read);
    if (q) items = items.filter((m) => `${m.address || ''} ${m.body || ''}`.toLowerCase().includes(q));
    setText('smsCount', `${items.length}/${smsItems.length}`);
    if (!items.length) {
      box.innerHTML = smsItems.length
        ? dgEmptyHtml({ icon: '⌕', title: 'No messages match', body: 'Clear the search or turn off “unread only” to see the rest of the inbox.', act: 'clear-filter', actLabel: 'Clear filter' })
        : dgEmptyHtml({ icon: '✉', title: 'No SMS found on the phone', body: 'The inbox is empty, or the companion agent is missing SMS permission.', act: 'load-sms', actLabel: 'Load SMS' });
      return;
    }
    box.innerHTML = items.slice(0, 250).map((m) => {
      const t = SMS_TYPES[m.type] || ['sms', 'gray'];
      const otp = extractOtp({ title: '', text: m.body });
      return `<div class="sms-item ${m.read ? '' : 'unread'}" data-sms-id="${esc(String(m.id))}">
        <div class="sms-head">
          <span class="pill ${t[1]}">${t[0]}</span>
          <b class="mono">${esc(m.address || 'unknown')}</b>
          ${m.read ? '' : '<span class="pill amber">unread</span>'}
          ${otp ? `<button class="otp-chip" data-otp="${esc(otp)}">OTP ${esc(otp)} ⧉</button>` : ''}
          <span class="spacer" style="flex:1;"></span>
          <span class="muted small mono">${fmtDateTime(m.date)}</span>
        </div>
        <div class="sms-body" data-sms-expand title="Click to expand">${esc(m.body || '')}</div>
        <div class="sms-actions row-actions">
          <button class="small-btn" data-sms-act="reply" data-addr="${esc(m.address || '')}">Reply</button>
          <button class="dg-kebab" data-kebab aria-label="More actions" title="More actions">⋯</button>
          <div class="dg-row-menu hidden">
            <button data-sms-act="toggle" data-read="${m.read ? '0' : '1'}">Mark ${m.read ? 'unread' : 'read'}</button>
            <div class="dg-menu-sep"></div>
            <button class="danger" data-sms-act="del">Delete message</button>
          </div>
        </div>
      </div>`;
    }).join('');
  });
  dgHandoff(box);
}

async function loadSms() {
  if (!state.current) { const b = el('smsList'); if (b) b.innerHTML = dgEmptyHtml({ icon: '✉', title: 'Select a device first', body: 'Connect a phone to read its SMS inbox.' }); return; }
  const box = el('smsList');
  dgSkeleton(box, 4, 'list');
  try {
    smsItems = await ac.sms.list(300);
    renderSms();
  } catch (e) {
    if (box) box.innerHTML = dgEmptyHtml({ icon: '⚠', title: 'Could not read SMS', body: errMsg(e), act: 'load-sms', actLabel: 'Retry' });
    toast(errMsg(e), 'error');
  }
}

function renderContacts() {
  const box = el('contactsList');
  if (!box) return;
  dgWithScroll(box, () => {
    const q = (el('contactsSearch') && el('contactsSearch').value || '').trim().toLowerCase();
    let items = contactItems;
    if (q) items = items.filter((c) => `${c.name || ''} ${c.number || ''}`.toLowerCase().includes(q));
    setText('contactsCount', `${items.length}/${contactItems.length}`);
    if (!items.length) {
      box.innerHTML = contactItems.length
        ? dgEmptyHtml({ icon: '⌕', title: 'No contacts match', body: 'Try a shorter search - names and numbers are both searched.' })
        : dgEmptyHtml({ icon: '▤', title: 'No contacts on the phone', body: 'The contacts list is empty, or the agent is missing the Contacts permission.', act: 'load-contacts', actLabel: 'Load contacts' });
      return;
    }
    box.innerHTML = items.slice(0, 400).map((c) => {
      const initial = (c.name || c.number || '?').trim().charAt(0).toUpperCase();
      return `<div class="contact-item">
        <span class="avatar">${esc(initial)}</span>
        <div class="contact-main"><b>${esc(c.name || '(no name)')}</b><span class="mono muted small">${esc(c.number || '')}</span></div>
        <button class="small-btn" data-contact-act="sms" data-number="${esc(c.number || '')}">✉ SMS</button>
        <button class="small-btn primary" data-contact-act="call" data-number="${esc(c.number || '')}">📞 Call</button>
      </div>`;
    }).join('');
  });
  dgHandoff(box);
}

async function loadContacts() {
  if (!state.current) { const b = el('contactsList'); if (b) b.innerHTML = dgEmptyHtml({ icon: '▤', title: 'Select a device first', body: 'Connect a phone to read its contacts.' }); return; }
  const box = el('contactsList');
  dgSkeleton(box, 4, 'list');
  try { contactItems = await ac.comms.contacts(); renderContacts(); }
  catch (e) {
    if (box) box.innerHTML = dgEmptyHtml({ icon: '⚠', title: 'Could not read contacts', body: errMsg(e), act: 'load-contacts', actLabel: 'Retry' });
    toast(errMsg(e), 'error');
  }
}

const CALL_TYPES = { 1: ['incoming', 'green', '↙'], 2: ['outgoing', 'blue', '↗'], 3: ['missed', 'red', '✕'], 4: ['voicemail', 'amber', '✉'], 5: ['rejected', 'red', '⊘'], 6: ['blocked', 'red', '⛔'] };

function renderCallLog() {
  const box = el('callsList');
  if (!box) return;
  dgWithScroll(box, () => {
    const items = sortByDateDesc(callItems);
    setText('callsCount', String(items.length));
    if (!items.length) {
      box.innerHTML = dgEmptyHtml({ icon: '☎', title: 'No calls in the log', body: 'Make or receive a call on the phone, then refresh. The agent needs the Call Log permission.', act: 'load-calls', actLabel: 'Refresh call log' });
      return;
    }
    box.innerHTML = items.slice(0, 250).map((c) => {
      const t = CALL_TYPES[c.type] || ['call', 'gray', '•'];
      const dur = Number(c.duration) || 0;
      return `<div class="call-item">
        <span class="call-ic ${t[1]}">${t[2]}</span>
        <div class="contact-main"><b>${esc(c.name || c.number || 'unknown')}</b><span class="mono muted small">${esc(c.name ? c.number || '' : '')} · ${t[0]} · ${dur ? `${Math.floor(dur / 60)}m ${dur % 60}s` : '0s'}</span></div>
        <span class="muted small mono">${fmtDateTime(c.date)}</span>
        <button class="small-btn" data-call-back="${esc(c.number || '')}">Call back</button>
      </div>`;
    }).join('');
  });
  dgHandoff(box);
}

async function loadCallLog() {
  if (!state.current) { const b = el('callsList'); if (b) b.innerHTML = dgEmptyHtml({ icon: '☎', title: 'Select a device first', body: 'Connect a phone to read its call log.' }); return; }
  const box = el('callsList');
  dgSkeleton(box, 4, 'list');
  try { callItems = await ac.comms.calls(); renderCallLog(); }
  catch (e) {
    if (box) box.innerHTML = dgEmptyHtml({ icon: '⚠', title: 'Could not read the call log', body: errMsg(e), act: 'load-calls', actLabel: 'Retry' });
    toast(errMsg(e), 'error');
  }
}

function bindComms() {
  document.querySelectorAll('#commsSeg button').forEach((b) => b.addEventListener('click', () => showCommsPane(b.dataset.comms || 'sms')));

  const smsSend = el('btnSmsSend');
  if (smsSend) smsSend.addEventListener('click', async () => {
    if (!needDevice()) return;
    const to = (el('smsTo').value || '').trim();
    const text = (el('smsText').value || '').trim();
    if (!to) { toast('Enter a recipient number', 'error'); return; }
    if (!text) { toast('Type a message first', 'error'); return; }
    const busy = dgBusy(smsSend, 'Sending…');
    try {
      await ac.sms.send(to, text);
      el('smsText').value = '';
      toast(`SMS sent to ${to}`, 'ok');
      setTimeout(() => loadSms().catch(() => {}), 900);
    } catch (e) { toast(errMsg(e), 'error'); }
    finally { busy.done(); }
  });
  const smsText = el('smsText');
  if (smsText) smsText.addEventListener('keydown', (e) => { if (e.key === 'Enter') el('btnSmsSend').click(); });
  const smsRefresh = el('btnSmsRefresh'); if (smsRefresh) smsRefresh.addEventListener('click', () => loadSms().catch((e) => toast(errMsg(e), 'error')));
  const smsSearch = el('smsSearch'); if (smsSearch) smsSearch.addEventListener('input', renderSms);
  const smsUnread = el('smsUnreadOnly'); if (smsUnread) smsUnread.addEventListener('change', renderSms);
  const smsExport = el('btnSmsExport');
  if (smsExport) smsExport.addEventListener('click', async () => {
    if (!needDevice()) return;
    try {
      const r = await ac.sms.exportBackup();
      if (!r.canceled) toast(`Exported ${r.count} messages → ${r.savedTo}`, 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  const smsList = el('smsList');
  if (smsList) smsList.addEventListener('click', async (e) => {
    const chip = e.target.closest('.otp-chip');
    if (chip) {
      const ok = await copyText(chip.dataset.otp);
      toast(ok ? `Copied code ${chip.dataset.otp}` : `Code is ${chip.dataset.otp}`, ok ? 'ok' : '');
      return;
    }
    const btn = e.target.closest('button[data-sms-act]');
    if (!btn) return;
    const row = btn.closest('[data-sms-id]');
    const id = row && row.dataset.smsId;
    const act = btn.dataset.smsAct;
    try {
      if (act === 'reply') {
        el('smsTo').value = btn.dataset.addr || '';
        el('smsText').focus();
      } else if (act === 'toggle') {
        await ac.sms.markRead([id], btn.dataset.read === '1');
        const item = smsItems.find((m) => String(m.id) === String(id));
        if (item) item.read = btn.dataset.read === '1' ? 1 : 0;
        renderSms();
      } else if (act === 'del') {
        await ac.sms.remove([id]);
        smsItems = smsItems.filter((m) => String(m.id) !== String(id));
        renderSms();
        toast('Message deleted', 'ok');
      }
    } catch (err) { toast(errMsg(err), 'error'); }
  });

  const cRefresh = el('btnContactsRefresh'); if (cRefresh) cRefresh.addEventListener('click', () => loadContacts().catch((e) => toast(errMsg(e), 'error')));
  const cSearch = el('contactsSearch'); if (cSearch) cSearch.addEventListener('input', renderContacts);
  const cExport = el('btnContactsExport');
  if (cExport) cExport.addEventListener('click', async () => {
    if (!needDevice()) return;
    try { const r = await ac.comms.exportContacts(); if (!r.canceled) toast(`Exported ${r.count} contacts → ${r.savedTo}`, 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  const contactsList = el('contactsList');
  if (contactsList) contactsList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-contact-act]');
    if (!btn) return;
    const num = btn.dataset.number || '';
    if (btn.dataset.contactAct === 'sms') {
      showCommsPane('sms');
      el('smsTo').value = num;
      el('smsText').focus();
    } else {
      showCommsPane('dialer');
      el('dialNumber').value = num;
      el('dialNumber').focus();
    }
  });

  const callsRefresh = el('btnCallsRefresh'); if (callsRefresh) callsRefresh.addEventListener('click', () => loadCallLog().catch((e) => toast(errMsg(e), 'error')));
  const callsList = el('callsList');
  if (callsList) callsList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-call-back]');
    if (!btn) return;
    showCommsPane('dialer');
    el('dialNumber').value = btn.dataset.callBack || '';
    el('dialNumber').focus();
  });

  // dialer
  const dial = el('btnDial');
  if (dial) dial.addEventListener('click', async () => {
    if (!needDevice()) return;
    const number = (el('dialNumber').value || '').trim();
    if (!number) { toast('Enter a number to dial', 'error'); return; }
    try { await ac.comms.dial(number); setBadge('callPill', 'dialing', true); toast(`Dialing ${number} on phone`, 'ok'); }
    catch (e) { setBadge('callPill', 'idle', false); toast(errMsg(e), 'error'); }
  });
  const ans = el('btnCallAnswer');
  if (ans) ans.addEventListener('click', async () => {
    if (!needDevice()) return;
    try { await ac.comms.answer(); setBadge('callPill', 'answered', true); toast('Call answered', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  const end = el('btnCallEnd');
  if (end) end.addEventListener('click', async () => {
    if (!needDevice()) return;
    try { await ac.comms.end(); setBadge('callPill', 'idle', false); toast('Call ended', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  const spk = el('callSpeaker');
  if (spk) spk.addEventListener('change', async () => {
    if (!needDevice()) return;
    try { await ac.comms.speaker(spk.checked); toast(`Speaker ${spk.checked ? 'ON' : 'OFF'}`, 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  const mute = el('callMute');
  if (mute) mute.addEventListener('change', async () => {
    if (!needDevice()) return;
    try { await ac.comms.mute(mute.checked); toast(`Microphone ${mute.checked ? 'muted' : 'unmuted'}`, 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
}

// ================================================================= gallery ===

let galleryKind = 'images';
let galleryItems = [];
let galleryMeta = {};
let galleryLoadSeq = 0;

async function loadGallery() {
  if (!state.current) { const g = el('galleryGrid'); if (g) g.innerHTML = dgEmptyHtml({ icon: '▣', title: 'Select a device first', body: 'Connect a phone to browse its photos, videos and audio.' }); return; }
  const grid = el('galleryGrid');
  const seq = ++galleryLoadSeq;
  dgSkeleton(grid, 4, 'thumb');
  setText('galleryMeta', 'loading…');
  try {
    const items = await ac.media.list(galleryKind, 80);
    if (seq !== galleryLoadSeq) return;
    galleryItems = items;
    galleryMeta = {};
    if (!items.length) {
      grid.innerHTML = dgEmptyHtml({ icon: '▣', title: `No ${galleryKind} found on the phone`, body: 'Switch the media kind above, or check the agent has the Media permission.', act: 'load-gallery', actLabel: 'Reload' });
      setText('galleryMeta', '0 items');
      return;
    }
    const gIcon = galleryKind === 'audio' ? '♪' : galleryKind === 'videos' ? '▶' : '▣';
    grid.innerHTML = items.map((it) => `
      <div class="gal-item" data-gal-id="${esc(String(it.id))}">
        <div class="gal-thumb" data-thumb-for="${esc(String(it.id))}"><span class="gal-ic">${gIcon}</span></div>
        <div class="gal-meta">
          <b title="${esc(it.name || '')}">${esc(it.name || `#${it.id}`)}</b>
          <span class="muted small">${it.width ? `${it.width}×${it.height} · ` : ''}${it.duration ? `${Math.round(it.duration / 1000)}s · ` : ''}${fmtBytes(it.size || 0)}</span>
          <span class="muted small mono">${fmtDateTime(it.date)}</span>
        </div>
        <div class="gal-actions row-actions">
          <button class="small-btn" data-gal-act="save">⬇ Save</button>
          <button class="dg-kebab" data-kebab aria-label="More actions" title="More actions">⋯</button>
          <div class="dg-row-menu hidden">
            <div class="dg-menu-sep"></div>
            <button class="danger" data-gal-act="del">Delete from phone</button>
          </div>
        </div>
      </div>`).join('');
    setText('galleryMeta', `${items.length} ${galleryKind}`);
    dgHandoff(grid);
    if (galleryKind !== 'audio') loadGalleryThumbs(seq);
  } catch (e) {
    if (seq !== galleryLoadSeq) return;
    grid.innerHTML = dgEmptyHtml({ icon: '⚠', title: 'Could not load media', body: errMsg(e), act: 'load-gallery', actLabel: 'Retry' });
    setText('galleryMeta', 'error');
    toast(errMsg(e), 'error');
  }
}

async function loadGalleryThumbs(seq) {
  const queue = galleryItems.slice(0, 48).map((it) => it.id);
  const total = queue.length;
  let finished = 0;
  const prog = dgProgress(el('galleryGrid'), { value: 0, max: total });
  let active = 0;
  const next = async () => {
    if (active >= 4) return;
    const id = queue.shift();
    if (id == null || seq !== galleryLoadSeq) { if (seq !== galleryLoadSeq) prog.done(); return; }
    active++;
    try {
      const url = await ac.media.thumb(galleryKind, id);
      if (seq !== galleryLoadSeq) return;
      if (url) {
        const node = document.querySelector(`[data-thumb-for="${CSS.escape(String(id))}"]`);
        if (node && !node.dataset.loaded) {
          const img = document.createElement('img');
          img.src = url;
          img.alt = '';
          img.loading = 'lazy';
          node.innerHTML = '';
          node.appendChild(img);
          node.dataset.loaded = '1';
        }
      }
    } catch (_) {}
    finally {
      active--;
      finished++;
      prog.set(finished, total);
      if (finished >= total) prog.done();
      if (queue.length) next();
    }
  };
  for (let i = 0; i < 4; i++) next();
}

function bindGallery() {
  document.querySelectorAll('#gallerySeg button').forEach((b) => b.addEventListener('click', () => {
    galleryKind = b.dataset.kind || 'images';
    document.querySelectorAll('#gallerySeg button').forEach((x) => x.classList.toggle('on', x === b));
    loadGallery().catch(() => {});
  }));
  const refresh = el('btnGalleryRefresh');
  if (refresh) refresh.addEventListener('click', () => loadGallery().catch((e) => toast(errMsg(e), 'error')));
  const grid = el('galleryGrid');
  if (grid) grid.addEventListener('click', async (e) => {
    const row = e.target.closest('[data-gal-id]');
    if (row) grid.querySelectorAll('[data-gal-id]').forEach((x) => x.classList.toggle('dg-selected', x === row));
    const btn = e.target.closest('button[data-gal-act]');
    if (!btn) return;
    if (!needDevice()) return;
    const id = row && row.dataset.galId;
    const item = galleryItems.find((x) => String(x.id) === String(id));
    if (!item) return;
    const act = btn.dataset.galAct;
    try {
      if (act === 'save') {
        btn.disabled = true;
        const r = await ac.media.pull(item);
        if (!r.canceled) toast(r.code === 0 ? `Saved → ${r.savedTo}` : (r.output || 'Pull failed').trim(), r.code === 0 ? 'ok' : 'error');
        btn.disabled = false;
      } else if (act === 'del') {
        await ac.media.remove(galleryKind, item.id, item.path);
        galleryItems = galleryItems.filter((x) => String(x.id) !== String(id));
        row.remove();
        toast('Media deleted', 'ok');
      }
    } catch (err) { toast(errMsg(err), 'error'); if (btn) btn.disabled = false; }
  });
}

// =============================================================== broadcast ===

let broadcastDevices = [];

async function dargoBroadcastTargets() {
  const wrap = el('broadcastTargets');
  if (!wrap) return;
  try {
    const r = await ac.devices.list();
    broadcastDevices = r.devices || [];
  } catch (_) { broadcastDevices = state.devices || []; }
  if (!broadcastDevices.length) {
    wrap.innerHTML = dgEmptyHtml({ icon: '⇶', title: 'No ADB devices', body: 'Plug a phone in over USB or connect one over Wi-Fi, then rescan.', act: 'refresh-targets', actLabel: 'Rescan devices' });
    setText('broadcastTargetMeta', '0 devices');
    return;
  }
  const usable = broadcastDevices.filter((d) => d.state === 'device');
  setText('broadcastTargetMeta', `${usable.length} of ${broadcastDevices.length} device(s) online`);
  wrap.innerHTML = broadcastDevices.map((d) => {
    const ok = d.state === 'device';
    return `<label class="target-chip ${ok ? '' : 'off'}">
      <input type="checkbox" data-btarget="${esc(d.serial)}" ${ok ? 'checked' : 'disabled'} />
      <b>${esc(d.model || d.device || d.serial)}</b>
      <span class="mono small muted">${esc(d.serial)}</span>
      <span class="pill ${ok ? 'green' : 'gray'}">${esc(d.state)}</span>
    </label>`;
  }).join('');
}

function bindBroadcast() {
  const refresh = el('btnBroadcastRefresh');
  if (refresh) refresh.addEventListener('click', () => dargoBroadcastTargets().catch((e) => toast(errMsg(e), 'error')));
  const typeSel = el('broadcastType');
  if (typeSel) typeSel.addEventListener('change', () => {
    const t = typeSel.value;
    const inp = el('broadcastValue');
    if (!inp) return;
    inp.classList.toggle('hidden', t === 'screenshot');
    if (t === 'shell') inp.placeholder = 'e.g. pm list packages | wc -l';
    if (t === 'key') inp.placeholder = 'wakeup / home / back / sleep / screenshot / volumeup…';
    if (t === 'url') inp.placeholder = 'https://example.com';
  });
  const run = el('btnBroadcastRun');
  if (run) run.addEventListener('click', async () => {
    const type = el('broadcastType').value;
    const value = el('broadcastValue').value || '';
    const serials = Array.from(document.querySelectorAll('input[data-btarget]:checked')).map((c) => c.dataset.btarget);
    if (!serials.length) { toast('No target devices checked', 'error'); return; }
    if (type !== 'screenshot' && !value.trim()) { toast('Enter a command / key / URL first', 'error'); return; }
    const box = el('broadcastResults');
    const busy = dgBusy(run, `Broadcasting to ${serials.length}…`);
    setBadge('broadcastPill', 'running…', false);
    dgProgress(box, { indeterminate: true });
    try {
      const r = await ac.broadcast.run(type, value.trim(), serials);
      setBadge('broadcastPill', `${r.ok}/${r.total} ok`, r.ok === r.total && r.ok > 0);
      if (box) box.innerHTML = (r.results || []).map((x) => `
        <div class="log-line mono small">
          <span class="pill ${x.ok ? 'green' : 'red'}">${x.ok ? 'OK' : 'FAIL'}</span>
          <b>${esc(x.serial)}</b> — ${esc(String(x.detail || '').slice(0, 300))}
        </div>`).join('');
      toast(`Broadcast complete — ${r.ok}/${r.total} succeeded`, r.ok === r.total ? 'ok' : 'error');
    } catch (e) {
      setBadge('broadcastPill', 'failed', false);
      if (box) box.innerHTML = dgEmptyHtml({ icon: '⚠', title: 'Broadcast failed', body: errMsg(e), act: 'refresh-targets', actLabel: 'Rescan devices' });
      toast(errMsg(e), 'error');
    } finally { busy.done(); }
  });
}

// ================================================================ notif UI ===

function bindNotifExtras() {
  const search = el('notifSearch'); if (search) search.addEventListener('input', renderNotifs);
  const filter = el('notifFilter'); if (filter) filter.addEventListener('change', renderNotifs);
  const clear = el('btnOtpClear');
  if (clear) clear.addEventListener('click', () => { state.otpHistory = []; saveOtpHistory(); renderOtpVault(); toast('OTP vault cleared'); });
  const vault = el('otpHistory');
  if (vault) vault.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-otp]');
    if (!chip) return;
    const ok = await copyText(chip.dataset.otp);
    toast(ok ? `Copied code ${chip.dataset.otp}` : `Code is ${chip.dataset.otp}`, ok ? 'ok' : '');
  });
  const list = el('notifList');
  if (list) {
    list.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-notif-reply]');
      if (!btn) return;
      const row = btn.closest('.notif');
      const inp = row && row.querySelector('.notif-reply input');
      const text = inp ? inp.value.trim() : '';
      if (!text) { toast('Type a reply first', 'error'); return; }
      btn.disabled = true;
      try {
        await ac.replyNotification(row.dataset.key, text);
        inp.value = '';
        toast('Reply sent from PC', 'ok');
      } catch (err) { toast(errMsg(err), 'error'); }
      finally { btn.disabled = false; }
    });
    list.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.matches('.notif-reply input')) {
        const btn = e.target.parentElement.querySelector('button[data-notif-reply]');
        if (btn) btn.click();
      }
    });
  }
  renderOtpVault();
}

// ================================================================ UI polish ===
// Interaction layer for the 27 polish items: squash toggles, pill glide,
// hold/pause to confirm, skeleton handoff, button-to-progress, origin-aware
// menus, search expand, velocity tilt, rubber banding, mask reveals, staged
// focus, Fitts/Hicks/Doherty heuristics, stable primary actions, labels above
// inputs, error fixes, scroll memory, progress, selected states, separated
// destructive actions, teaching empty states, disabled reasons and line length.

const dgReduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

function dgQA(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

// ---- errors explain the fix (20) ----
const DG_FIXES = [
  [/no device selected|connect a device first/i, 'Connect a phone over ADB, then pick it in the device selector at the top.'],
  [/offline|unauthorized|no permissions/i, 'Replug the USB cable (or run adb reconnect), then accept the debugging prompt on the phone.'],
  [/agent/i, 'Open Tools & Agent, install the companion agent on the phone, then retry.'],
  [/microphone|getusermedia|notallowed/i, 'Allow microphone access in Windows Settings › Privacy › Microphone, then reconnect.'],
  [/econnrefused|socket|bridge|18766/i, 'The walkie bridge is unreachable. Reconnect the phone, then press Connect again.'],
  [/enoent|no such file|not found/i, 'Check the path still exists on the phone - the Files tab can browse it.'],
  [/timeout|timed out/i, 'The phone may be asleep or busy. Wake it, then retry.'],
  [/permission denied/i, 'Grant the permission on the phone, or enable the developer setting it needs.'],
  [/needs adb/i, 'Reconnect the phone over USB or Wi-Fi debugging for ADB features - agent-only mode covers tracking, notifications, camera, walkie, SMS, calls and gallery.'],
  [/no active window|accessibility/i, 'Enable D-Argo Accessibility for the companion agent in Android Settings › Accessibility.'],
];
function dgExplain(msg) {
  const s = String(msg || '');
  for (const [re, fix] of DG_FIXES) if (re.test(s)) return fix;
  return '';
}

// ---- skeleton handoff (4) ----
function dgSkeleton(box, rows, variant) {
  if (!box) return;
  const n = rows || 3;
  const row = variant === 'thumb'
    ? '<div class="dg-sk-row"><span class="dg-sk thumb"></span><div style="flex:1;display:flex;flex-direction:column;gap:6px"><span class="dg-sk w-50"></span><span class="dg-sk w-90"></span></div></div>'
    : variant === 'list'
      ? '<div class="dg-sk-row"><span class="dg-sk avatar"></span><div style="flex:1;display:flex;flex-direction:column;gap:6px"><span class="dg-sk w-35"></span><span class="dg-sk w-90"></span></div></div>'
      : '<div class="dg-sk-row"><span class="dg-sk w-35"></span><span class="dg-sk grow"></span><span class="dg-sk w-20"></span></div>';
  box.innerHTML = `<div class="dg-skeleton">${row.repeat(n)}</div>`;
}
function dgHandoff(box) {
  if (!box) return;
  box.classList.remove('dg-handoff');
  void box.offsetWidth;
  box.classList.add('dg-handoff');
  setTimeout(() => box.classList.remove('dg-handoff'), 320);
}

// ---- teaching empty states (25) ----
function dgEmptyHtml(o) {
  const opts = o || {};
  return `<div class="dg-empty">
    <span class="dg-empty-ic">${opts.icon || '◇'}</span>
    <b>${esc(opts.title || 'Nothing here yet')}</b>
    ${opts.body ? `<p>${esc(opts.body)}</p>` : ''}
    ${opts.act ? `<button class="small-btn" data-dg-act="${esc(opts.act)}">${esc(opts.actLabel || opts.act)}</button>` : ''}
    ${opts.hint ? `<span class="dg-empty-hint">${esc(opts.hint)}</span>` : ''}
  </div>`;
}

// ---- progress (22) ----
function dgProgress(box, opts) {
  const o = opts || {};
  if (!box) return { set() {}, done() {} };
  let bar = box.querySelector(':scope > .dg-progress');
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'dg-progress';
    bar.innerHTML = '<i></i>';
    box.prepend(bar);
  }
  const fill = bar.firstElementChild;
  const max = Math.max(1, o.max || 100);
  if (o.indeterminate) bar.classList.add('indeterminate');
  else fill.style.width = `${Math.min(100, Math.round(((o.value || 0) / max) * 100))}%`;
  return {
    set(v, m) {
      bar.classList.remove('indeterminate');
      fill.style.width = `${Math.min(100, Math.round((v / Math.max(1, m || max)) * 100))}%`;
    },
    done() { bar.remove(); },
  };
}

// ---- button to progress (5) ----
function dgBusy(btn, label) {
  if (!btn) return { progress() {}, done() {} };
  const prevHtml = btn.innerHTML;
  const wasDisabled = btn.disabled;
  btn.disabled = true;
  btn.classList.add('dg-busy', 'indeterminate');
  btn.innerHTML = `<span class="dg-busy-label"><span class="dg-spin"></span>${esc(label || 'Working…')}</span><span class="dg-busy-bar"></span>`;
  return {
    progress(p) { btn.classList.remove('indeterminate'); btn.style.setProperty('--dg-progress', String(p)); },
    done() {
      btn.classList.remove('dg-busy', 'indeterminate');
      btn.style.removeProperty('--dg-progress');
      btn.innerHTML = prevHtml;
      btn.disabled = wasDisabled;
    },
  };
}

// ---- crossfade icon/text with blur (11) ----
function dgSwapText(node, next) {
  if (!node || node.dataset.dgSwapping === '1') return;
  const text = String(next);
  if (node.textContent === text) return;
  const oldSpan = document.createElement('span');
  oldSpan.className = 'in';
  oldSpan.textContent = node.textContent;
  const newSpan = document.createElement('span');
  newSpan.className = 'out';
  newSpan.textContent = text;
  node.dataset.dgSwapping = '1';
  node.classList.add('dg-swap');
  node.textContent = '';
  node.append(oldSpan, newSpan);
  requestAnimationFrame(() => {
    oldSpan.className = 'out';
    newSpan.className = 'in';
  });
  setTimeout(() => {
    node.classList.remove('dg-swap');
    node.textContent = text;
    delete node.dataset.dgSwapping;
  }, 220);
}

// ---- tap pill glide (3) ----
function dgGlideSegments() {
  dgQA('.seg').forEach((seg) => {
    if (seg.classList.contains('dg-glide')) return;
    seg.classList.add('dg-glide');
    const glider = document.createElement('span');
    glider.className = 'dg-glider';
    seg.prepend(glider);
    const move = () => {
      const on = seg.querySelector('button.on');
      if (!on) { glider.style.width = '0'; return; }
      glider.style.width = `${on.offsetWidth}px`;
      glider.style.transform = `translateX(${on.offsetLeft}px)`;
    };
    seg.addEventListener('click', () => requestAnimationFrame(move));
    if (window.ResizeObserver) new ResizeObserver(move).observe(seg);
    requestAnimationFrame(move);
  });
}

// ---- velocity tilt (8) ----
function dgTiltInit() {
  if (dgReduced || !window.matchMedia('(hover: hover)').matches) return;
  const sel = '.cap-item, .gal-item';
  let raf = 0;
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const card = e.target.closest && e.target.closest(sel);
      dgQA(`${sel}.dg-tilting`).forEach((c) => { if (c !== card) dgTiltReset(c); });
      if (!card) return;
      const r = card.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      card.classList.add('dg-tilt', 'dg-tilting');
      card.style.setProperty('--dg-ry', `${(px * 6).toFixed(2)}deg`);
      card.style.setProperty('--dg-rx', `${(-py * 6).toFixed(2)}deg`);
    });
  });
  function dgTiltReset(c) {
    c.classList.remove('dg-tilting');
    c.style.setProperty('--dg-ry', '0deg');
    c.style.setProperty('--dg-rx', '0deg');
  }
  document.addEventListener('pointerout', (e) => {
    const card = e.target.closest && e.target.closest(sel);
    if (card && !card.contains(e.relatedTarget)) dgTiltReset(card);
  });
}

// ---- rubber band past the edge (12) ----
function dgRubberBand(box) {
  if (!box || box.dataset.dgRubber) return;
  box.dataset.dgRubber = '1';
  let offset = 0;
  let timer = null;
  const apply = () => { box.style.transform = offset ? `translateY(${offset.toFixed(1)}px)` : ''; };
  const springBack = () => {
    offset *= 0.78;
    if (Math.abs(offset) < 0.5) { offset = 0; apply(); return; }
    apply();
    requestAnimationFrame(springBack);
  };
  box.addEventListener('wheel', (e) => {
    if (dgReduced) return;
    const atTop = box.scrollTop <= 0;
    const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
    if (!((atTop && e.deltaY < 0) || (atBottom && e.deltaY > 0))) return;
    offset = Math.max(-46, Math.min(46, offset + e.deltaY * 0.28));
    apply();
    clearTimeout(timer);
    timer = setTimeout(() => requestAnimationFrame(springBack), 130);
  }, { passive: true });
}

// ---- origin-aware menus + kebab (6, 16, 24) ----
function dgMenuInit() {
  document.addEventListener('click', (e) => {
    const kebab = e.target.closest('[data-kebab]');
    const inside = e.target.closest('.dg-row-menu');
    dgQA('.dg-row-menu:not(.hidden)').forEach((m) => {
      if (inside && m === inside) return;
      if (kebab && m === kebab.parentElement.querySelector('.dg-row-menu')) return;
      m.classList.add('hidden');
    });
    if (!kebab) return;
    const menu = kebab.parentElement.querySelector('.dg-row-menu');
    if (!menu) return;
    menu.classList.toggle('hidden');
    if (!menu.classList.contains('hidden')) {
      const kr = kebab.getBoundingClientRect();
      const mr = menu.getBoundingClientRect();
      let left = Math.min(window.innerWidth - mr.width - 8, kr.right - mr.width);
      left = Math.max(8, left);
      let top = kr.bottom + 6;
      if (top + mr.height > window.innerHeight - 8) top = kr.top - mr.height - 6;
      menu.style.left = `${Math.round(left)}px`;
      menu.style.top = `${Math.round(Math.max(8, top))}px`;
      menu.style.transformOrigin = `${Math.round(kr.left + kr.width / 2 - left)}px ${top < kr.top ? '100%' : '0'}`;
      const first = menu.querySelector('button');
      if (first) first.focus();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') dgQA('.dg-row-menu:not(.hidden)').forEach((m) => m.classList.add('hidden'));
  });
}

// ---- hold to confirm (2) + keyboard double-press (9) ----
function dgHoldInit() {
  const dangerSel = '[data-sms-act="del"], [data-cap-act="del"], [data-gal-act="del"], [data-geo-act="del"], #btnOtpClear, #btnUnlockClear';
  let held = null;
  let raf = 0;
  let start = 0;
  let confirmed = null;
  const armedAt = new WeakMap();
  const HOLD_MS = 850;

  const cancel = () => {
    cancelAnimationFrame(raf);
    if (held) {
      held.classList.remove('holding');
      held.style.setProperty('--dg-hold', '0');
    }
    held = null;
  };
  const begin = (btn) => {
    cancel();
    held = btn;
    btn.classList.add('dg-hold', 'danger', 'holding');
    start = performance.now();
    const tick = (t) => {
      if (!held) return;
      const p = Math.min(1, (t - start) / HOLD_MS);
      held.style.setProperty('--dg-hold', p.toFixed(3));
      if (p >= 1) {
        const done = held;
        confirmed = done;
        cancel();
        done.click();
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  };
  document.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest(dangerSel);
    if (!btn || btn.disabled) return;
    e.preventDefault();
    begin(btn);
  }, true);
  ['pointerup', 'pointercancel'].forEach((ev) => document.addEventListener(ev, cancel, true));
  document.addEventListener('pointermove', (e) => {
    if (!held) return;
    const r = held.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) cancel();
  });
  document.addEventListener('click', (e) => {
    const btn = e.target.closest(dangerSel);
    if (!btn) return;
    if (confirmed === btn) { confirmed = null; return; }
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const btn = e.target.closest(dangerSel);
    if (!btn) return;
    const at = armedAt.get(btn);
    if (at && Date.now() - at < 3000) {
      armedAt.delete(btn);
      btn.classList.remove('holding');
      btn.style.setProperty('--dg-hold', '0');
      confirmed = btn;
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    armedAt.set(btn, Date.now());
    btn.classList.add('dg-hold', 'danger', 'holding');
    btn.style.setProperty('--dg-hold', '1');
    setTimeout(() => {
      if (armedAt.get(btn)) {
        armedAt.delete(btn);
        btn.classList.remove('holding');
        btn.style.setProperty('--dg-hold', '0');
      }
    }, 3000);
  }, true);
}

// ---- labels above inputs (19) ----
function dgLabelsAbove(ids) {
  (ids || []).forEach((id) => {
    const inp = el(id);
    if (!inp || inp.closest('.dg-field')) return;
    const ph = inp.getAttribute('placeholder');
    if (!ph) return;
    const wrap = document.createElement('label');
    wrap.className = 'dg-field';
    inp.parentNode.insertBefore(wrap, inp);
    const lbl = document.createElement('span');
    lbl.className = 'dg-label';
    lbl.textContent = ph;
    wrap.append(lbl, inp);
  });
}

// ---- reveal with masks (13) + staged focus (14) ----
function dgReveal(tab) {
  if (dgReduced) return;
  const sec = document.getElementById(`tab-${tab}`);
  if (!sec) return;
  sec.classList.remove('dg-mask-reveal', 'dg-stagger');
  Array.from(sec.children).slice(0, 14).forEach((kid, i) => kid.style.setProperty('--dg-i', String(i)));
  void sec.offsetWidth;
  sec.classList.add('dg-mask-reveal', 'dg-stagger');
  clearTimeout(dgReveal.timer);
  dgReveal.timer = setTimeout(() => sec.classList.remove('dg-mask-reveal', 'dg-stagger'), 1000);
}

// ---- disabled buttons explain themselves (26) ----
function dgWhyInit() {
  let tip = null;
  let last = 0;
  const reasonFor = (btn) => {
    const id = btn.id;
    if (id === 'btnPTT') return walkie.connected ? '' : 'Connect the walkie bridge first';
    if (id === 'btnSmsSend') {
      if (!state.current) return 'Select a device first';
      const to = el('smsTo');
      return to && to.value.trim() ? '' : 'Enter a recipient number';
    }
    if (id === 'btnBroadcastRun') return dgQA('input[data-btarget]:checked').length ? '' : 'Check at least one target device';
    if (id === 'btnDial') return state.current ? '' : 'Select a device first';
    if (/^btnCam/.test(id) || id === 'btnVoiceStart' || id === 'btnScreenStart') return state.current ? '' : 'Select a device first';
    if (id === 'btnWalkieStop') return walkie.connected ? '' : 'Nothing is connected';
    return '';
  };
  const refresh = () => {
    dgQA('button[id][disabled]').forEach((btn) => {
      const why = reasonFor(btn);
      if (why) {
        btn.dataset.dgWhy = why;
        btn.title = why;
      } else if (btn.dataset.dgWhy) {
        delete btn.dataset.dgWhy;
        btn.removeAttribute('title');
      }
    });
  };
  refresh();
  if (window.MutationObserver) {
    let t = null;
    new MutationObserver(() => { clearTimeout(t); t = setTimeout(refresh, 80); })
      .observe(document.body, { attributes: true, attributeFilter: ['disabled'], subtree: true });
  }
  document.addEventListener('click', () => setTimeout(refresh, 60));
  document.addEventListener('pointermove', (e) => {
    const now = performance.now();
    if (now - last < 120) return;
    last = now;
    const hovered = dgQA('button:disabled').find((b) => b.dataset.dgWhy && b.matches(':hover'));
    if (!hovered) { if (tip) tip.classList.remove('show'); return; }
    if (!tip) { tip = document.createElement('div'); tip.className = 'dg-why-tip'; document.body.appendChild(tip); }
    tip.textContent = hovered.dataset.dgWhy;
    const r = hovered.getBoundingClientRect();
    tip.style.left = `${Math.round(r.left + r.width / 2)}px`;
    tip.style.top = `${Math.round(r.top - 8)}px`;
    tip.classList.add('show');
  });
}

// ---- preserve scroll position (21) ----
function dgWithScroll(box, fn) {
  if (!box) return fn();
  const top = box.scrollTop;
  const left = box.scrollLeft;
  const r = fn();
  box.scrollTop = top;
  box.scrollLeft = left;
  return r;
}
const dgScrollPos = {};

// ---- empty-state actions + misc wiring ----
function dgActInit() {
  document.addEventListener('click', (e) => {
    const expand = e.target.closest('[data-sms-expand]');
    if (expand) {
      const item = expand.closest('.sms-item');
      if (item) item.classList.toggle('open');
      return;
    }
    const btn = e.target.closest('[data-dg-act]');
    if (!btn) return;
    const act = btn.dataset.dgAct;
    if (act === 'clear-filter') {
      if (el('smsSearch')) el('smsSearch').value = '';
      if (el('smsUnreadOnly')) el('smsUnreadOnly').checked = false;
      renderSms();
    } else if (act === 'load-sms') loadSms().catch((err) => toast(errMsg(err), 'error'));
    else if (act === 'load-contacts') loadContacts().catch((err) => toast(errMsg(err), 'error'));
    else if (act === 'load-calls') loadCallLog().catch((err) => toast(errMsg(err), 'error'));
    else if (act === 'load-gallery') loadGallery().catch((err) => toast(errMsg(err), 'error'));
    else if (act === 'load-captures') dargoRefreshCaptures().catch((err) => toast(errMsg(err), 'error'));
    else if (act === 'refresh-tree') refreshUiTree();
    else if (act === 'refresh-targets') dargoBroadcastTargets().catch((err) => toast(errMsg(err), 'error'));
    else if (act === 'open-camera') switchTab('camera');
  });
}

// ---- agent-only transport (no ADB): Wi-Fi, hotspot, mobile data via VPN ----
function bindDirectConnect() {
  const input = el('agentAddr');
  if (!input) return;
  try { input.value = localStorage.getItem('dargo.lastAgentAddr') || ''; } catch (_) {}
  const connect = el('btnAgentConnect');
  if (connect) connect.addEventListener('click', async () => {
    const address = (el('agentAddr').value || '').trim();
    if (!address) { toast('Enter the agent address first, e.g. 192.168.1.42:8765', 'error'); return; }
    const busy = dgBusy(connect, 'Connecting…');
    setText('agentConnStatus', `reaching ${address} …`);
    try {
      const r = await ac.devices.connectAgent(address);
      try { localStorage.setItem('dargo.lastAgentAddr', address); } catch (_) {}
      const v = r.info && r.info.version ? ` · agent v${r.info.version}` : '';
      setText('agentConnStatus', `connected to ${r.device.host}:${r.device.port}${v} · no ADB`);
      toast('Connected to the D-Argo agent without ADB', 'ok');
      await refreshDevices(true);
    } catch (e) {
      setText('agentConnStatus', errMsg(e));
      toast(errMsg(e), 'error');
    } finally { busy.done(); }
  });
  const off = el('btnAgentDisconnect');
  if (off) off.addEventListener('click', async () => {
    try {
      await ac.devices.disconnectAgent();
      setText('agentConnStatus', 'disconnected');
      toast('Agent-only connection closed');
      await refreshDevices(true);
    } catch (e) { toast(errMsg(e), 'error'); }
  });
}

function initPolish() {
  dgGlideSegments();
  dgMenuInit();
  dgHoldInit();
  dgTiltInit();
  dgWhyInit();
  dgActInit();
  bindDirectConnect();
  ['smsList', 'contactsList', 'callsList', 'capturesGrid', 'galleryGrid', 'walkieLog', 'uiTreeList', 'notifList', 'logcatOut', 'shellLog', 'broadcastResults']
    .forEach((id) => dgRubberBand(el(id)));
  dgLabelsAbove(['smsTo', 'smsText', 'geoName', 'geoLat', 'geoLon', 'geoRadius', 'unlockValue', 'backupPath', 'mdmPkg', 'clipValue', 'dialNumber', 'broadcastValue', 'a11yGestureInput', 'screenSecs']);
  const ptt = el('btnPTT');
  if (ptt) ptt.classList.add('dg-sticky-main');
  const mdmLock = el('btnMdmLock');
  if (mdmLock && mdmLock.parentElement) {
    mdmLock.classList.add('danger');
    const sep = document.createElement('span');
    sep.className = 'dg-danger-sep';
    mdmLock.parentElement.insertBefore(sep, mdmLock);
  }
}

// ---- wrappers on shared app.js behavior ----
const dgOrigToast = toast;
toast = function (msg, type) {
  dgOrigToast(msg, type);
  if (type !== 'error') return;
  const fix = dgExplain(msg);
  const m = document.getElementById('toastMsg');
  if (!fix || !m) return;
  const span = document.createElement('span');
  span.className = 'dg-fix';
  span.textContent = fix;
  m.appendChild(span);
};

const dgOrigSwitchTab = switchTab;
switchTab = function (tab) {
  const content = document.querySelector('.content');
  const prev = state.activeTab;
  if (content && prev !== tab) dgScrollPos[prev] = content.scrollTop;
  dgOrigSwitchTab.apply(this, arguments);
  if (content && prev !== tab) content.scrollTop = dgScrollPos[tab] || 0;
  if (prev !== tab) dgReveal(tab);
};

const dgOrigOpenPalette = openPalette;
openPalette = function () {
  dgOrigOpenPalette.apply(this, arguments);
  const pal = el('palette');
  const btn = el('openPalette');
  if (!pal || !btn) return;
  const pr = pal.getBoundingClientRect();
  const br = btn.getBoundingClientRect();
  pal.style.transformOrigin = `${Math.round(br.left + br.width / 2 - pr.left)}px ${Math.round(br.top - pr.top)}px`;
};

// ============================================================== reset / init ===

function dargoReset() {
  stopCamPoll();
  camOpen = false; camRecording = false; voiceRecording = false;
  setBadge('camLivePill', 'OFFLINE', false);
  const cimg = el('camFrame'); if (cimg) { cimg.removeAttribute('src'); cimg.classList.remove('live'); }
  const ph = el('camPlaceholder'); if (ph) ph.style.display = '';
  dargoWalkieDisconnect();
  smsItems = []; contactItems = []; callItems = []; galleryItems = []; galleryLoadSeq++;
  geoTabLoadedFor = null; lastGeoKey = ''; lastGeoCity = '';
  const smsBox = el('smsList'); if (smsBox) smsBox.innerHTML = dgEmptyHtml({ icon: '✉', title: 'SMS inbox not loaded', body: 'Read messages, contacts and calls from the phone when you are ready.', act: 'load-sms', actLabel: 'Load SMS' });
  const cBox = el('contactsList'); if (cBox) cBox.innerHTML = dgEmptyHtml({ icon: '▤', title: 'Contacts not loaded', body: 'Pull the phone address book into this pane.', act: 'load-contacts', actLabel: 'Load contacts' });
  const callBox = el('callsList'); if (callBox) callBox.innerHTML = dgEmptyHtml({ icon: '☎', title: 'Call log not loaded', body: 'Read recent calls from the phone.', act: 'load-calls', actLabel: 'Load call log' });
  const gBox = el('galleryGrid'); if (gBox) gBox.innerHTML = dgEmptyHtml({ icon: '▣', title: 'Gallery is idle', body: 'Load photos, videos or audio stored on the phone.', act: 'load-gallery', actLabel: 'Load media' });
  const capGrid = el('capturesGrid'); if (capGrid) delete capGrid.dataset.loaded;
  if (gBox) delete gBox.dataset.loaded;
  setText('galleryMeta', '—');
  setText('smsCount', '0'); setText('contactsCount', '0'); setText('callsCount', '0');
  setBadge('voicePill', 'idle', false); setBadge('screenPill', 'idle', false); setBadge('callPill', 'idle', false);
  setLostUi(false);
  refreshUnlockStatus().catch(() => {});
  renderGeoList().catch(() => {});
  dargoRefreshCaptures().catch(() => {});
  dargoBroadcastTargets().catch(() => {});
}

function gallerySeq() { galleryLoadSeq++; }

const origPaletteActions = paletteActions;
paletteActions = function () {
  const extra = [
    { group: 'Navigate', ic: '⌾', label: 'Camera & recorders', run: () => switchTab('camera') },
    { group: 'Navigate', ic: '◍', label: 'Walkie-Talkie', run: () => switchTab('walkie') },
    { group: 'Navigate', ic: '✉', label: 'Comms · SMS · Calls · Contacts', run: () => switchTab('comms') },
    { group: 'Navigate', ic: '▣', label: 'Gallery', run: () => switchTab('gallery') },
    { group: 'Navigate', ic: '⇶', label: 'Fleet broadcast', run: () => switchTab('broadcast') },
    { group: 'D-Argo', ic: '◉', label: 'Capture remote camera photo', run: () => { switchTab('camera'); dargoCamPhoto(); } },
    { group: 'D-Argo', ic: '⌾', label: 'Open remote camera viewfinder', run: async () => { switchTab('camera'); if (!camOpen && state.current) await dargoCamOpen(); } },
    { group: 'D-Argo', ic: '▤', label: 'Open accessibility UI tree', run: () => { switchTab('controls'); el('btnUiTree') && el('btnUiTree').click(); } },
    { group: 'D-Argo', ic: '◎', label: 'Analyze device storage', run: () => { switchTab('tools'); el('btnAnalyzeStorage') && el('btnAnalyzeStorage').click(); } },
    { group: 'D-Argo', ic: '⚡', label: 'Free memory boost', run: () => { switchTab('tools'); el('btnBoost') && el('btnBoost').click(); } },
    { group: 'D-Argo', ic: '↻', label: 'Refresh captures gallery', run: () => { switchTab('camera'); dargoRefreshCaptures(); } },
    { group: 'D-Argo', ic: '✉', label: 'Refresh SMS inbox', run: () => { switchTab('comms'); showCommsPane('sms'); } },
    { group: 'D-Argo', ic: '📍', label: 'Open Lost-Phone mode controls', run: () => { switchTab('track'); el('btnLostToggle') && el('btnLostToggle').scrollIntoView({ block: 'center' }); } },
  ];
  return [...origPaletteActions(), ...extra];
};

/* global dargoCamOpen, camOpen, showCommsPane, dargoRefreshCaptures, dargoCamPhoto, dargoOnTrack, refreshUnlockStatus, dargoWalkieDisconnect */

function initDargo() {
  initMatrixRain();
  initBootOverlay();
  bindTrackExtras();
  bindControlsExtras();
  bindCamera();
  bindWalkie();
  bindComms();
  bindGallery();
  bindBroadcast();
  bindNotifExtras();
  initPolish();
  const iv = el('trackInterval');
  if (iv) iv.addEventListener('change', () => { if (state.activeTab === 'track') startTrackAuto(); });
  const st = el('notifFilter');
  if (st) { /* filter handled in bindNotifExtras */ }
  const capPing = setInterval(() => { if (state.activeTab === 'camera') dargoRefreshCaptures().catch(() => {}); }, 8000);
  dargoRefreshCaptures().catch(() => {});
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initDargo);
else initDargo();
