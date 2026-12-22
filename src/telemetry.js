'use strict';

const store = require('./store');

const FILE = 'telemetry.json';
const MAX_SAMPLES = 2880;   // 24 h at one sample per 30 s
const MAX_LOCATIONS = 1500;
const MIN_SAMPLE_MS = 20000;
const MIN_LOCATION_MS = 15000;
const MIN_MOVE_METERS = 8;

let cache = null;
let saveTimer = null;

function load() {
  if (!cache) {
    const stored = store.readJson(FILE, {});
    cache = stored && typeof stored === 'object' ? stored : {};
  }
  return cache;
}

function bucket(serial) {
  const db = load();
  if (!db[serial] || typeof db[serial] !== 'object') db[serial] = { samples: [], locations: [] };
  if (!Array.isArray(db[serial].samples)) db[serial].samples = [];
  if (!Array.isArray(db[serial].locations)) db[serial].locations = [];
  return db[serial];
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    store.writeJson(FILE, cache);
  }, 1500);
}

function recordSample(serial, snap) {
  if (!serial || !snap) return;
  const b = bucket(serial);
  const now = Date.now();
  const last = b.samples[b.samples.length - 1];
  if (last && now - last.ts < MIN_SAMPLE_MS) return;

  const mem = snap.memory || {};
  const memUsedPct = mem.total
    ? Math.round(((mem.total - (mem.available ?? mem.free ?? mem.total)) / mem.total) * 100)
    : null;
  const stor = (snap.storage || []).find((d) => d.mount === '/data') || (snap.storage || [])[0];
  const bat = snap.battery || {};
  if (bat.level == null) return;

  b.samples.push({
    ts: now,
    level: bat.level != null ? bat.level : null,
    temp: bat.temperature != null ? bat.temperature : null,
    voltage: bat.voltage != null ? bat.voltage : null,
    status: bat.status || null,
    plugged: bat.plugged || 0,
    screenOn: !!(snap.screen && snap.screen.on),
    memUsedPct,
    storagePct: stor && stor.usePercent != null ? stor.usePercent : null,
  });
  if (b.samples.length > MAX_SAMPLES) b.samples.splice(0, b.samples.length - MAX_SAMPLES);
  scheduleSave();
}

function distanceMeters(a, b) {
  const R = 6371000;
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function recordLocation(serial, loc) {
  if (!serial || !loc || loc.lat == null || loc.lon == null) return;
  const b = bucket(serial);
  const now = Date.now();
  const last = b.locations[b.locations.length - 1];
  if (last && now - last.ts < MIN_LOCATION_MS && distanceMeters(last, loc) < MIN_MOVE_METERS) return;
  b.locations.push({
    ts: now,
    lat: Number(loc.lat),
    lon: Number(loc.lon),
    accuracy: loc.accuracy != null ? Number(loc.accuracy) : null,
  });
  if (b.locations.length > MAX_LOCATIONS) b.locations.splice(0, b.locations.length - MAX_LOCATIONS);
  scheduleSave();
}

function get(serial, hours = 24) {
  if (!serial) return { samples: [], locations: [] };
  const b = bucket(serial);
  const since = Date.now() - hours * 3600 * 1000;
  return {
    samples: b.samples.filter((s) => s.ts >= since),
    locations: b.locations.filter((l) => l.ts >= since),
  };
}

function clear(serial) {
  const db = load();
  if (serial) delete db[serial];
  else cache = {};
  scheduleSave();
}

function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (cache) store.writeJson(FILE, cache);
}

module.exports = { recordSample, recordLocation, get, clear, flush, distanceMeters };
