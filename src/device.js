'use strict';

const { shell } = require('./adb');

/**
 * One batched round-trip: sections are separated by @@MARKER lines so a single
 * `adb shell` call returns everything the tracking view needs.
 */
async function snapshot(serial) {
  const script = [
    'echo @@MODEL', 'getprop ro.product.model', 'getprop ro.product.manufacturer',
    'getprop ro.build.version.release', 'getprop ro.build.version.sdk', 'getprop ro.serialno',
    'echo @@BATTERY', 'dumpsys battery',
    'echo @@POWER', 'dumpsys power | grep -E "mWakefulness=|Display Power"',
    'echo @@ACTIVITY', 'dumpsys activity activities | grep -E "topResumedActivity|mResumedActivity|mFocusedApp" | head -3',
    'echo @@NET', 'ip -4 -o addr show 2>/dev/null', 'ip route show default 2>/dev/null',
    'echo @@WIFI', 'dumpsys wifi | grep -m2 -E "^Wi-Fi is|mNetworkInfo"',
    'echo @@MOBILE', 'settings get global mobile_data', 'settings get global airplane_mode_on',
    'echo @@UPTIME', 'cat /proc/uptime',
    'echo @@STORAGE', 'df -h /data /storage/emulated/0 2>/dev/null',
    'echo @@MEM', 'head -3 /proc/meminfo',
    'echo @@LOC', 'dumpsys location 2>/dev/null | grep -m6 -E "last location|Last Known Location"',
    'echo @@TRAFFIC', 'cat /proc/net/dev',
    'echo @@SIMPROP', 'getprop | grep -E "gsm\\.(sim\\.operator\\.alpha|operator\\.alpha|sim\\.state|network\\.type|sim\\.operator\\.numeric)"',
    'echo @@END',
  ].join('; ');

  const raw = await shell(serial, script, { timeout: 30000 });
  const sec = splitSections(raw);

  const model = lines(sec.MODEL);
  const battery = parseBattery(sec.BATTERY);
  const power = (sec.POWER || []).join(' ');
  const activityLine = lines(sec.ACTIVITY)[0] || '';
  const net = parseNetwork(sec.NET || []);
  const traffic = parseTraffic(sec.TRAFFIC || []);
  const mobile = lines(sec.MOBILE);
  const storage = parseDf(sec.STORAGE || []);
  const mem = parseMem(sec.MEM || []);
  const uptime = parseFloat((sec.UPTIME || ['0'])[0]) || 0;

  const screenOn = /mWakefulness=Awake/.test(power) || /Display Power: state=ON/.test(power);
  const foreground = parseForeground(activityLine);
  const sim = parseProps(sec.SIMPROP || []);

  return {
    ts: Date.now(),
    device: {
      model: model[0] || 'Unknown',
      manufacturer: model[1] || '',
      android: model[2] || '',
      sdk: model[3] || '',
      serial: model[4] || '',
    },
    battery,
    screen: { on: screenOn, wakefulness: (power.match(/mWakefulness=(\w+)/) || [])[1] || null },
    foreground,
    network: {
      ...net,
      rxBytes: traffic.rx,
      txBytes: traffic.tx,
      wifiEnabled: !/Wi-Fi is disabled/.test((sec.WIFI || []).join(' ')),
      mobileData: mobile[0] === '1',
      airplane: mobile[1] === '1',
    },
    uptimeSeconds: Math.round(uptime),
    storage,
    memory: mem,
    location: parseLocation(sec.LOC || []),
    sim: {
      simOperator: sim['gsm.sim.operator.alpha'] || '',
      carrier: sim['gsm.operator.alpha'] || sim['gsm.sim.operator.alpha'] || '',
      simState: sim['gsm.sim.state'] || '',
      networkType: sim['gsm.network.type'] || '',
      simNumeric: sim['gsm.sim.operator.numeric'] || '',
    },
  };
}

/** Parse `[key]: [value]` lines from getprop. */
function parseProps(arr) {
  const out = {};
  for (const line of arr) {
    const m = line.match(/^\[([^\]]+)\]:\s*\[(.*)\]$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function splitSections(raw) {
  const out = {};
  let current = null;
  for (const line of String(raw).split(/\r?\n/)) {
    const m = line.match(/^@@(\w+)\s*$/);
    if (m) { current = m[1]; out[current] = []; continue; }
    if (current) out[current].push(line);
  }
  return out;
}

const lines = (v) => (Array.isArray(v) ? v : String(v || '').split(/\r?\n/)).map((l) => l.trim()).filter(Boolean);

function parseBattery(arr) {
  const t = (arr || []).join('\n');
  // Anchor to line start: `dumpsys battery` also prints e.g. "Max charging voltage: ..." and "Capacity level:".
  const num = (name) => { const m = t.match(new RegExp(`^\\s*${name}:\\s*(-?\\d+)`, 'm')); return m ? Number(m[1]) : null; };
  const statusMap = { 1: 'Unknown', 2: 'Charging', 3: 'Discharging', 4: 'Not charging', 5: 'Full' };
  const healthMap = { 1: 'Unknown', 2: 'Good', 3: 'Overheat', 4: 'Dead', 5: 'Over voltage', 6: 'Failure', 7: 'Cold' };
  const temp = num('temperature');
  return {
    level: num('level'),
    status: statusMap[num('status')] || 'Unknown',
    health: healthMap[num('health')] || 'Unknown',
    temperature: temp != null ? temp / 10 : null,
    voltage: num('voltage'),
    plugged: num('plugged'),
    present: /^\s*present:\s*true/m.test(t),
  };
}

function parseNetwork(arr) {
  const interfaces = [];
  const routes = [];
  for (const line of arr) {
    const ip = line.match(/^\d+:\s+(\S+)\s+inet\s+([\d.]+)\/(\d+)/);
    if (ip) interfaces.push({ name: ip[1].replace(/@.*/, ''), ip: ip[2], prefix: Number(ip[3]) });
    const route = line.match(/^default(?:\s+via\s+([\d.]+))?\s+dev\s+(\S+)/);
    if (route) routes.push({ gateway: route[1] || null, dev: route[2] });
  }
  const primary =
    interfaces.find((i) => i.name !== 'lo' && /^wlan/.test(i.name)) ||
    interfaces.find((i) => i.name !== 'lo' && /^(rmnet|ccmni|pdp|wwan|eth)/.test(i.name)) ||
    interfaces.find((i) => i.name !== 'lo') || null;
  return {
    interfaces,
    defaultRoute: routes[0] || null,
    ip: primary ? primary.ip : null,
    interface: primary ? primary.name : null,
  };
}

function parseForeground(line) {
  // topResumedActivity=ActivityRecord{... u0 com.pkg/.Activity t123}
  const m = line.match(/(?:topResumedActivity|mResumedActivity|mFocusedApp)\s*=\s*.*?\s(u\d+\s+)?([\w.]+)\/([\w.$]+)/);
  if (!m) return { package: null, activity: null };
  const pkg = m[2];
  let act = m[3];
  if (act.startsWith('.')) act = pkg + act;
  return { package: pkg, activity: act };
}

/** Sum rx/tx byte counters from /proc/net/dev, skipping loopback. */
function parseTraffic(arr) {
  let rx = 0;
  let tx = 0;
  for (const line of arr) {
    const m = line.match(/^\s*(\S+):\s*(.*)$/);
    if (!m || m[1] === 'lo') continue;
    const f = m[2].trim().split(/\s+/);
    if (f.length >= 9) {
      rx += Number(f[0]) || 0;
      tx += Number(f[8]) || 0;
    }
  }
  return { rx, tx };
}

function parseDf(arr) {
  const out = [];
  for (const line of arr) {
    const m = line.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+)%\s+(\S+)/);
    if (m) out.push({ fs: m[1], size: m[2], used: m[3], avail: m[4], usePercent: Number(m[5]), mount: m[6] });
  }
  return out;
}

function parseMem(arr) {
  const t = arr.join('\n');
  const kb = (k) => { const m = t.match(new RegExp(k + ':\\s*(\\d+)')); return m ? Number(m[1]) * 1024 : null; };
  return { total: kb('MemTotal'), free: kb('MemFree'), available: kb('MemAvailable') };
}

function parseLocation(arr) {
  // dumpsys location: "last location=Location[gps 12.9716,77.5946 hAcc=20 ...]"
  const text = arr.join('\n');
  const m = text.match(/(?:last location|Last Known Location)[^\n]*?[\[(](?:[a-z]+[ ,])?(-?\d+\.\d+),\s*(-?\d+\.\d+)/i);
  if (!m) return null;
  return { lat: Number(m[1]), lon: Number(m[2]), source: 'last known (dumpsys)' };
}

// ------------------------------------------------------- device controls ---

/** Read display, connectivity and animation settings in one batched shell call. */
async function readControls(serial) {
  const script = [
    'echo @@BRIGHT', 'settings get system screen_brightness', 'settings get system screen_brightness_mode',
    'echo @@TIMEOUT', 'settings get system screen_off_timeout',
    'echo @@FONT', 'settings get system font_scale',
    'echo @@ANIM', 'settings get global window_animation_scale', 'settings get global transition_animation_scale', 'settings get global animator_duration_scale',
    'echo @@WIFI', 'settings get global wifi_on',
    'echo @@BT', 'settings get global bluetooth_on',
    'echo @@MOBILE', 'settings get global mobile_data',
    'echo @@AIR', 'settings get global airplane_mode_on',
    'echo @@LOC', 'settings get secure location_mode',
    'echo @@ROT', 'settings get system accelerometer_rotation',
    'echo @@DEV', 'settings get global development_settings_enabled',
    'echo @@WDBG', 'settings get global adb_wifi_enabled',
    'echo @@END',
  ].join('; ');
  const raw = await shell(serial, script, { timeout: 20000 });
  const sec = splitSections(raw);
  const pick = (key, i = 0) => {
    const arr = (sec[key] || []).map((x) => String(x).trim()).filter((x) => x && x !== 'null');
    return arr[i] != null ? arr[i] : null;
  };
  const num = (v) => (v == null || v === 'null' || Number.isNaN(Number(v)) ? null : Number(v));
  const flag = (v) => v === '1';
  return {
    brightness: num(pick('BRIGHT')),
    autoBrightness: pick('BRIGHT', 1) === '1',
    timeout: num(pick('TIMEOUT')),
    fontScale: pick('FONT') != null ? Number(pick('FONT')) : 1,
    animScale: pick('ANIM') != null ? Number(pick('ANIM')) : 1,
    wifi: flag(pick('WIFI')),
    bluetooth: flag(pick('BT')),
    mobileData: flag(pick('MOBILE')),
    airplane: flag(pick('AIR')),
    location: (num(pick('LOC')) || 0) > 0,
    autoRotate: pick('ROT') === '1',
    developerOptions: pick('DEV') === '1',
    wirelessDebugging: pick('WDBG') === '1',
  };
}

/** Apply one device-control change. Returns the shell output (or throws). */
async function applyControl(serial, key, value) {
  const on = value === true || value === 'true' || value === 1 || value === '1';
  const int = (v, min, max, def) => {
    const n = Math.round(Number(v));
    if (Number.isNaN(n)) return def;
    return Math.max(min, Math.min(max, n));
  };
  let commands;
  switch (key) {
    case 'brightness': {
      const v = int(value, 0, 255, 128);
      commands = ['settings put system screen_brightness_mode 0', `settings put system screen_brightness ${v}`];
      break;
    }
    case 'autoBrightness':
      commands = [`settings put system screen_brightness_mode ${on ? 1 : 0}`];
      break;
    case 'timeout': {
      const v = int(value, 5000, 1800000, 60000);
      commands = [`settings put system screen_off_timeout ${v}`];
      break;
    }
    case 'fontScale': {
      const v = Math.max(0.7, Math.min(1.6, Number(value) || 1));
      commands = [`settings put system font_scale ${v}`];
      break;
    }
    case 'animScale': {
      const v = Math.max(0, Math.min(2, Number(value)));
      commands = [
        `settings put global window_animation_scale ${v}`,
        `settings put global transition_animation_scale ${v}`,
        `settings put global animator_duration_scale ${v}`,
      ];
      break;
    }
    case 'autoRotate':
      commands = [`settings put system accelerometer_rotation ${on ? 1 : 0}`];
      break;
    case 'wifi':
      commands = [`svc wifi ${on ? 'enable' : 'disable'}`];
      break;
    case 'bluetooth':
      commands = [`(cmd bluetooth_manager ${on ? 'enable' : 'disable'} 2>/dev/null || svc bluetooth ${on ? 'enable' : 'disable'}) 2>&1`];
      break;
    case 'mobileData':
      commands = [`svc data ${on ? 'enable' : 'disable'} 2>&1`];
      break;
    case 'airplane':
      commands = [`(cmd connectivity airplane-mode ${on ? 'enable' : 'disable'} 2>/dev/null || (settings put global airplane_mode_on ${on ? 1 : 0}; am broadcast -a android.intent.action.AIRPLANE_MODE --ez state ${on})) 2>&1`];
      break;
    case 'location':
      commands = [`(cmd location set-location-enabled ${on ? 'true' : 'false'} 2>/dev/null || settings put secure location_mode ${on ? 3 : 0}) 2>&1`];
      break;
    case 'developerOptions':
      commands = [`settings put global development_settings_enabled ${on ? 1 : 0}`];
      break;
    case 'wirelessDebugging':
      commands = [`(settings put global adb_wifi_enabled ${on ? 1 : 0}; cmd wireless_debugging ${on ? 'enable' : 'disable'} 2>/dev/null || true) 2>&1`];
      break;
    default:
      throw new Error(`Unknown control: ${key}`);
  }
  try {
    const out = await shell(serial, commands.join('; '), { timeout: 15000 });
    return { key, value, output: (out || '').trim() };
  } catch (e) {
    throw new Error(`Control "${key}" failed: ${e.message || e}`);
  }
}

// ------------------------------------------------------------------- apps ---

async function listApps(serial) {
  const [installed, enabled, running] = await Promise.all([
    shell(serial, 'pm list packages -3 -f'),
    shell(serial, 'pm list packages -e -3'),
    shell(serial, 'dumpsys activity activities | grep -oE "u0 [a-z0-9_.]+/" | head -40'),
  ]);
  const enabledSet = new Set(lines(enabled).map((l) => l.replace('package:', '').trim()));
  const runningSet = new Set(lines(running).map((l) => l.split(' ')[1].replace(/\/$/, '')));
  const apps = [];
  for (const line of lines(installed)) {
    // package:/data/app/~~x/base.apk=com.example.app
    const m = line.match(/^package:(\S+)=(\S+)$/);
    if (!m) continue;
    apps.push({
      path: m[1],
      package: m[2],
      enabled: enabledSet.has(m[2]),
      running: runningSet.has(m[2]),
    });
  }
  return apps.sort((a, b) => a.package.localeCompare(b.package));
}

// ------------------------------------------------------------------ files ---

async function listFiles(serial, dir) {
  const safe = String(dir || '/sdcard').replace(/"/g, '');
  const dirArg = safe.endsWith('/') ? safe : `${safe}/`;
  const out = await shell(serial, `ls -la "${dirArg}" 2>&1`);
  const entries = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim() || /^total\s/.test(line)) continue;
    // drwxrwx--x 4 root sdcard_rw 4096 2024-01-02 10:11 Android
    const m = line.match(/^([dlbcps-][rwxsStT-]{9}[+.@]?)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s+(.*)$/);
    if (!m) {
      const fallback = line.match(/^([dlbcps-][rwxsStT-]{9}[+.@]?)\s+.*?\s(\S+)$/);
      if (fallback) {
        entries.push({ type: fallback[1][0] === 'd' ? 'dir' : 'file', name: fallback[2], size: null, perms: fallback[1], date: null });
      }
      continue;
    }
    entries.push({
      type: m[1][0] === 'd' ? 'dir' : m[1][0] === 'l' ? 'link' : 'file',
      perms: m[1], links: Number(m[2]), owner: m[3], group: m[4],
      size: Number(m[5]), date: `${m[6]} ${m[7]}`, name: m[8],
    });
  }
  return entries
    .filter((e) => e.name !== '.' && e.name !== '..')
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

// ---------------------------------------------------------- notifications ---

async function listNotifications(serial) {
  const out = await shell(serial, 'dumpsys notification --noredact 2>/dev/null', { timeout: 25000 });
  const blocks = out.split(/(?=NotificationRecord\{)/);
  const items = [];
  for (const block of blocks) {
    if (!block.startsWith('NotificationRecord')) continue;
    const pkg = (block.match(/pkg=([\w.]+)/) || [])[1];
    const when = (block.match(/when=(\d+)/) || [])[1];
    const title = (block.match(/android\.title=(?:String \()?(.*?)(?:\)?)\s*$/m) || [])[1];
    const text = (block.match(/android\.text=(?:String \()?(.*?)(?:\)?)\s*$/m) || [])[1];
    if (!pkg) continue;
    items.push({ package: pkg, title: title || '', text: text || '', when: when ? Number(when) : null });
  }
  return items;
}

module.exports = { snapshot, readControls, applyControl, listApps, listFiles, listNotifications };
