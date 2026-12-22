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
    wrap.innerHTML = '<div class="placeholder small">No zones yet — add one above.</div>';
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
    boostBtn.disabled = true;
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
    finally { boostBtn.disabled = false; }
  });

  // ---- storage analyzer & backups ----
  const analyze = el('btnAnalyzeStorage');
  if (analyze) analyze.addEventListener('click', async () => {
    if (!needDevice()) return;
    const body = el('storageBody');
    setBadge('storagePill', 'scanning…', false);
    if (body) body.innerHTML = '<div class="placeholder small">Scanning /sdcard with du… this can take a little while.</div>';
    try {
      const r = await ac.storage.analyze();
      renderStorage(r);
      setBadge('storagePill', `scanned ${nowHMS()}`, true);
      toast('Storage analysis complete', 'ok');
    } catch (e) { setBadge('storagePill', 'failed', false); toast(errMsg(e), 'error'); }
  });
  const pull = el('btnBackupPull');
  if (pull) pull.addEventListener('click', async () => {
    if (!needDevice()) return;
    const out = el('backupOut');
    const src = (el('backupPath').value || '').trim() || '/sdcard/DCIM';
    pull.disabled = true;
    try {
      if (out) { out.classList.remove('hidden'); out.textContent = `> pulling ${src} → Documents\\D-Argo Backups …`; }
      const r = await ac.storage.pullBackup(src);
      if (out) out.textContent = `> backup ${r.ok ? 'complete' : 'finished with warnings'}\n> source: ${r.source}\n> destination: ${r.destDir}\n${r.output || ''}`;
      toast(r.ok ? `Backup saved to ${r.destDir}` : 'Backup finished with warnings', r.ok ? 'ok' : 'error');
    } catch (e) { if (out) out.textContent = `> backup failed: ${errMsg(e)}`; toast(errMsg(e), 'error'); }
    finally { pull.disabled = false; }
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
  if (list) list.innerHTML = '<div class="placeholder small">Reading accessibility tree…</div>';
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
    if (!rows.length) { list.innerHTML = '<div class="placeholder small">Tree is empty.</div>'; return; }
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
      if (btn) { btn.textContent = '■ Stop video'; btn.classList.add('recording'); }
      toast('Video recording started on phone', 'ok');
      setText('camStatus', 'recording video…');
    } else {
      if (btn) btn.textContent = '… saving';
      const cap = await ac.camera.videoStop();
      camRecording = false;
      if (btn) { btn.textContent = '● Record video'; btn.classList.remove('recording'); }
      toast(`Video saved → ${cap.name} (${fmtBytes(cap.size)})`, 'ok');
      setText('camStatus', 'camera idle');
      await dargoRefreshCaptures();
    }
  } catch (e) {
    camRecording = false;
    if (btn) { btn.textContent = '● Record video'; btn.classList.remove('recording'); }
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
  try {
    const items = await ac.captures.list();
    setText('capCount', String(items.length));
    if (!items.length) {
      grid.innerHTML = '<div class="placeholder small">No captures yet — photos, videos, voice and screen recordings land here.</div>';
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
        <div class="cap-actions">
          <button class="small-btn" data-cap-act="open">Preview</button>
          <button class="small-btn danger" data-cap-act="del">✕</button>
        </div>
      </div>`).join('');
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
    grid.innerHTML = `<div class="placeholder small">${esc(errMsg(e))}</div>`;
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
  if (btn) btn.disabled = true;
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
  } finally { if (btn) btn.disabled = false; }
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
      ptt.textContent = '🎙 TRANSMITTING…';
    };
    const up = () => {
      if (!walkie.ptt) return;
      walkie.ptt = false;
      ptt.classList.remove('talking');
      ptt.textContent = '🎙 HOLD TO TALK';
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
  const q = (el('smsSearch') && el('smsSearch').value || '').trim().toLowerCase();
  const unreadOnly = el('smsUnreadOnly') && el('smsUnreadOnly').checked;
  let items = sortByDateDesc(smsItems);
  if (unreadOnly) items = items.filter((m) => !m.read);
  if (q) items = items.filter((m) => `${m.address || ''} ${m.body || ''}`.toLowerCase().includes(q));
  setText('smsCount', `${items.length}/${smsItems.length}`);
  if (!items.length) {
    box.innerHTML = `<div class="placeholder small">${smsItems.length ? 'No messages match the filter.' : 'No SMS found on the phone.'}</div>`;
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
      <div class="sms-body">${esc(m.body || '')}</div>
      <div class="sms-actions">
        <button class="small-btn" data-sms-act="reply" data-addr="${esc(m.address || '')}">Reply</button>
        <button class="small-btn" data-sms-act="toggle" data-read="${m.read ? '0' : '1'}">Mark ${m.read ? 'unread' : 'read'}</button>
        <button class="small-btn danger" data-sms-act="del">Delete</button>
      </div>
    </div>`;
  }).join('');
}

async function loadSms() {
  if (!state.current) { const b = el('smsList'); if (b) b.innerHTML = '<div class="placeholder small">Select a device first.</div>'; return; }
  const box = el('smsList');
  if (box) box.innerHTML = '<div class="placeholder small">Reading SMS from phone…</div>';
  try {
    smsItems = await ac.sms.list(300);
    renderSms();
  } catch (e) {
    if (box) box.innerHTML = `<div class="placeholder small">${esc(errMsg(e))}</div>`;
    toast(errMsg(e), 'error');
  }
}

function renderContacts() {
  const box = el('contactsList');
  if (!box) return;
  const q = (el('contactsSearch') && el('contactsSearch').value || '').trim().toLowerCase();
  let items = contactItems;
  if (q) items = items.filter((c) => `${c.name || ''} ${c.number || ''}`.toLowerCase().includes(q));
  setText('contactsCount', `${items.length}/${contactItems.length}`);
  if (!items.length) { box.innerHTML = `<div class="placeholder small">${contactItems.length ? 'No contacts match the search.' : 'No contacts found on the phone.'}</div>`; return; }
  box.innerHTML = items.slice(0, 400).map((c) => {
    const initial = (c.name || c.number || '?').trim().charAt(0).toUpperCase();
    return `<div class="contact-item">
      <span class="avatar">${esc(initial)}</span>
      <div class="contact-main"><b>${esc(c.name || '(no name)')}</b><span class="mono muted small">${esc(c.number || '')}</span></div>
      <button class="small-btn" data-contact-act="sms" data-number="${esc(c.number || '')}">✉ SMS</button>
      <button class="small-btn primary" data-contact-act="call" data-number="${esc(c.number || '')}">📞 Call</button>
    </div>`;
  }).join('');
}

async function loadContacts() {
  if (!state.current) return;
  const box = el('contactsList');
  if (box) box.innerHTML = '<div class="placeholder small">Reading contacts from phone…</div>';
  try { contactItems = await ac.comms.contacts(); renderContacts(); }
  catch (e) { if (box) box.innerHTML = `<div class="placeholder small">${esc(errMsg(e))}</div>`; toast(errMsg(e), 'error'); }
}

const CALL_TYPES = { 1: ['incoming', 'green', '↙'], 2: ['outgoing', 'blue', '↗'], 3: ['missed', 'red', '✕'], 4: ['voicemail', 'amber', '✉'], 5: ['rejected', 'red', '⊘'], 6: ['blocked', 'red', '⛔'] };

function renderCallLog() {
  const box = el('callsList');
  if (!box) return;
  const items = sortByDateDesc(callItems);
  setText('callsCount', String(items.length));
  if (!items.length) { box.innerHTML = '<div class="placeholder small">No calls in the log.</div>'; return; }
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
}

async function loadCallLog() {
  if (!state.current) return;
  const box = el('callsList');
  if (box) box.innerHTML = '<div class="placeholder small">Reading call log from phone…</div>';
  try { callItems = await ac.comms.calls(); renderCallLog(); }
  catch (e) { if (box) box.innerHTML = `<div class="placeholder small">${esc(errMsg(e))}</div>`; toast(errMsg(e), 'error'); }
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
    smsSend.disabled = true;
    try {
      await ac.sms.send(to, text);
      el('smsText').value = '';
      toast(`SMS sent to ${to}`, 'ok');
      setTimeout(() => loadSms().catch(() => {}), 900);
    } catch (e) { toast(errMsg(e), 'error'); }
    finally { smsSend.disabled = false; }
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
  if (!state.current) { const g = el('galleryGrid'); if (g) g.innerHTML = '<div class="placeholder small">Select a device first.</div>'; return; }
  const grid = el('galleryGrid');
  const seq = ++galleryLoadSeq;
  grid.innerHTML = '<div class="placeholder small">Loading media from phone…</div>';
  setText('galleryMeta', 'loading…');
  try {
    const items = await ac.media.list(galleryKind, 80);
    if (seq !== galleryLoadSeq) return;
    galleryItems = items;
    galleryMeta = {};
    if (!items.length) {
      grid.innerHTML = `<div class="placeholder small">No ${galleryKind} found on the phone.</div>`;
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
        <div class="gal-actions">
          <button class="small-btn" data-gal-act="save">⬇ Save</button>
          <button class="small-btn danger" data-gal-act="del">Delete</button>
        </div>
      </div>`).join('');
    setText('galleryMeta', `${items.length} ${galleryKind}`);
    if (galleryKind !== 'audio') loadGalleryThumbs(seq);
  } catch (e) {
    if (seq !== galleryLoadSeq) return;
    grid.innerHTML = `<div class="placeholder small">${esc(errMsg(e))}</div>`;
    setText('galleryMeta', 'error');
    toast(errMsg(e), 'error');
  }
}

async function loadGalleryThumbs(seq) {
  const queue = galleryItems.slice(0, 48).map((it) => it.id);
  let active = 0;
  const next = async () => {
    if (active >= 4) return;
    const id = queue.shift();
    if (id == null || seq !== galleryLoadSeq) return;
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
    finally { active--; if (queue.length) next(); }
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
    const btn = e.target.closest('button[data-gal-act]');
    if (!btn) return;
    if (!needDevice()) return;
    const row = btn.closest('[data-gal-id]');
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
        if (!window.confirm(`Delete ${item.name || 'this item'} from the phone?`)) return;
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
    wrap.innerHTML = '<span class="muted small">No ADB devices discovered yet.</span>';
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
    run.disabled = true;
    setBadge('broadcastPill', 'running…', false);
    if (box) box.innerHTML = '<div class="placeholder small">Broadcasting…</div>';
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
      if (box) box.innerHTML = `<div class="placeholder small">${esc(errMsg(e))}</div>`;
      toast(errMsg(e), 'error');
    } finally { run.disabled = false; }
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
  const smsBox = el('smsList'); if (smsBox) smsBox.innerHTML = '<div class="placeholder small">Press Refresh to load SMS from the phone.</div>';
  const cBox = el('contactsList'); if (cBox) cBox.innerHTML = '<div class="placeholder small">Press Refresh to load contacts from the phone.</div>';
  const callBox = el('callsList'); if (callBox) callBox.innerHTML = '<div class="placeholder small">Press Refresh to load the call log from the phone.</div>';
  const gBox = el('galleryGrid'); if (gBox) gBox.innerHTML = '<div class="placeholder small">Load photos, videos or audio stored on the phone.</div>';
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
  const iv = el('trackInterval');
  if (iv) iv.addEventListener('change', () => { if (state.activeTab === 'track') startTrackAuto(); });
  const st = el('notifFilter');
  if (st) { /* filter handled in bindNotifExtras */ }
  const capPing = setInterval(() => { if (state.activeTab === 'camera') dargoRefreshCaptures().catch(() => {}); }, 8000);
  dargoRefreshCaptures().catch(() => {});
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initDargo);
else initDargo();
