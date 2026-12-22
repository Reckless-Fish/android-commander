'use strict';

const { app, BrowserWindow, ipcMain, dialog, Notification, shell: electronShell } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');

const { findAdb, adb, shell, run, listDevices, escapeInputText, KEYCODES, screenSize } = require('./src/adb');
const device = require('./src/device');
const agent = require('./src/agent');
const { Mirror } = require('./src/mirror');
const telemetry = require('./src/telemetry');
const automations = require('./src/automations');
const audit = require('./src/audit');
const lan = require('./src/lanscan');

let win = null;
let currentSerial = null;
let mirror = null;
let mirrorSize = { width: 1080, height: 1920 };
let engineTimer = null;
let engineBusy = false;
let lastTrackPointAt = 0;

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#0d1117',
    title: 'Android Commander',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { stopMirror(); stopLogcat(); win = null; });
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
  const dir = path.join(app.getPath('pictures'), 'Android Commander');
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
        new Notification({ title: `Android Commander — ${rule.name}`, body: bits.join(' · ') }).show();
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
    const snap = await device.snapshot(serial);
    // A disconnected device yields an empty snapshot (no battery level) — skip the tick.
    if (!snap || !snap.battery || snap.battery.level == null) return;
    const p = await agent.ping(serial);
    snap.agent = p && p.ok ? p : null;
    if (snap.agent) {
      const loc = await agent.location(serial);
      if (loc && loc.ok) {
        snap.location = {
          lat: loc.lat, lon: loc.lon, accuracy: loc.accuracy,
          provider: loc.provider, ageMs: loc.ageMs, source: 'Companion Agent (device GPS/network)',
        };
        telemetry.recordLocation(serial, snap.location);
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
    const snap = await device.snapshot(s);
    const p = await agent.ping(s);
    snap.agent = p && p.ok ? p : null;
    if (snap.agent) {
      const loc = await agent.location(s);
      if (loc && loc.ok) {
        snap.location = {
          lat: loc.lat, lon: loc.lon, accuracy: loc.accuracy,
          provider: loc.provider, ageMs: loc.ageMs, source: 'Companion Agent (device GPS/network)',
        };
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
    let apk = path.join(__dirname, 'companion', 'AndroidCommanderAgent.apk');
    if (!fs.existsSync(apk)) {
      const res = await dialog.showOpenDialog(win, {
        title: 'Select Commander Agent APK',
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

  ipcMain.handle('open:external', async (_e, { url }) => {
    const target = String(url || '');
    if (!/^https?:\/\//i.test(target)) throw new Error('Only http/https URLs can be opened');
    await electronShell.openExternal(target);
    return true;
  });
}

// ------------------------------------------------------------- lifecycle ---

app.whenReady().then(() => {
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
  if (engineTimer) { clearInterval(engineTimer); engineTimer = null; }
  try { telemetry.flush(); } catch (_) {}
});
