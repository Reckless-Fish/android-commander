'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

let cachedAdb = null;

/** Locate the adb binary: env override -> Android SDK -> PATH. */
function findAdb() {
  if (cachedAdb && fs.existsSync(cachedAdb)) return cachedAdb;

  const candidates = [];
  if (process.env.ADB_PATH) candidates.push(process.env.ADB_PATH);

  const sdks = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Android', 'Sdk'),
  ].filter(Boolean);

  for (const sdk of sdks) {
    candidates.push(path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'));
  }
  if (process.platform === 'win32') candidates.push('C:\\adb\\adb.exe', 'C:\\platform-tools\\adb.exe');

  for (const c of candidates) {
    if (fs.existsSync(c)) { cachedAdb = c; return c; }
  }
  // Fall back to PATH resolution; execFile will surface a clear error if missing.
  cachedAdb = process.platform === 'win32' ? 'adb.exe' : 'adb';
  return cachedAdb;
}

/**
 * Run adb with an argument array (no shell, so no quoting bugs).
 * @returns {Promise<{stdout: string, stderr: string, code: number}>}
 */
function adb(args, opts = {}) {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '-s' && String(args[i + 1]).startsWith('agent:')) {
      return Promise.reject(new Error('This action needs ADB. In agent-only mode you can use tracking, notifications, camera, walkie-talkie, SMS, contacts, calls, gallery and geofences. Reconnect over USB or Wi-Fi debugging for mirroring, shell, files and apps.'));
    }
  }
  const { timeout = 20000, buffer = false, maxBuffer = 256 * 1024 * 1024 } = opts;
  return new Promise((resolve, reject) => {
    execFile(
      findAdb(),
      args,
      { timeout, maxBuffer, encoding: buffer ? 'buffer' : 'utf8', windowsHide: true },
      (err, stdout, stderr) => {
        if (err && err.killed) {
          return reject(new Error(`adb timed out after ${timeout}ms: adb ${args.join(' ')}`));
        }
        // adb often exits non-zero for benign reasons; keep the payload and let callers decide.
        const out = buffer ? stdout : String(stdout || '');
        const errOut = buffer ? String(stderr || '') : String(stderr || '');
        if (err && !out && !errOut) return reject(err);
        resolve({ stdout: out, stderr: errOut, code: err ? (err.code ?? 1) : 0 });
      }
    );
  });
}

/** Run adb shell for one device and return trimmed stdout. */
async function shell(serial, command, opts = {}) {
  const args = [];
  if (serial) args.push('-s', serial);
  args.push('shell', command);
  const { stdout, stderr } = await adb(args, opts);
  return (stdout || stderr || '').toString();
}

/** Run a raw adb command (auto-adds -s when a serial is given). */
async function run(serial, argv, opts = {}) {
  const args = serial ? ['-s', serial, ...argv] : [...argv];
  return adb(args, opts);
}

// ---------------------------------------------------------------- devices ---

/** Parse `adb devices -l` into structured device objects. */
async function listDevices() {
  const { stdout } = await adb(['devices', '-l']);
  const lines = stdout.split(/\r?\n/).slice(1).filter((l) => l.trim());
  const devices = [];
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    const serial = parts[0];
    const state = parts[1];
    const info = {};
    for (const p of parts.slice(2)) {
      const i = p.indexOf(':');
      if (i > 0) info[p.slice(0, i)] = p.slice(i + 1);
    }
    devices.push({
      serial,
      state,
      model: info.model ? info.model.replace(/_/g, ' ') : null,
      product: info.product || null,
      device: info.device || null,
      transport: info.transport_id || null,
      kind: serial.includes(':') || /_adb-tls-/.test(serial) ? 'network' : serial.startsWith('emulator-') ? 'emulator' : 'usb',
    });
  }
  return devices;
}

/** Human-readable label for a device, e.g. "Pixel 7 (USB)". */
function deviceLabel(d) {
  if (!d) return 'No device';
  const name = d.model || d.device || d.serial;
  const kind = d.kind === 'network' ? 'Wi-Fi' : d.kind === 'emulator' ? 'Emulator' : 'USB';
  return `${name} — ${kind}`;
}

// ------------------------------------------------------------------ input ---

/** Escape text for `input text` (spaces become %s, shell metachars quoted). */
function escapeInputText(text) {
  return String(text)
    .replace(/([\\"'`$&|;<>()*?[\]{}!#~^])/g, '\\$1')
    .replace(/ /g, '%s')
    .replace(/\n/g, '%s');
}

const KEYCODES = {
  home: 3, back: 4, call: 5, endcall: 6, up: 19, down: 20, left: 21, right: 22,
  center: 23, volumeup: 24, volumedown: 25, power: 26, camera: 27, clear: 28,
  tab: 61, space: 62, enter: 66, del: 67, menu: 82, notification: 83,
  search: 84, playpause: 85, stop: 86, next: 87, previous: 88, mute: 91,
  pageup: 92, pagedown: 93, escape: 111, forward_del: 112, sleep: 223,
  wakeup: 224, appswitch: 187,
};

// ------------------------------------------------------------------- parse ---

/** Parse `wm size` -> {width, height}. */
async function screenSize(serial) {
  const out = await shell(serial, 'wm size');
  const override = out.match(/Override size:\s*(\d+)x(\d+)/);
  const physical = out.match(/Physical size:\s*(\d+)x(\d+)/);
  const m = override || physical;
  if (!m) return { width: 1080, height: 1920 };
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** Parse `wm density` -> number. */
async function screenDensity(serial) {
  const out = await shell(serial, 'wm density');
  const m = out.match(/Override density:\s*(\d+)/) || out.match(/Physical density:\s*(\d+)/);
  return m ? Number(m[1]) : 420;
}

module.exports = {
  findAdb, adb, shell, run, listDevices, deviceLabel,
  escapeInputText, KEYCODES, screenSize, screenDensity,
};
