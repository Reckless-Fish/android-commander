'use strict';

const { app, BrowserWindow, ipcMain, dialog, Notification, shell: electronShell, session } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { execFile, spawn } = require('child_process');

app.setName('D-Argo');

const { findAdb, adb, shell, run, listDevices, escapeInputText, KEYCODES, screenSize } = require('./src/adb');
const device = require('./src/device');
const agent = require('./src/agent');
const { Mirror } = require('./src/mirror');
const telemetry = require('./src/telemetry');
const automations = require('./src/automations');
const audit = require('./src/audit');
const lan = require('./src/lanscan');
const geofence = require('./src/geofence');
const store = require('./src/store');
const { Walkie } = require('./src/walkie');

let win = null;
let currentSerial = null;
// Agent-only transport (no ADB): { host, port } to the phone's D-Argo agent.
let directAgent = null;
let mirror = null;
let mirrorSize = { width: 1080, height: 1920 };
let engineTimer = null;
let engineBusy = false;
let lastTrackPointAt = 0;
let walkie = null;
let screenRec = null;
let lostMode = { active: false, serial: null, timer: null };
const geoCache = new Map();

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#020604',
    title: 'D-Argo',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => {
    stopMirror();
    stopLogcat();
    if (walkie) { walkie.stop(); walkie = null; }
    win = null;
  });
}

function stopMirror() {
  if (mirror) { mirror.stop(); mirror = null; }
}

let logcatProc = null;
function stopLogcat() {
  if (logcatProc) {
    try { logcatProc.kill(); } catch (_) {}
    logcatProc = null;
  }
}

function requireSerial() {
  if (!currentSerial) throw new Error('No device selected. Connect a device first.');
  return currentSerial;
}

async function deviceIp(serial) {
  const out = await shell(serial, 'ip -4 addr show wlan0 2>/dev/null || ip -4 addr show 2>/dev/null');
  const m = out.match(/inet\s+(\d+\.\d+\.\d+\.\d+)/);
  return m ? m[1] : null;
}

// ------------------------------------------------ automation engine / audit ---

async function captureScreenshot(serial) {
  const dir = path.join(app.getPath('pictures'), 'D-Argo');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `shot-${Date.now()}.png`);
  const { stdout } = await adb(['-s', serial, 'exec-out', 'screencap', '-p'], { buffer: true, timeout: 20000 });
  fs.writeFileSync(file, stdout);
  return { file, bytes: stdout.length };
}

async function runAutomationAction(serial, rule, snap) {
  const action = (rule && rule.action) || {};
  let detail = '';
  let ok = true;
  try {
    if (action.type === 'notify') {
      const bat = (snap && snap.battery) || {};
      const bits = [];
      if (bat.level != null) bits.push(`Battery ${bat.level}%`);
      if (bat.temperature != null) bits.push(`${bat.temperature}°C`);
      bits.push(`${rule.condition.type}${rule.condition.value ? ' ' + rule.condition.value : ''} matched`);
      if (Notification.isSupported()) {
        new Notification({ title: `D-Argo — ${rule.name}`, body: bits.join(' · ') }).show();
      }
      detail = 'Desktop notification shown';
    } else if (action.type === 'screenshot') {
      const shot = await captureScreenshot(serial);
      detail = `Screenshot saved → ${shot.file}`;
    } else if (action.type === 'key') {
      const k = String(action.value || 'lock').toLowerCase().trim();
      const code = KEYCODES[k] || (k === 'lock' ? KEYCODES.sleep : null);
      if (!code) throw new Error(`Unknown key "${k}" (try lock, wakeup, home, back, power)`);
      await shell(serial, `input keyevent ${code}`);
      detail = `Key event sent: ${k}`;
    } else if (action.type === 'url') {
      const safe = /^[a-z][a-z0-9+.-]*:\/\//i.test(action.value || '') ? action.value : `https://${action.value || ''}`;
      await shell(serial, `am start -a android.intent.action.VIEW -d '${String(safe).replace(/'/g, '')}'`);
      detail = `Opened URL on device: ${safe}`;
    } else if (action.type === 'shell') {
      const cmd = String(action.value || '').trim();
      if (!cmd) throw new Error('No shell command configured');
      const out = await shell(serial, cmd, { timeout: 30000 });
      detail = `Shell "${cmd}"${out.trim() ? ' → ' + out.trim().replace(/\s+/g, ' ').slice(0, 120) : ''}`;
    } else {
      throw new Error(`Unknown action type: ${action.type}`);
    }
  } catch (e) {
    ok = false;
    detail = `Action failed: ${e.message || e}`;
  }
  audit.add(serial, 'automation', `${rule.name} — ${detail}`, ok);
  if (win && !win.isDestroyed()) win.webContents.send('automation:fired', { rule, ok, detail, ts: Date.now() });
  return { ok, detail };
}

/** Background loop: samples telemetry (battery curve + GPS trail) and evaluates automation rules. */
async function engineTick(force = false) {
  if (engineBusy) return;
  const serial = currentSerial;
  if (!serial) return;
  engineBusy = true;
  try {
    const snap = /^agent:/.test(serial) ? await agentSnapshot(serial) : await device.snapshot(serial);
    // A disconnected device yields an empty snapshot (no battery level) - skip the tick.
    if (!snap || !snap.battery || snap.battery.level == null) return;
    if (!/^agent:/.test(serial)) {
      const p = await agent.ping(serial);
      snap.agent = p && p.ok ? p : null;
    }
    if (snap.agent) {
      const loc = await agent.location(serial);
      if (loc && loc.ok) {
        snap.location = {
          lat: loc.lat, lon: loc.lon, accuracy: loc.accuracy,
          provider: loc.provider, ageMs: loc.ageMs, source: 'Companion Agent (device GPS/network)',
        };
        telemetry.recordLocation(serial, snap.location);
        await geofence.evaluate(serial, snap.location, {
          agent, audit, notify: true,
          onEvent: (ev) => { if (win && !win.isDestroyed()) win.webContents.send('geofence:event', ev); },
        }).catch(() => {});
      }
    }
    const now = Date.now();
    if (force || now - lastTrackPointAt > 12000) {
      lastTrackPointAt = now;
      telemetry.recordSample(serial, snap);
    }
    const fired = automations.evaluate(snap);
    for (const rule of fired) await runAutomationAction(serial, rule, snap);
  } catch (_) { /* device may have disconnected mid-poll */ }
  finally { engineBusy = false; }
}

// ------------------------------------------- D-Argo helpers (captures etc.) ---

function capturesDir() {
  const dir = path.join(app.getPath('userData'), 'captures');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function captureMime(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.m4a' || ext === '.aac') return 'audio/mp4';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.json') return 'application/json';
  if (ext === '.txt' || ext === '.log') return 'text/plain';
  return 'application/octet-stream';
}

function captureKind(name) {
  const mime = captureMime(name);
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'file';
}

function saveCaptureBuffer(buf, prefix, ext) {
  const dir = capturesDir();
  const name = `${prefix}-${Date.now()}.${ext.replace(/^\./, '')}`;
  const file = path.join(dir, name);
  fs.writeFileSync(file, buf);
  return { id: name, name, file, size: buf.length, kind: captureKind(name), mime: captureMime(name), ts: Date.now() };
}

function listCaptures() {
  const dir = capturesDir();
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  const items = [];
  for (const name of names) {
    try {
      const st = fs.statSync(path.join(dir, name));
      if (!st.isFile()) continue;
      items.push({
        id: name, name, size: st.size, mtime: st.mtimeMs,
        kind: captureKind(name), mime: captureMime(name),
      });
    } catch (_) {}
  }
  return items.sort((a, b) => b.mtime - a.mtime);
}

async function requireAgent(serial) {
  const s = serial || currentSerial;
  if (!s) throw new Error('No device selected. Connect a device first.');
  const p = await agent.ping(s);
  if (!p || !p.ok) {
    if (/^agent:/.test(s)) throw new Error(`D-Argo Agent is not reachable at ${s.slice(6)}. Check the phone is on the same Wi-Fi and the agent service is running.`);
    let connected = false;
    try { connected = (await listDevices()).some((d) => d.serial === s && d.state === 'device'); } catch (_) {}
    if (!connected) throw new Error('Device is disconnected from ADB. Reconnect ADB (Wi-Fi debugging / USB), or open Tools → Agent-only connect and enter the phone\'s IP:8765.');
    throw new Error('Companion Agent is offline on the phone. Go to Tools → Install & set up agent, then try again.');
  }
  return { serial: s, info: p };
}

async function pullToCapture(serial, remote, prefix) {
  if (!remote || !String(remote).startsWith('/')) throw new Error('Agent did not return a device file path');
  const base = path.basename(remote);
  const ext = path.extname(base).replace(/^\./, '') || 'bin';
  const dir = capturesDir();
  const name = `${prefix}-${Date.now()}.${ext}`;
  const dest = path.join(dir, name);
  const out = await run(serial, ['pull', remote, dest], { timeout: 120000 });
  if (out.code !== 0 || !fs.existsSync(dest)) {
    throw new Error(`Could not pull ${remote}: ${(out.stdout + out.stderr).trim()}`);
  }
  const size = fs.statSync(dest).size;
  return { id: name, name, file: dest, size, kind: captureKind(name), mime: captureMime(name), ts: Date.now(), remote };
}

function reverseGeocode(lat, lon) {
  const key = `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
  if (geoCache.has(key)) return Promise.resolve(geoCache.get(key));
  return new Promise((resolve) => {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`;
    const req = https.get(url, {
      timeout: 8000,
      headers: { 'User-Agent': 'D-Argo/2.0 (local device console)', 'Accept': 'application/json' },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(data);
          const a = j.address || {};
          const result = {
            ok: !!(j.display_name),
            displayName: j.display_name || '',
            road: [a.house_number, a.road].filter(Boolean).join(' '),
            city: a.city || a.town || a.village || a.suburb || '',
            state: a.state || '',
            postcode: a.postcode || '',
            country: a.country || '',
          };
          geoCache.set(key, result);
          resolve(result);
        } catch (_) { resolve({ ok: false, error: 'geocode parse failed' }); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'geocode timeout' }); });
    req.on('error', (e) => resolve({ ok: false, error: String(e.message || e) }));
  });
}

function unlockStore() { return store.readJson('unlock.json', {}); }

function patternPoints(pattern, width, height) {
  const digits = String(pattern || '').replace(/[^1-9]/g, '').split('').map(Number);
  if (!digits.length) return '';
  // 3x3 dots: columns at 25/50/75% width, rows centred around 45% height.
  const xs = [0.25, 0.5, 0.75];
  const ys = [0.34, 0.45, 0.56];
  return digits.map((d) => {
    const col = (d - 1) % 3, row = Math.floor((d - 1) / 3);
    return `${Math.round(width * xs[col])},${Math.round(height * ys[row])}`;
  }).join(';');
}

async function runUnlock(serial, entry) {
  if (!entry || !entry.value) throw new Error('No saved PIN or pattern for this device. Save one first.');
  const size = await screenSize(serial);
  await shell(serial, 'input keyevent 224', { timeout: 8000 });
  await new Promise((r) => setTimeout(r, 450));
  await shell(serial, `input swipe ${Math.round(size.width / 2)} ${Math.round(size.height * 0.82)} ${Math.round(size.width / 2)} ${Math.round(size.height * 0.22)} 220`, { timeout: 8000 });
  await new Promise((r) => setTimeout(r, 700));
  if (entry.type === 'pattern') {
    const pts = patternPoints(entry.value, size.width, size.height);
    if (!pts) throw new Error('Pattern must contain digits 1-9');
    const r = await agent.call(serial, '/a11y/gesture', { points: pts, duration: Math.max(450, pts.split(';').length * 140) }, 6000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Pattern gesture failed — enable the D-Argo Gesture Engine in the agent app.');
    return { ok: true, method: 'pattern', points: pts.split(';').length };
  }
  const pin = String(entry.value).replace(/\D/g, '');
  if (!pin) throw new Error('PIN must be digits');
  await shell(serial, `input text ${pin}`, { timeout: 8000 });
  await new Promise((r) => setTimeout(r, 200));
  await shell(serial, 'input keyevent 66', { timeout: 8000 });
  return { ok: true, method: 'pin' };
}

/** Minimal telemetry snapshot for agent-only (no ADB) connections. */
async function agentSnapshot(serial) {
  const p = await agent.ping(serial);
  if (!p || !p.ok) return null;
  const snap = {
    ts: Date.now(),
    device: {
      model: p.model || 'Unknown', manufacturer: p.manufacturer || '',
      android: p.android || '', sdk: p.sdk != null ? String(p.sdk) : '', serial,
    },
    battery: { level: p.battery != null ? p.battery : null, status: 'Unknown', health: 'Unknown', temperature: null, voltage: null, plugged: null, present: true },
    screen: { on: null, wakefulness: null },
    foreground: { package: null, activity: null },
    network: { interfaces: [], defaultRoute: null, ip: p.ip || null, interface: null, rxBytes: null, txBytes: null, wifiEnabled: null, mobileData: null, airplane: null },
    uptimeSeconds: null,
    storage: [],
    memory: null,
    location: null,
    sim: { simOperator: '', carrier: '', simState: '', networkType: '', simNumeric: '' },
    agent: p,
  };
  try {
    const loc = await agent.location(serial);
    if (loc && loc.ok) snap.location = { lat: loc.lat, lon: loc.lon, accuracy: loc.accuracy, provider: loc.provider, ageMs: loc.ageMs, source: 'Companion Agent (device GPS/network)' };
    else if (loc) snap.locationError = loc.error;
  } catch (_) {}
  return snap;
}

function memInfo(text) {
  const kb = (k) => { const m = String(text).match(new RegExp(k + ':\\s*(\\d+)')); return m ? Number(m[1]) * 1024 : null; };
  return { total: kb('MemTotal'), free: kb('MemFree'), available: kb('MemAvailable') };
}

async function stopScreenRecord() {
  const rec = screenRec;
  if (!rec) throw new Error('Screen recording is not running');
  screenRec = null;
  try { await shell(rec.serial, 'pkill -INT screenrecord 2>/dev/null || true', { timeout: 6000 }); } catch (_) {}
  await new Promise((resolve) => {
    if (rec.proc.exitCode != null) return resolve();
    const t = setTimeout(() => { try { rec.proc.kill(); } catch (_) {} resolve(); }, 4000);
    rec.proc.once('exit', () => { clearTimeout(t); resolve(); });
  });
  await new Promise((r) => setTimeout(r, 900));
  let cap = null;
  let pullErr = null;
  try { cap = await pullToCapture(rec.serial, rec.file, 'screen'); } catch (e) { pullErr = e.message || String(e); }
  try { await shell(rec.serial, `rm -f "${rec.file}"`, { timeout: 6000 }); } catch (_) {}
  if (cap && !cap.size) { cap = null; pullErr = 'Screen recording was empty — the phone screen was probably off'; }
  audit.add(rec.serial, 'capture', `Screen recording ${cap ? 'saved → ' + cap.name : 'failed: ' + pullErr}`, !!cap);
  if (!cap) throw new Error(pullErr || 'Screen recording could not be pulled');
  return cap;
}

async function broadcastAction(payload) {
  const { type, value, serials } = payload || {};
  const all = (await listDevices()).filter((d) => d.state === 'device');
  const targets = Array.isArray(serials) && serials.length
    ? all.filter((d) => serials.includes(d.serial))
    : all;
  if (!targets.length) throw new Error('No connected ADB devices');
  const results = [];
  for (const d of targets) {
    try {
      let detail = '';
      if (type === 'shell') {
        const cmd = String(value || '').trim();
        if (!cmd) throw new Error('No shell command');
        const out = await shell(d.serial, cmd, { timeout: 30000 });
        detail = out.trim().slice(0, 240) || 'ok';
      } else if (type === 'key') {
        const k = String(value || 'wakeup').toLowerCase();
        const code = KEYCODES[k] || (k === 'lock' ? KEYCODES.sleep : null);
        if (!code) throw new Error(`Unknown key "${k}"`);
        await shell(d.serial, `input keyevent ${code}`, { timeout: 10000 });
        detail = `key ${k} sent`;
      } else if (type === 'url') {
        const raw = String(value || '').trim();
        if (!raw) throw new Error('No URL');
        const safe = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
        await shell(d.serial, `am start -a android.intent.action.VIEW -d '${safe.replace(/'/g, '')}'`, { timeout: 15000 });
        detail = `opened ${safe}`;
      } else if (type === 'screenshot') {
        const dir = path.join(app.getPath('pictures'), 'D-Argo');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `shot-${d.serial.replace(/[^\w.-]/g, '_')}-${Date.now()}.png`);
        const { stdout } = await adb(['-s', d.serial, 'exec-out', 'screencap', '-p'], { buffer: true, timeout: 20000 });
        fs.writeFileSync(file, stdout);
        detail = `screenshot → ${file}`;
      } else {
        throw new Error(`Unknown broadcast type: ${type}`);
      }
      results.push({ serial: d.serial, ok: true, detail });
    } catch (e) {
      results.push({ serial: d.serial, ok: false, detail: String(e.message || e) });
    }
  }
  const okCount = results.filter((r) => r.ok).length;
  audit.add(null, 'broadcast', `Fleet ${type} → ${okCount}/${results.length} device(s)`, okCount > 0);
  return { results, ok: okCount, total: results.length };
}

// ------------------------------------------------------------------- IPC ---

function registerIpc() {
  ipcMain.handle('app:info', async () => {
    const adbPath = findAdb();
    let found = false;
    try { found = fs.existsSync(adbPath) || adbPath === 'adb.exe' || adbPath === 'adb'; } catch (_) {}
    return { adbPath, found, platform: process.platform, version: app.getVersion() };
  });

  ipcMain.handle('devices:list', async () => {
    const devices = await listDevices();
    if (directAgent) {
      devices.unshift({
        serial: `agent:${directAgent.host}:${directAgent.port}`,
        state: 'device', kind: 'agent',
        model: 'D-Argo Agent', device: directAgent.host,
      });
    }
    if (currentSerial && !devices.some((d) => d.serial === currentSerial && d.state === 'device')) {
      currentSerial = null;
      stopMirror();
    }
    if (!currentSerial) {
      const first = devices.find((d) => d.state === 'device');
      if (first) {
        currentSerial = first.serial;
        engineTick(true).catch(() => {});
      }
    }
    agent.bind(currentSerial).catch(() => {});
    return { devices, current: currentSerial };
  });

  ipcMain.handle('devices:select', async (_e, { serial }) => {
    if (serial !== currentSerial) { stopMirror(); stopLogcat(); }
    currentSerial = serial;
    agent.bind(currentSerial).catch(() => {});
    engineTick(true).catch(() => {});
    return { current: currentSerial };
  });

  ipcMain.handle('devices:connect', async (_e, { address }) => {
    const target = String(address || '').trim();
    if (!target) throw new Error('Enter ip:port (e.g. 192.168.1.42:5555)');
    let out;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(target)) {
      out = await run(null, ['connect', `${target}:5555`], { timeout: 25000 });
    } else {
      out = await run(null, ['connect', target], { timeout: 25000 });
    }
    audit.add(null, 'device', `ADB connect ${target}`, /connected to/i.test(out.stdout + out.stderr));
    return out;
  });

  ipcMain.handle('devices:connectAgent', async (_e, { address }) => {
    const target = String(address || '').trim();
    if (!target) throw new Error('Enter the agent address, e.g. 192.168.1.42:8765');
    const idx = target.lastIndexOf(':');
    const host = idx > 0 ? target.slice(0, idx) : target;
    const port = idx > 0 ? Number(target.slice(idx + 1)) || agent.AGENT_PORT : agent.AGENT_PORT;
    const info = await agent.probe(host, port);
    if (!info) throw new Error(`Could not reach the D-Argo agent at ${host}:${port}. Is the agent service running on the phone and the network reachable?`);
    directAgent = { host, port };
    currentSerial = `agent:${host}:${port}`;
    await agent.bind(currentSerial).catch(() => {});
    audit.add(null, 'device', `Agent-only connect ${host}:${port}`, true);
    return { current: currentSerial, device: { host, port }, info };
  });

  ipcMain.handle('devices:disconnectAgent', async () => {
    directAgent = null;
    if (currentSerial && String(currentSerial).startsWith('agent:')) currentSerial = null;
    return { current: currentSerial };
  });

  ipcMain.handle('devices:disconnect', async (_e, { address }) => {
    const args = address ? ['disconnect', String(address).trim()] : ['disconnect'];
    return run(null, args, { timeout: 20000 });
  });

  ipcMain.handle('devices:pair', async (_e, { address, code }) => {
    const target = String(address || '').trim();
    if (!target || !code) throw new Error('Pair address and pairing code are required');
    const out = await run(null, ['pair', target, String(code).trim()], { timeout: 30000 });
    audit.add(null, 'device', `ADB pair ${target}`, /Successfully paired/i.test(out.stdout + out.stderr));
    return out;
  });

  ipcMain.handle('devices:enableWifi', async () => {
    const serial = requireSerial();
    const ip = await deviceIp(serial);
    if (!ip) throw new Error('Device has no Wi-Fi IP address. Connect the phone to Wi-Fi first.');
    const tcp = await run(serial, ['tcpip', '5555'], { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 1200));
    const conn = await run(null, ['connect', `${ip}:5555`], { timeout: 20000 });
    audit.add(serial, 'device', `Enabled Wi-Fi ADB at ${ip}:5555`);
    return { ip, port: 5555, tcpip: tcp.stdout + tcp.stderr, connect: conn.stdout + conn.stderr };
  });

  ipcMain.handle('devices:useUsb', async () => {
    const serial = requireSerial();
    return run(serial, ['usb'], { timeout: 15000 });
  });

  // ---- mirror ----
  ipcMain.handle('mirror:start', async () => {
    const serial = requireSerial();
    stopMirror();
    mirrorSize = await screenSize(serial);
    mirror = new Mirror(
      serial,
      (frame) => {
        mirrorSize = { width: frame.deviceWidth, height: frame.deviceHeight };
        if (win && !win.isDestroyed()) win.webContents.send('mirror:frame', frame);
      },
      (msg) => { if (win && !win.isDestroyed()) win.webContents.send('mirror:error', msg); }
    );
    mirror.onStats = (stats) => { if (win && !win.isDestroyed()) win.webContents.send('mirror:stats', stats); };
    await mirror.start();
    return { width: mirrorSize.width, height: mirrorSize.height };
  });

  ipcMain.handle('mirror:stop', async () => { stopMirror(); return true; });

  ipcMain.handle('mirror:setQuality', async (_e, { intervalMs, maxWidth }) => {
    if (mirror) {
      if (intervalMs) mirror.intervalMs = Math.max(80, Number(intervalMs));
      if (maxWidth) mirror.maxWidth = Math.max(240, Math.min(1080, Number(maxWidth)));
    }
    return true;
  });

  // ---- input (normalized coords 0..1) ----
  ipcMain.handle('input:tap', async (_e, { x, y }) => {
    const s = requireSerial();
    const px = Math.round(Math.min(1, Math.max(0, x)) * (mirrorSize.width - 1));
    const py = Math.round(Math.min(1, Math.max(0, y)) * (mirrorSize.height - 1));
    await shell(s, `input tap ${px} ${py}`);
    return { px, py };
  });

  ipcMain.handle('input:swipe', async (_e, { x1, y1, x2, y2, duration }) => {
    const s = requireSerial();
    const W = mirrorSize.width - 1;
    const H = mirrorSize.height - 1;
    const c = (v, max) => Math.round(Math.min(1, Math.max(0, v)) * max);
    const dur = Math.max(60, Math.min(3000, Math.round(duration || 250)));
    await shell(s, `input swipe ${c(x1, W)} ${c(y1, H)} ${c(x2, W)} ${c(y2, H)} ${dur}`);
    return true;
  });

  ipcMain.handle('input:text', async (_e, { text }) => {
    const s = requireSerial();
    if (!text) return true;
    await shell(s, `input text ${escapeInputText(text)}`);
    return true;
  });

  ipcMain.handle('input:key', async (_e, { key }) => {
    const s = requireSerial();
    const code = KEYCODES[String(key).toLowerCase()];
    if (!code) throw new Error(`Unknown key: ${key}`);
    await shell(s, `input keyevent ${code}`);
    return true;
  });

  ipcMain.handle('input:keycode', async (_e, { code }) => {
    const s = requireSerial();
    await shell(s, `input keyevent ${Number(code) || 0}`);
    return true;
  });

  // ---- tracking ----
  ipcMain.handle('track:snapshot', async () => {
    const s = requireSerial();
    const snap = /^agent:/.test(s) ? await agentSnapshot(s) : await device.snapshot(s);
    if (!snap) throw new Error('Agent is not responding');
    if (!/^agent:/.test(s)) {
      const p = await agent.ping(s);
      snap.agent = p && p.ok ? p : null;
    }
    if (snap.agent) {
      const loc = await agent.location(s);
      if (loc && loc.ok) {
        snap.location = {
          lat: loc.lat, lon: loc.lon, accuracy: loc.accuracy,
          provider: loc.provider, ageMs: loc.ageMs, source: 'Companion Agent (device GPS/network)',
        };
        await geofence.evaluate(s, snap.location, {
          agent, audit, notify: true,
          onEvent: (ev) => { if (win && !win.isDestroyed()) win.webContents.send('geofence:event', ev); },
        }).catch(() => {});
      } else if (loc) {
        snap.locationError = loc.error;
      }
    }
    // Every manual snapshot also feeds the 24h history (rate-limited inside telemetry).
    if (snap.battery && snap.battery.level != null) {
      telemetry.recordSample(s, snap);
      if (snap.location) telemetry.recordLocation(s, snap.location);
    }
    return snap;
  });

  // ---- companion agent ----
  ipcMain.handle('agent:status', async () => {
    const serial = currentSerial;
    if (!serial) return { online: false, info: null };
    const info = await agent.ping(serial);
    return { online: !!(info && info.ok), info: info && info.ok ? info : null };
  });

  ipcMain.handle('agent:launch', async () => {
    return agent.launch(requireSerial());
  });

  ipcMain.handle('agent:setup', async () => {
    const serial = requireSerial();
    let apk = path.join(__dirname, 'companion', 'DArgoAgent.apk');
    if (!fs.existsSync(apk)) apk = path.join(__dirname, 'companion', 'AndroidCommanderAgent.apk');
    if (!fs.existsSync(apk)) {
      const res = await dialog.showOpenDialog(win, {
        title: 'Select D-Argo Agent APK',
        filters: [{ name: 'Android package', extensions: ['apk'] }],
        properties: ['openFile'],
      });
      if (res.canceled || !res.filePaths[0]) return { canceled: true };
      apk = res.filePaths[0];
    }
    const out = await agent.setup(serial, apk);
    return { canceled: false, ...out };
  });

  // ---- apps ----
  ipcMain.handle('apps:list', async () => device.listApps(requireSerial()));

  ipcMain.handle('apps:install', async () => {
    const s = requireSerial();
    const res = await dialog.showOpenDialog(win, {
      title: 'Select APK to install',
      filters: [{ name: 'Android package', extensions: ['apk', 'apks', 'xapk'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const out = await run(s, ['install', '-r', '-d', res.filePaths[0]], { timeout: 180000 });
    audit.add(s, 'apps', `Installed APK ${path.basename(res.filePaths[0])}`, out.code === 0);
    return { canceled: false, output: out.stdout + out.stderr, code: out.code };
  });

  ipcMain.handle('apps:uninstall', async (_e, { pkg }) => {
    const s = requireSerial();
    const out = await run(s, ['uninstall', pkg], { timeout: 60000 });
    audit.add(s, 'apps', `Uninstalled ${pkg}`, out.code === 0);
    return { output: out.stdout + out.stderr, code: out.code };
  });

  ipcMain.handle('apps:pullApk', async (_e, { pkg }) => {
    const s = requireSerial();
    const safePkg = String(pkg || '').trim();
    if (!/^[a-zA-Z0-9_.]+$/.test(safePkg)) throw new Error('Invalid package name');
    const out = await shell(s, `pm path ${safePkg}`);
    const m = out.match(/package:(\S+)/);
    if (!m) throw new Error(`APK path not found for ${safePkg}`);
    const res = await dialog.showSaveDialog(win, {
      title: 'Save APK from device',
      defaultPath: path.join(app.getPath('downloads'), `${safePkg}.apk`),
      filters: [{ name: 'Android package', extensions: ['apk'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const pull = await run(s, ['pull', m[1], res.filePath], { timeout: 120000 });
    audit.add(s, 'files', `Pulled APK ${safePkg} → ${res.filePath}`, pull.code === 0);
    return { canceled: false, savedTo: res.filePath, output: pull.stdout + pull.stderr, code: pull.code };
  });

  ipcMain.handle('apps:launch', async (_e, { pkg }) => {
    const s = requireSerial();
    const out = await shell(s, `monkey -p ${pkg} -c android.intent.category.LAUNCHER 1 2>&1`);
    return out;
  });

  ipcMain.handle('apps:forceStop', async (_e, { pkg }) => {
    const s = requireSerial();
    const out = await shell(s, `am force-stop ${pkg}`);
    audit.add(s, 'apps', `Force-stopped ${pkg}`);
    return out;
  });

  ipcMain.handle('apps:clear', async (_e, { pkg }) => {
    const s = requireSerial();
    const out = await shell(s, `pm clear ${pkg}`);
    audit.add(s, 'apps', `Cleared app data ${pkg}`, /Success/i.test(out));
    return out;
  });

  ipcMain.handle('apps:details', async (_e, { pkg }) => {
    const s = requireSerial();
    const out = await shell(s, `dumpsys package ${pkg} | grep -E "versionName|versionCode|firstInstallTime|lastUpdateTime|minSdk|targetSdk|dataDir" | head -12`);
    return out;
  });

  // ---- files ----
  ipcMain.handle('files:list', async (_e, { dir }) => device.listFiles(requireSerial(), dir || '/sdcard'));

  ipcMain.handle('files:pull', async (_e, { remote }) => {
    const s = requireSerial();
    const name = String(remote).split('/').filter(Boolean).pop() || 'download';
    const res = await dialog.showSaveDialog(win, { title: 'Save file from device', defaultPath: path.join(app.getPath('downloads'), name) });
    if (res.canceled || !res.filePath) return { canceled: true };
    const out = await run(s, ['pull', remote, res.filePath], { timeout: 600000 });
    audit.add(s, 'files', `Pulled ${remote}`, out.code === 0);
    return { canceled: false, savedTo: res.filePath, output: out.stdout + out.stderr, code: out.code };
  });

  ipcMain.handle('files:push', async (_e, { remoteDir }) => {
    const s = requireSerial();
    const res = await dialog.showOpenDialog(win, { title: 'Choose file(s) to push to device', properties: ['openFile', 'multiSelections'] });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const results = [];
    for (const local of res.filePaths) {
      const base = path.basename(local);
      const target = `${String(remoteDir || '/sdcard').replace(/\/+$/, '')}/${base}`;
      const out = await run(s, ['push', local, target], { timeout: 600000 });
      results.push({ local, target, output: out.stdout + out.stderr, code: out.code });
    }
    audit.add(s, 'files', `Pushed ${results.length} file(s) → ${remoteDir || '/sdcard'}`, results.every((r) => r.code === 0));
    return { canceled: false, results };
  });

  ipcMain.handle('files:mkdir', async (_e, { remote }) => {
    const s = requireSerial();
    const out = await shell(s, `mkdir -p "${String(remote).replace(/"/g, '')}" 2>&1`);
    audit.add(s, 'files', `Created folder ${remote}`);
    return out;
  });

  ipcMain.handle('files:delete', async (_e, { remote }) => {
    const s = requireSerial();
    if (!remote || remote === '/sdcard' || remote === '/sdcard/') throw new Error('Refusing to delete that path');
    const res = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0,
      title: 'Delete on device', message: `Delete ${remote} from the device?`, detail: 'This cannot be undone.',
    });
    if (res.response !== 1) return { canceled: true };
    const out = await shell(s, `rm -rf "${String(remote).replace(/"/g, '')}" 2>&1`);
    audit.add(s, 'files', `Deleted ${remote}`);
    return { canceled: false, output: out };
  });

  ipcMain.handle('files:readText', async (_e, { remote }) => {
    const s = requireSerial();
    const safe = String(remote || '');
    if (!safe.startsWith('/')) throw new Error('Absolute path required');
    const out = await run(s, ['exec-out', 'cat', safe], { buffer: true, timeout: 25000 });
    const buf = Buffer.isBuffer(out.stdout) ? out.stdout : Buffer.from(out.stdout || '');
    if (!buf.length && out.code !== 0) throw new Error(String(out.stderr || '').trim() || 'Could not read file');
    if (buf.length > 512 * 1024) throw new Error('File is larger than 512 KB — download it with Pull instead.');
    if (buf.includes(0)) throw new Error('Binary file — cannot edit as text.');
    return { text: buf.toString('utf8'), size: buf.length };
  });

  ipcMain.handle('files:writeText', async (_e, { remote, text }) => {
    const s = requireSerial();
    const safe = String(remote || '');
    if (!safe.startsWith('/')) throw new Error('Absolute path required');
    const tmp = path.join(app.getPath('temp'), `ac-edit-${Date.now()}.txt`);
    fs.writeFileSync(tmp, String(text ?? ''), 'utf8');
    try {
      const out = await run(s, ['push', tmp, safe], { timeout: 30000 });
      audit.add(s, 'files', `Edited text file ${safe}`, out.code === 0);
      return { output: out.stdout + out.stderr, code: out.code };
    } finally {
      try { fs.unlinkSync(tmp); } catch (_) {}
    }
  });

  // ---- notifications ----
  ipcMain.handle('notifications:list', async () => {
    const s = requireSerial();
    const p = await agent.ping(s);
    if (p && p.ok) {
      const list = await agent.notifications(s);
      if (Array.isArray(list)) return { source: 'agent', items: list };
    }
    const items = await device.listNotifications(s);
    return { source: 'dumpsys', items };
  });

  // ---- shell / logcat ----
  ipcMain.handle('shell:exec', async (_e, { cmd }) => {
    const s = requireSerial();
    const out = await shell(s, cmd, { timeout: 60000 });
    return out;
  });

  ipcMain.handle('logcat:dump', async (_e, { lines: n, filter }) => {
    const s = requireSerial();
    const count = Math.max(10, Math.min(2000, Number(n) || 200));
    const f = String(filter || '').trim();
    return shell(s, `logcat -d -t ${count} ${f} 2>&1`, { timeout: 30000 });
  });

  ipcMain.handle('logcat:start', async () => {
    const s = requireSerial();
    stopLogcat();
    const proc = spawn(findAdb(), ['-s', s, 'logcat', '-T', '60'], { windowsHide: true });
    logcatProc = proc;
    let buf = '';
    const send = (line) => { if (win && !win.isDestroyed()) win.webContents.send('logcat:line', line); };
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        send(buf.slice(0, idx).replace(/\r$/, ''));
        buf = buf.slice(idx + 1);
      }
    });
    proc.stderr.on('data', (chunk) => {
      const t = chunk.toString('utf8').trim();
      if (t) send(`[stderr] ${t}`);
    });
    proc.on('exit', (code) => {
      if (logcatProc === proc) logcatProc = null;
      if (win && !win.isDestroyed()) win.webContents.send('logcat:exit', code);
    });
    return true;
  });

  ipcMain.handle('logcat:stop', async () => { stopLogcat(); return true; });

  // ---- tools ----
  ipcMain.handle('tools:screenshot', async () => {
    const s = requireSerial();
    const res = await dialog.showSaveDialog(win, {
      title: 'Save screenshot',
      defaultPath: path.join(app.getPath('pictures'), `screenshot-${Date.now()}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const { stdout } = await adb(['-s', s, 'exec-out', 'screencap', '-p'], { buffer: true, timeout: 20000 });
    fs.writeFileSync(res.filePath, stdout);
    audit.add(s, 'tools', `Screenshot saved → ${res.filePath}`);
    return { canceled: false, savedTo: res.filePath, bytes: stdout.length };
  });

  ipcMain.handle('tools:reboot', async (_e, { mode }) => {
    const s = requireSerial();
    const res = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Cancel', 'Reboot'], defaultId: 0, cancelId: 0,
      title: 'Reboot device', message: mode === 'recovery' ? 'Reboot into recovery?' : mode === 'bootloader' ? 'Reboot into bootloader?' : 'Reboot the device?',
    });
    if (res.response !== 1) return { canceled: true };
    const args = ['reboot'];
    if (mode && mode !== 'normal') args.push(mode);
    await run(s, args, { timeout: 15000 });
    audit.add(s, 'tools', `Reboot (${mode || 'normal'})`);
    return { canceled: false };
  });

  // ---- device controls (Argo-inspired) ----
  ipcMain.handle('controls:get', async () => device.readControls(requireSerial()));

  ipcMain.handle('controls:set', async (_e, { key, value }) => {
    const s = requireSerial();
    const result = await device.applyControl(s, key, value);
    audit.add(s, 'controls', `${key} → ${JSON.stringify(value)}`, true);
    return result;
  });

  // ---- telemetry history (battery curve + GPS trail) ----
  ipcMain.handle('history:get', async () => {
    if (!currentSerial) return { samples: [], locations: [] };
    return telemetry.get(currentSerial, 24);
  });

  ipcMain.handle('history:clear', async () => {
    if (currentSerial) telemetry.clear(currentSerial);
    return true;
  });

  // ---- smart automations ----
  ipcMain.handle('automations:list', async () => automations.list());

  ipcMain.handle('automations:meta', async () => ({
    conditions: Object.fromEntries(Object.entries(automations.CONDITIONS).map(([k, v]) => [k, { label: v.label, unit: v.unit, value: v.value, def: v.def }])),
    actions: Object.fromEntries(Object.entries(automations.ACTIONS).map(([k, v]) => [k, { label: v.label, value: v.value, def: v.def }])),
  }));

  ipcMain.handle('automations:save', async (_e, { rule }) => {
    const saved = automations.upsert(rule);
    audit.add(null, 'automation', `Saved rule "${saved.name}"`);
    return saved;
  });

  ipcMain.handle('automations:delete', async (_e, { id }) => {
    automations.remove(id);
    return true;
  });

  ipcMain.handle('automations:toggle', async (_e, { id, enabled }) => automations.toggle(id, enabled));

  ipcMain.handle('automations:run', async (_e, { id }) => {
    const s = requireSerial();
    const rule = automations.list().find((r) => r.id === id);
    if (!rule) throw new Error('Rule not found');
    const snap = await device.snapshot(s);
    automations.touch(id);
    return runAutomationAction(s, rule, snap);
  });

  // ---- command audit log ----
  ipcMain.handle('audit:list', async () => audit.list());
  ipcMain.handle('audit:clear', async () => { audit.clear(); return true; });

  // ---- LAN scanner & helpers ----
  ipcMain.handle('network:info', async () => lan.localInterfaces());
  ipcMain.handle('network:scan', async () => {
    const result = await lan.scan();
    audit.add(null, 'network', `LAN scan on ${result.interface.ip} — ${result.hosts.length} host(s) responded`);
    return result;
  });
  ipcMain.handle('network:ping', async (_e, { ip }) => lan.pingDetailed(ip));
  ipcMain.handle('network:ports', async () => lan.PORT_LABELS);

  // ---- D-Argo: files rename ----
  ipcMain.handle('files:rename', async (_e, { remote, newName }) => {
    const s = requireSerial();
    const src = String(remote || '');
    const name = String(newName || '').trim();
    if (!src.startsWith('/')) throw new Error('Absolute path required');
    if (!name || /[\\/]/.test(name) || name === '.' || name === '..') throw new Error('Enter a plain file or folder name');
    const dir = src.slice(0, src.lastIndexOf('/')) || '/';
    const dest = `${dir.replace(/\/+$/, '')}/${name}`;
    if (dest === src) return { ok: true, path: dest };
    const out = await shell(s, `mv "${src.replace(/"/g, '')}" "${dest.replace(/"/g, '')}" 2>&1`, { timeout: 30000 });
    const ok = !/No such|Permission denied|failed/i.test(out || '');
    audit.add(s, 'files', `Renamed ${src} → ${name}`, ok);
    if (!ok) throw new Error((out || '').trim() || 'Rename failed');
    return { ok: true, path: dest, output: out };
  });

  // ---- D-Argo: captures (photos, videos, voice, screen recordings) ----
  ipcMain.handle('captures:list', async () => listCaptures());
  ipcMain.handle('captures:delete', async (_e, { id }) => {
    const name = path.basename(String(id || ''));
    const file = path.join(capturesDir(), name);
    if (!name || !fs.existsSync(file)) throw new Error('Capture not found');
    fs.unlinkSync(file);
    return true;
  });
  ipcMain.handle('captures:read', async (_e, { id }) => {
    const name = path.basename(String(id || ''));
    const file = path.join(capturesDir(), name);
    if (!name || !fs.existsSync(file)) throw new Error('Capture not found');
    const size = fs.statSync(file).size;
    if (size > 60 * 1024 * 1024) throw new Error('Capture is larger than 60 MB — open it from the captures folder instead.');
    const mime = captureMime(name);
    const dataUrl = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
    return { id: name, name, mime, size, dataUrl };
  });
  ipcMain.handle('captures:openFolder', async () => { await electronShell.openPath(capturesDir()); return true; });

  // ---- D-Argo: camera viewfinder / photo / video / torch / zoom ----
  ipcMain.handle('camera:list', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/camera/list', null, 6000);
    if (!r) throw new Error('No response from agent camera endpoint');
    if (!r.ok) throw new Error(r.error || 'Camera list failed');
    return r;
  });
  ipcMain.handle('camera:open', async (_e, { lens }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/camera/open', { lens: lens || 'back' }, 12000);
    if (!r) throw new Error('Camera open timed out');
    if (!r.ok) throw new Error(r.error || 'Camera open failed');
    return r;
  });
  ipcMain.handle('camera:close', async () => {
    if (!currentSerial) return { ok: true };
    return (await agent.call(currentSerial, '/camera/close', null, 6000)) || { ok: true };
  });
  ipcMain.handle('camera:frame', async () => {
    if (!currentSerial) return null;
    const buf = await agent.binary(currentSerial, '/camera/frame', null, 4000);
    if (!buf) return null;
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  });
  ipcMain.handle('camera:photo', async (_e, { lens, save = true }) => {
    const { serial } = await requireAgent();
    const buf = await agent.binary(serial, '/camera/photo', { lens: lens || '' }, 12000);
    if (!buf) throw new Error('Photo capture failed — is the camera busy or permission missing?');
    let cap = null;
    if (save) {
      cap = saveCaptureBuffer(buf, 'photo', 'jpg');
      audit.add(serial, 'capture', `Camera photo saved → ${cap.name}`, true);
    }
    return { ...(cap || { name: 'photo.jpg', size: buf.length }), dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`, capture: cap };
  });
  ipcMain.handle('camera:torch', async (_e, { on }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/camera/torch', { on: !!on }, 5000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Torch request failed');
    return r;
  });
  ipcMain.handle('camera:zoom', async (_e, { percent }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/camera/zoom', { percent: Math.round(Number(percent) || 100) }, 5000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Zoom request failed');
    return r;
  });
  ipcMain.handle('camera:videoStart', async (_e, { lens }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/camera/record/start', { lens: lens || '' }, 15000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Video recording could not start');
    audit.add(serial, 'capture', `Camera video recording started (${r.file || 'mp4'})`, true);
    return r;
  });
  ipcMain.handle('camera:videoStop', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/camera/record/stop', null, 9000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Video stop failed');
    if (!r.path) throw new Error('Agent did not return the recording path');
    let cap = null;
    try { cap = await pullToCapture(serial, r.path, 'video'); } catch (e) { throw new Error(`Recording stopped but pull failed: ${e.message}`); }
    try { await shell(serial, `rm -f "${r.path}"`, { timeout: 6000 }); } catch (_) {}
    audit.add(serial, 'capture', `Camera video saved → ${cap.name}`, true);
    return cap;
  });

  // ---- D-Argo: voice recorder ----
  ipcMain.handle('recorder:voiceStart', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/recorder/voice/start', null, 8000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Voice recorder could not start');
    audit.add(serial, 'capture', 'Voice recording started', true);
    return r;
  });
  ipcMain.handle('recorder:voiceStop', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/recorder/voice/stop', null, 8000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Voice stop failed');
    if (!r.path) throw new Error('Agent did not return voice recording path');
    const cap = await pullToCapture(serial, r.path, 'voice');
    try { await shell(serial, `rm -f "${r.path}"`, { timeout: 6000 }); } catch (_) {}
    audit.add(serial, 'capture', `Voice recording saved → ${cap.name}`, true);
    return cap;
  });

  // ---- D-Argo: screen recorder ----
  ipcMain.handle('screen:start', async (_e, { seconds } = {}) => {
    const s = requireSerial();
    if (screenRec) throw new Error('Screen recording already running');
    const limit = Math.max(5, Math.min(300, Number(seconds) || 180));
    const file = `/sdcard/dargo-screen-${Date.now()}.mp4`;
    // screenrecord writes an empty file when the display is off, so wake the screen first.
    try { await shell(s, 'input keyevent 224', { timeout: 6000 }); } catch (_) {}
    await new Promise((r) => setTimeout(r, 350));
    const proc = spawn(findAdb(), ['-s', s, 'shell', 'screenrecord', '--time-limit', String(limit), file], { windowsHide: true });
    screenRec = { proc, file, serial: s, startedAt: Date.now(), limit };
    proc.on('exit', () => { /* stopped via UI or time limit */ });
    audit.add(s, 'capture', `Screen recording started (limit ${limit}s)`, true);
    return { ok: true, file, limit };
  });
  ipcMain.handle('screen:stop', async () => stopScreenRecord());
  ipcMain.handle('screen:status', async () => ({ running: !!screenRec, startedAt: screenRec ? screenRec.startedAt : null, limit: screenRec ? screenRec.limit : null }));

  // ---- D-Argo: walkie-talkie PCM bridge ----
  function ensureWalkie() {
    if (!walkie) {
      walkie = new Walkie(
        (type, payload) => {
          if (win && !win.isDestroyed()) win.webContents.send('walkie:status', { type, ...payload, stats: walkie.stats() });
        },
        (buf) => {
          if (win && !win.isDestroyed()) win.webContents.send('walkie:audio', buf.toString('base64'));
        }
      );
    }
    return walkie;
  }
  ipcMain.handle('walkie:start', async (_e, { serial } = {}) => {
    const s = serial || requireSerial();
    const w = ensureWalkie();
    return w.start(s, win);
  });
  ipcMain.handle('walkie:stop', async () => { if (walkie) walkie.stop(); return true; });
  ipcMain.handle('walkie:send', async (_e, { data } = {}) => {
    if (!walkie) return false;
    const buf = typeof data === 'string' ? Buffer.from(data, 'base64') : Buffer.from(data || []);
    return walkie.send(buf);
  });
  ipcMain.handle('walkie:stats', async () => (walkie ? walkie.stats() : { connected: false, txBytes: 0, rxBytes: 0 }));

  // ---- D-Argo: SMS ----
  ipcMain.handle('sms:list', async (_e, { limit } = {}) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/sms/list', { limit: limit || 200 }, 12000);
    if (!r) throw new Error('No response from agent SMS endpoint');
    if (!r.ok) throw new Error(r.error || 'Could not read SMS');
    return r.items || [];
  });
  ipcMain.handle('sms:send', async (_e, { to, text }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/sms/send', { to, text }, 10000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'SMS send failed');
    audit.add(serial, 'sms', `Sent SMS to ${to}`, true);
    return r;
  });
  ipcMain.handle('sms:read', async (_e, { ids, read }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/sms/read', { ids: Array.isArray(ids) ? ids.join(',') : String(ids || ''), read: read !== false }, 10000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'SMS update failed');
    if (!r.updated) throw new Error('Android only lets the default SMS app change read state — this phone blocked the update');
    return r;
  });
  ipcMain.handle('sms:delete', async (_e, { ids }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/sms/delete', { ids: Array.isArray(ids) ? ids.join(',') : String(ids || '') }, 10000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'SMS delete failed');
    if (!r.deleted) throw new Error('Android only lets the default SMS app delete messages — this phone blocked the delete');
    audit.add(serial, 'sms', `Deleted ${(Array.isArray(ids) ? ids.length : 1)} SMS message(s)`, true);
    return r;
  });
  ipcMain.handle('sms:export', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/sms/list', { limit: 500 }, 15000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not read SMS');
    const res = await dialog.showSaveDialog(win, {
      title: 'Export SMS backup (JSON)',
      defaultPath: path.join(app.getPath('documents'), `d-argo-sms-${Date.now()}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, JSON.stringify({ exportedAt: new Date().toISOString(), device: serial, count: (r.items || []).length, items: r.items || [] }, null, 2), 'utf8');
    audit.add(serial, 'sms', `Exported ${(r.items || []).length} SMS → ${res.filePath}`, true);
    return { canceled: false, savedTo: res.filePath, count: (r.items || []).length };
  });

  // ---- D-Argo: calls & contacts ----
  ipcMain.handle('comms:contacts', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/contacts', { limit: 500 }, 12000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not read contacts');
    return r.items || [];
  });
  ipcMain.handle('comms:calls', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/calls', { limit: 200 }, 12000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not read call log');
    return r.items || [];
  });
  ipcMain.handle('comms:exportContacts', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/contacts', { limit: 1000 }, 15000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not read contacts');
    const items = r.items || [];
    const vcf = items.map((c) => `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${String(c.name || c.number || '').replace(/[\r\n]/g, ' ')}\r\nTEL;TYPE=CELL:${String(c.number || '').replace(/[\r\n]/g, ' ')}\r\nEND:VCARD\r\n`).join('');
    const res = await dialog.showSaveDialog(win, {
      title: 'Export contacts (.vcf)',
      defaultPath: path.join(app.getPath('documents'), `d-argo-contacts-${Date.now()}.vcf`),
      filters: [{ name: 'vCard', extensions: ['vcf'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, vcf, 'utf8');
    audit.add(serial, 'comms', `Exported ${items.length} contacts → ${res.filePath}`, true);
    return { canceled: false, savedTo: res.filePath, count: items.length };
  });
  ipcMain.handle('comms:dial', async (_e, { number }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/call/dial', { number }, 10000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Dial failed');
    audit.add(serial, 'comms', `Dialed ${number}`, true);
    return r;
  });
  ipcMain.handle('comms:answer', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/call/answer', null, 8000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not answer call');
    audit.add(serial, 'comms', 'Answered incoming call', true);
    return r;
  });
  ipcMain.handle('comms:end', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/call/end', null, 8000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not end call');
    audit.add(serial, 'comms', 'Ended call', true);
    return r;
  });
  ipcMain.handle('comms:speaker', async (_e, { on }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/call/speaker', { on: !!on }, 6000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Speaker toggle failed');
    return r;
  });
  ipcMain.handle('comms:mute', async (_e, { on }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/call/mute', { on: !!on }, 6000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Mute toggle failed');
    return r;
  });

  // ---- D-Argo: notification inline reply ----
  ipcMain.handle('notifications:reply', async (_e, { key, text }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/notification/reply', { key, text }, 8000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Reply failed');
    audit.add(serial, 'notifications', `Replied to notification (${String(text || '').slice(0, 40)})`, true);
    return r;
  });

  // ---- D-Argo: gallery / media ----
  ipcMain.handle('media:list', async (_e, { kind, limit } = {}) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/media/list', { kind: kind || 'images', limit: limit || 80 }, 15000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not list media');
    return r.items || [];
  });
  ipcMain.handle('media:thumb', async (_e, { kind, id }) => {
    if (!currentSerial) return null;
    const buf = await agent.binary(currentSerial, '/media/thumb', { kind: kind || 'images', id }, 10000);
    if (!buf) return null;
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  });
  ipcMain.handle('media:pull', async (_e, { item }) => {
    const s = requireSerial();
    const it = item || {};
    if (!it.path) throw new Error('The device did not report a filesystem path for this item');
    const name = path.basename(it.path) || it.name || 'media';
    const res = await dialog.showSaveDialog(win, {
      title: 'Save media from device',
      defaultPath: path.join(app.getPath('downloads'), name),
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const out = await run(s, ['pull', it.path, res.filePath], { timeout: 300000 });
    const ok = out.code === 0;
    audit.add(s, 'gallery', `Pulled ${it.name || name} → ${res.filePath}`, ok);
    return { canceled: false, savedTo: res.filePath, output: out.stdout + out.stderr, code: out.code };
  });
  ipcMain.handle('media:delete', async (_e, { kind, id, path: mediaPath }) => {
    const { serial } = await requireAgent();
    let r = await agent.call(serial, '/media/delete', { kind: kind || 'images', id }, 10000);
    if (r && r.ok) { audit.add(serial, 'gallery', `Deleted media #${id}`, true); return r; }
    if (mediaPath) {
      const out = await shell(serial, `rm -f "${String(mediaPath).replace(/"/g, '')}" 2>&1`, { timeout: 15000 });
      if (!/No such|Permission denied|failed/i.test(out || '')) {
        audit.add(serial, 'gallery', `Deleted ${mediaPath}`, true);
        return { ok: true, via: 'adb' };
      }
    }
    throw new Error((r && r.error) || 'Delete failed');
  });

  // ---- D-Argo: location reverse geocode, geofences, lost-phone, unlock ----
  ipcMain.handle('geo:reverse', async (_e, { lat, lon }) => {
    const la = Number(lat), lo = Number(lon);
    if (!Number.isFinite(la) || !Number.isFinite(lo)) return { ok: false, error: 'invalid coordinates' };
    return reverseGeocode(la, lo);
  });
  ipcMain.handle('geo:geofences', async () => geofence.list(currentSerial));
  ipcMain.handle('geo:geofenceSave', async (_e, { fence }) => {
    const saved = geofence.upsert(fence || {});
    audit.add(currentSerial, 'geofence', `Saved zone "${saved.name}" (${saved.radius} m)`, true);
    return saved;
  });
  ipcMain.handle('geo:geofenceRemove', async (_e, { id }) => {
    geofence.remove(id);
    audit.add(currentSerial, 'geofence', `Removed zone ${id}`, true);
    return true;
  });

  ipcMain.handle('lost:activate', async () => {
    const s = requireSerial();
    const p = await agent.ping(s);
    if (!p || !p.ok) throw new Error('Companion Agent is offline — Lost-Phone mode needs the agent.');
    const actions = [];
    let capture = null;
    // Front camera snapshot
    try {
      const buf = await agent.binary(s, '/camera/photo', { lens: 'front' }, 12000);
      if (buf) {
        capture = saveCaptureBuffer(buf, 'lost-front', 'jpg');
        actions.push('front camera photo saved');
      }
    } catch (_) {}
    try { await agent.call(s, '/camera/close', null, 5000); } catch (_) {}
    // Lock the screen
    try {
      const r = await agent.call(s, '/a11y/global', { action: 'lock' }, 5000);
      if (r && r.ok) actions.push('screen locked');
      else {
        const m = await agent.call(s, '/mdm/lock', null, 5000);
        if (m && m.ok) actions.push('screen locked');
        else { await shell(s, 'input keyevent 223'); actions.push('sleep key sent'); }
      }
    } catch (_) { try { await shell(s, 'input keyevent 223'); } catch (_) {} }
    // Siren
    try {
      const r = await agent.call(s, '/alarm/start', null, 6000);
      actions.push(r && r.ok ? 'siren ON' : 'siren failed');
    } catch (_) { actions.push('siren failed'); }
    // Fast location polling
    if (lostMode.timer) clearInterval(lostMode.timer);
    lostMode = { active: true, serial: s, timer: null };
    lostMode.timer = setInterval(async () => {
      try {
        const loc = await agent.location(s);
        if (loc && loc.ok) {
          const l = { lat: loc.lat, lon: loc.lon, accuracy: loc.accuracy, provider: loc.provider, ageMs: loc.ageMs };
          telemetry.recordLocation(s, l);
          await geofence.evaluate(s, l, { agent, audit, notify: true }).catch(() => {});
          if (win && !win.isDestroyed()) win.webContents.send('lost:location', l);
        }
      } catch (_) {}
    }, 1000);
    audit.add(s, 'lostmode', `Lost-Phone mode activated (${actions.join(', ')})`, true);
    return { ok: true, actions, capture };
  });
  ipcMain.handle('lost:deactivate', async () => {
    const s = lostMode.serial || currentSerial;
    if (lostMode.timer) { clearInterval(lostMode.timer); lostMode.timer = null; }
    lostMode.active = false;
    if (s) {
      try { await agent.call(s, '/alarm/stop', null, 6000); } catch (_) {}
      audit.add(s, 'lostmode', 'Lost-Phone mode deactivated', true);
    }
    return { ok: true };
  });
  ipcMain.handle('lost:status', async () => ({ active: lostMode.active, serial: lostMode.serial }));

  ipcMain.handle('unlock:get', async () => {
    const db = unlockStore();
    return currentSerial ? (db[currentSerial] || null) : null;
  });
  ipcMain.handle('unlock:save', async (_e, { type, value }) => {
    const s = requireSerial();
    const db = unlockStore();
    const t = type === 'pattern' ? 'pattern' : 'pin';
    const v = t === 'pattern' ? String(value || '').replace(/[^1-9]/g, '') : String(value || '').replace(/\D/g, '');
    if (!v) throw new Error(t === 'pattern' ? 'Pattern must use digits 1–9' : 'PIN must be digits');
    db[s] = { type: t, value: v, updatedAt: Date.now() };
    store.writeJson('unlock.json', db);
    audit.add(s, 'unlock', `Saved remote ${t} for this device`, true);
    return db[s];
  });
  ipcMain.handle('unlock:clear', async () => {
    const s = requireSerial();
    const db = unlockStore();
    delete db[s];
    store.writeJson('unlock.json', db);
    return true;
  });
  ipcMain.handle('unlock:run', async () => {
    const s = requireSerial();
    const db = unlockStore();
    const entry = db[s];
    try {
      const r = await runUnlock(s, entry);
      audit.add(s, 'unlock', `Remote unlock via ${r.method} succeeded`, true);
      return r;
    } catch (e) {
      audit.add(s, 'unlock', `Remote unlock failed: ${e.message || e}`, false);
      throw e;
    }
  });

  // ---- D-Argo: accessibility UI tree & gestures ----
  ipcMain.handle('a11y:tree', async () => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/a11y/tree', null, 10000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not read UI tree');
    return r;
  });
  ipcMain.handle('a11y:tap', async (_e, { index }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/a11y/tap', { index }, 8000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Tap failed');
    audit.add(serial, 'gesture', `Tapped UI node #${index}`, true);
    return r;
  });
  ipcMain.handle('a11y:gesture', async (_e, { points, duration }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/a11y/gesture', { points, duration: duration || 0 }, 8000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Gesture failed');
    return r;
  });
  ipcMain.handle('a11y:global', async (_e, { action }) => {
    const { serial } = await requireAgent();
    const r = await agent.call(serial, '/a11y/global', { action }, 8000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Global action failed');
    return r;
  });

  // ---- D-Argo: storage analyzer, backups, memory boost, fleet broadcast ----
  ipcMain.handle('storage:analyze', async () => {
    const s = requireSerial();
    const topRaw = await shell(s, 'du -sk /sdcard/* 2>/dev/null | sort -rn | head -18', { timeout: 60000 });
    const bigRaw = await shell(s, 'du -ak /sdcard/ 2>/dev/null | sort -rn | head -80', { timeout: 120000 });
    const parse = (raw) => String(raw || '').split(/\r?\n/).map((line) => {
      const m = line.match(/^\s*(\d+)\s+(.+)$/);
      return m ? { kb: Number(m[1]), bytes: Number(m[1]) * 1024, path: m[2].trim() } : null;
    }).filter(Boolean);
    const categories = parse(topRaw);
    const topLevel = new Set(categories.map((c) => c.path));
    const largest = parse(bigRaw).filter((x) => !topLevel.has(x.path) && x.path !== '/sdcard/').slice(0, 24);
    audit.add(s, 'storage', `Storage analysis: ${categories.length} top-level folders scanned`, true);
    return { categories, largest };
  });
  ipcMain.handle('backup:pull', async (_e, { remote } = {}) => {
    const s = requireSerial();
    const src = String(remote || '/sdcard/DCIM').trim();
    if (!src.startsWith('/')) throw new Error('Absolute device path required');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const destDir = path.join(app.getPath('documents'), 'D-Argo Backups', `backup-${stamp}`);
    fs.mkdirSync(destDir, { recursive: true });
    const out = await run(s, ['pull', src, destDir], { timeout: 30 * 60 * 1000 });
    const ok = out.code === 0;
    audit.add(s, 'backup', `Backup pull ${src} → ${destDir}`, ok);
    return { ok, destDir, source: src, output: (out.stdout + out.stderr).trim() };
  });
  ipcMain.handle('backup:openFolder', async (_e, { dir } = {}) => {
    const target = dir && String(dir).startsWith(app.getPath('documents')) ? String(dir) : path.join(app.getPath('documents'), 'D-Argo Backups');
    fs.mkdirSync(target, { recursive: true });
    await electronShell.openPath(target);
    return true;
  });
  ipcMain.handle('tools:boost', async () => {
    const s = requireSerial();
    const beforeRaw = await shell(s, 'cat /proc/meminfo | head -3', { timeout: 10000 });
    const out = await shell(s, 'am kill-all; sync', { timeout: 30000 });
    await new Promise((r) => setTimeout(r, 800));
    const afterRaw = await shell(s, 'cat /proc/meminfo | head -3', { timeout: 10000 });
    const before = memInfo(beforeRaw);
    const after = memInfo(afterRaw);
    audit.add(s, 'tools', `Memory boost: freed ${Math.max(0, (after.available || 0) - (before.available || 0))} bytes`, true);
    return { before, after, output: (out || '').trim() };
  });
  ipcMain.handle('broadcast:run', async (_e, { type, value, serials }) => broadcastAction({ type, value, serials }));

  // ---- D-Argo: agent extras (volume, clipboard, alarm, vibrate, MDM) ----
  async function agentExtras(serial, path, params, timeout = 7000) {
    const s = serial || requireSerial();
    const r = await agent.call(s, path, params || null, timeout);
    if (!r) throw new Error(`Agent did not answer ${path} — is the D-Argo Agent running on the phone?`);
    if (r.ok === false) throw new Error(r.error || `${path} failed`);
    return r;
  }
  ipcMain.handle('volume:get', async () => agentExtras(currentSerial, '/volume/get', null, 6000));
  ipcMain.handle('volume:set', async (_e, { stream, percent }) => {
    const s = requireSerial();
    const r = await agentExtras(s, '/volume/set', { stream: stream || 'music', percent: Math.round(Number(percent) || 0) }, 6000);
    audit.add(s, 'audio', `Volume ${stream} → ${percent}%`, true);
    return r;
  });
  ipcMain.handle('clipboard:get', async () => {
    const s = requireSerial();
    try {
      return await agentExtras(s, '/clipboard/get', null, 7000);
    } catch (e) {
      if (!/clipboard empty/i.test(e.message || '')) throw e;
      // Android 10+ only lets the focused app read the clipboard. Briefly bring the
      // agent's activity to the front, read it, then return to the previous app.
      let prev = '';
      try { prev = await shell(s, 'dumpsys activity activities | grep -m1 topResumedActivity', { timeout: 6000 }); } catch (_) {}
      try { await shell(s, 'am start -n com.pramod.androidcommander.agent/.MainActivity', { timeout: 8000 }); } catch (_) {}
      await new Promise((r) => setTimeout(r, 900));
      let r = null;
      try { r = await agentExtras(s, '/clipboard/get', null, 7000); } catch (_) {}
      const m = String(prev || '').match(/ ([a-zA-Z0-9_.]+\/[a-zA-Z0-9_.$]+)/);
      if (m && !/androidcommander/.test(m[1])) { try { await shell(s, `am start -n ${m[1]}`, { timeout: 8000 }); } catch (_) {} }
      if (r) return r;
      throw new Error('Phone clipboard is empty (or the screen is locked — Android only lets the foreground app read it)');
    }
  });
  ipcMain.handle('clipboard:set', async (_e, { text }) => {
    const s = requireSerial();
    const r = await agentExtras(s, '/clipboard/set', { text: text == null ? '' : String(text) }, 7000);
    audit.add(s, 'clipboard', 'Pushed text to phone clipboard', true);
    return r;
  });
  ipcMain.handle('alarm:start', async () => {
    const s = requireSerial();
    const r = await agentExtras(s, '/alarm/start', null, 6000);
    audit.add(s, 'audio', 'Alarm siren started', true);
    return r;
  });
  ipcMain.handle('alarm:stop', async () => agentExtras(requireSerial(), '/alarm/stop', null, 6000));
  ipcMain.handle('vibrate', async (_e, { ms } = {}) => {
    const s = requireSerial();
    const r = await agentExtras(s, '/vibrate', { ms: Math.max(50, Math.min(10000, Number(ms) || 600)) }, 6000);
    audit.add(s, 'device', 'Vibrated phone', true);
    return r;
  });
  ipcMain.handle('mdm:status', async () => agentExtras(requireSerial(), '/mdm/status', null, 6000));
  ipcMain.handle('mdm:camera', async (_e, { disabled }) => {
    const s = requireSerial();
    const r = await agentExtras(s, '/mdm/camera', { disabled: !!disabled }, 6000);
    audit.add(s, 'mdm', `Camera ${disabled ? 'disabled' : 'enabled'} via MDM`, true);
    return r;
  });
  ipcMain.handle('mdm:hide', async (_e, { pkg, hidden }) => {
    const s = requireSerial();
    const r = await agentExtras(s, '/mdm/hide', { pkg: String(pkg || '').trim(), hidden: hidden !== false }, 6000);
    audit.add(s, 'mdm', `${hidden !== false ? 'Hid' : 'Unhid'} app ${pkg}`, true);
    return r;
  });
  ipcMain.handle('mdm:lock', async () => {
    const s = requireSerial();
    const r = await agentExtras(s, '/mdm/lock', null, 6000);
    audit.add(s, 'mdm', 'Locked device via MDM', true);
    return r;
  });
  ipcMain.handle('mdm:reboot', async () => {
    const s = requireSerial();
    const r = await agentExtras(s, '/mdm/reboot', null, 6000);
    audit.add(s, 'mdm', 'Reboot requested via MDM', true);
    return r;
  });

  ipcMain.handle('open:external', async (_e, { url }) => {
    const target = String(url || '');
    if (!/^https?:\/\//i.test(target)) throw new Error('Only http/https URLs can be opened');
    await electronShell.openExternal(target);
    return true;
  });
}

// ------------------------------------------------------------- lifecycle ---

app.whenReady().then(() => {
  // D-Argo needs the PC microphone (walkie-talkie) and clipboard access inside its own window.
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(['media', 'audioCapture', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => ['media', 'audioCapture', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission));
  } catch (_) {}
  registerIpc();
  createWindow();
  // Argo-inspired background engine: telemetry sampling + automation rules (every 15s)
  engineTimer = setInterval(() => { engineTick().catch(() => {}); }, 15000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { stopMirror(); stopLogcat(); if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => {
  stopMirror();
  stopLogcat();
  if (walkie) { try { walkie.stop(); } catch (_) {} walkie = null; }
  if (lostMode.timer) { clearInterval(lostMode.timer); lostMode.timer = null; }
  if (engineTimer) { clearInterval(engineTimer); engineTimer = null; }
  try { telemetry.flush(); } catch (_) {}
  try { geofence.flush(); } catch (_) {}
});
