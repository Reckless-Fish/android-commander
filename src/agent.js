'use strict';

const http = require('http');
const { adb } = require('./adb');

const PKG = 'com.pramod.androidcommander.agent';
const LOCAL_PORT = 18765;
const AGENT_PORT = 8765;
const WALKIE_LOCAL_PORT = 18766;
const WALKIE_AGENT_PORT = 8766;

let boundSerial = null;
let lastForwardAt = 0;

function httpGet(port, path, timeout, binary) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (res.statusCode && res.statusCode >= 400) return resolve(null);
        if (binary) return resolve(buf.length ? buf : null);
        try { resolve(JSON.parse(buf.toString('utf8'))); } catch (_) { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

function qs(params) {
  const parts = [];
  for (const [k, v] of Object.entries(params || {})) {
    if (v == null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

/**
 * Maps local ports to the agent's ports on the device (`adb forward`), so it
 * works over USB and Wi-Fi ADB alike. Switches cleanly when the device changes.
 */
async function bind(serial) {
  if (serial !== boundSerial) {
    if (boundSerial) {
      try { await adb(['-s', boundSerial, 'forward', '--remove', `tcp:${LOCAL_PORT}`], { timeout: 5000 }); } catch (_) {}
      try { await adb(['-s', boundSerial, 'forward', '--remove', `tcp:${WALKIE_LOCAL_PORT}`], { timeout: 5000 }); } catch (_) {}
    }
    boundSerial = serial || null;
    lastForwardAt = 0;
  }
  if (!serial) return;
  if (Date.now() - lastForwardAt < 5000) return;
  lastForwardAt = Date.now();
  try {
    await adb(['-s', serial, 'forward', `tcp:${LOCAL_PORT}`, `tcp:${AGENT_PORT}`], { timeout: 6000 });
    await adb(['-s', serial, 'forward', `tcp:${WALKIE_LOCAL_PORT}`, `tcp:${WALKIE_AGENT_PORT}`], { timeout: 6000 });
  } catch (_) {}
}

async function ping(serial) {
  if (serial) await bind(serial);
  return httpGet(LOCAL_PORT, '/ping', 2500, false);
}

async function location(serial) {
  if (serial) await bind(serial);
  return httpGet(LOCAL_PORT, '/location', 3000, false);
}

async function notifications(serial) {
  if (serial) await bind(serial);
  return httpGet(LOCAL_PORT, '/notifications', 3000, false);
}

/** Call any agent JSON endpoint. Resolves null on network failure. */
async function call(serial, path, params, timeout = 6000) {
  if (serial) await bind(serial);
  return httpGet(LOCAL_PORT, path + qs(params), timeout, false);
}

/** Call any agent endpoint that returns raw bytes (camera frames, photos, thumbs). */
async function binary(serial, path, params, timeout = 10000) {
  if (serial) await bind(serial);
  return httpGet(LOCAL_PORT, path + qs(params), timeout, true);
}

/** Install APK, grant runtime permissions, enable listeners + accessibility, start agent. */
async function setup(serial, apkPath) {
  const log = [];
  const sh = async (args, timeout = 20000) => {
    try {
      const r = await adb(['-s', serial, ...args], { timeout });
      return ((r.stdout || '') + (r.stderr || '')).trim();
    } catch (e) {
      return String(e.message || e);
    }
  };

  let ins = await sh(['install', '-r', apkPath], 180000);
  log.push('install: ' + (ins.split(/\r?\n/).pop() || ''));
  let ok = /Success/i.test(ins);
  if (!ok && /UPDATE_INCOMPATIBLE|signatures do not match/i.test(ins)) {
    log.push('existing agent has a different signature — replacing it');
    await sh(['uninstall', PKG], 60000);
    ins = await sh(['install', apkPath], 180000);
    log.push('install: ' + (ins.split(/\r?\n/).pop() || ''));
    ok = /Success/i.test(ins);
  }

  const perms = [
    'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'ACCESS_BACKGROUND_LOCATION',
    'POST_NOTIFICATIONS', 'CAMERA', 'RECORD_AUDIO', 'READ_SMS', 'SEND_SMS',
    'READ_CONTACTS', 'READ_CALL_LOG', 'CALL_PHONE', 'ANSWER_PHONE_CALLS',
    'READ_PHONE_STATE', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'READ_MEDIA_AUDIO',
    'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE',
  ];
  for (const perm of perms) {
    const out = await sh(['shell', 'pm', 'grant', PKG, `android.permission.${perm}`], 12000);
    if (out && !/Exception|not a changeable|Unknown permission/i.test(out)) log.push(`grant ${perm}: ${out}`);
  }

  // Notification listener
  const al = await sh(['shell', 'cmd', 'notification', 'allow_listener', `${PKG}/${PKG}.NotifListener`]);
  log.push('notification listener: ' + (al || 'ok'));

  // Accessibility service (gesture engine / UI tree)
  try {
    const cur = await sh(['shell', 'settings', 'get', 'secure', 'enabled_accessibility_services']);
    const svc = `${PKG}/${PKG}.DArgoA11y`;
    const list = (cur && cur !== 'null' ? cur.split(':').filter(Boolean) : []);
    if (!list.includes(svc)) list.push(svc);
    const put = await sh(['shell', `settings put secure enabled_accessibility_services '${list.join(':')}'`]);
    await sh(['shell', 'settings put secure accessibility_enabled 1']);
    log.push('accessibility service: ' + (put || 'enabled'));
  } catch (e) { log.push('accessibility service: ' + (e.message || e)); }

  // Battery optimisation whitelist so the agent survives Doze
  try {
    const wl = await sh(['shell', 'dumpsys', 'deviceidle', 'whitelist', `+${PKG}`]);
    log.push('battery whitelist: ' + (wl || 'ok'));
  } catch (_) {}

  // Device admin (optional — only works interactively / device owner)
  try {
    const adm = await sh(['shell', 'dpm', 'set-active-admin', `${PKG}/.DArgoAdmin`]);
    if (adm && /Active admin/i.test(adm)) log.push('device admin: active');
  } catch (_) {}

  // Make sure location is enabled and start the service
  await sh(['shell', 'cmd', 'location', 'set-location-enabled', 'true']);
  await sh(['shell', `am start-foreground-service -n ${PKG}/.AgentService`]);
  const st = await sh(['shell', 'am', 'start', '-n', `${PKG}/.MainActivity`]);
  log.push('start: ' + ((st || '').split(/\r?\n/)[0]));

  await bind(serial);
  await new Promise((r) => setTimeout(r, 1200));
  const p = await ping(serial);
  if (p && p.ok) {
    log.push(`agent online: v${p.version} · walkie ${p.walkie ? 'ready' : 'off'} · notif ${p.notificationAccess ? 'connected' : 'pending'} · a11y ${p.accessibility ? 'enabled' : 'pending'}`);
  } else {
    log.push('agent not answering yet — open the agent app on the phone and press "Start agent service".');
  }
  return { ok: ok || !!(p && p.ok), log, info: p && p.ok ? p : null };
}

async function launch(serial) {
  const r = await adb(['-s', serial, 'shell', 'am', 'start', '-n', `${PKG}/.MainActivity`], { timeout: 15000 });
  return ((r.stdout || '') + (r.stderr || '')).trim();
}

module.exports = {
  PKG, LOCAL_PORT, AGENT_PORT, WALKIE_LOCAL_PORT, WALKIE_AGENT_PORT,
  bind, ping, location, notifications, call, binary, setup, launch,
};
