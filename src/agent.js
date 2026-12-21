'use strict';

const http = require('http');
const { adb } = require('./adb');

const PKG = 'com.pramod.androidcommander.agent';
const LOCAL_PORT = 18765;
const AGENT_PORT = 8765;

let boundSerial = null;
let lastForwardAt = 0;

function getJson(path, timeout = 900) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: LOCAL_PORT, path, timeout }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (_) { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

/**
 * Maps a local port to the agent's port on the device (`adb forward`), so it
 * works over USB and Wi-Fi ADB alike. Switches cleanly when the device changes.
 */
async function bind(serial) {
  if (serial !== boundSerial) {
    if (boundSerial) {
      try { await adb(['-s', boundSerial, 'forward', '--remove', `tcp:${LOCAL_PORT}`], { timeout: 5000 }); } catch (_) {}
    }
    boundSerial = serial || null;
    lastForwardAt = 0;
  }
  if (!serial) return;
  if (Date.now() - lastForwardAt < 5000) return;
  lastForwardAt = Date.now();
  try {
    await adb(['-s', serial, 'forward', `tcp:${LOCAL_PORT}`, `tcp:${AGENT_PORT}`], { timeout: 6000 });
  } catch (_) {}
}

async function ping(serial) {
  if (serial) await bind(serial);
  return getJson('/ping', 2500);
}

async function location(serial) {
  if (serial) await bind(serial);
  return getJson('/location', 3000);
}

async function notifications(serial) {
  if (serial) await bind(serial);
  return getJson('/notifications', 3000);
}

/** Install APK, grant runtime permissions, allow notification listener, launch UI. */
async function setup(serial, apkPath) {
  const log = [];
  const ins = await adb(['-s', serial, 'install', '-r', apkPath], { timeout: 180000 });
  log.push('install: ' + ((ins.stdout || '') + (ins.stderr || '')).trim().split(/\r?\n/).pop());

  let ok = /Success/i.test(ins.stdout + ins.stderr);
  const perms = ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS'];
  for (const perm of perms) {
    const r = await adb(['-s', serial, 'shell', 'pm', 'grant', PKG, `android.permission.${perm}`], { timeout: 15000 });
    const out = ((r.stdout || '') + (r.stderr || '')).trim();
    log.push(`grant ${perm}: ${out || 'ok'}`);
  }
  const al = await adb(['-s', serial, 'shell', 'cmd', 'notification', 'allow_listener', `${PKG}/${PKG}.NotifListener`], { timeout: 15000 });
  log.push('notification listener: ' + (((al.stdout || '') + (al.stderr || '')).trim() || 'ok'));

  const st = await adb(['-s', serial, 'shell', 'am', 'start', '-n', `${PKG}/.MainActivity`], { timeout: 15000 });
  log.push('start: ' + (((st.stdout || '') + (st.stderr || '')).trim().split(/\r?\n/)[0]));

  await bind(serial);
  return { ok: ok || log.some((l) => /Success/i.test(l)), log };
}

async function launch(serial) {
  const r = await adb(['-s', serial, 'shell', 'am', 'start', '-n', `${PKG}/.MainActivity`], { timeout: 15000 });
  return ((r.stdout || '') + (r.stderr || '')).trim();
}

module.exports = { PKG, LOCAL_PORT, AGENT_PORT, bind, ping, location, notifications, setup, launch };
