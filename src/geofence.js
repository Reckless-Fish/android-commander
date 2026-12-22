'use strict';

const store = require('./store');
const telemetry = require('./telemetry');

const FILE = 'geofences.json';

let cache = null;
let seq = 0;

function load() {
  if (cache) return cache;
  const data = store.readJson(FILE, null);
  cache = data && typeof data === 'object' ? data : { fences: [], state: {} };
  if (!Array.isArray(cache.fences)) cache.fences = [];
  if (!cache.state || typeof cache.state !== 'object') cache.state = {};
  return cache;
}

function save() {
  store.writeJson(FILE, cache || { fences: [], state: {} });
}

function list(serial) {
  const db = load();
  const st = (serial && db.state[serial]) || {};
  return db.fences.map((f) => ({ ...f, inside: !!(st[f.id] && st[f.id].inside), since: (st[f.id] && st[f.id].since) || null }));
}

function upsert(fence) {
  const db = load();
  const lat = Number(fence.lat);
  const lon = Number(fence.lon);
  const radius = Math.max(20, Math.min(50000, Number(fence.radius) || 150));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('Latitude and longitude are required');
  const item = {
    id: fence.id || `gf-${Date.now().toString(36)}-${++seq}`,
    name: String(fence.name || 'Zone').trim() || 'Zone',
    lat, lon, radius,
    onEnter: fence.onEnter !== false,
    onExit: fence.onExit !== false,
    vibrate: !!fence.vibrate,
  };
  const i = db.fences.findIndex((f) => f.id === item.id);
  if (i >= 0) db.fences[i] = item; else db.fences.push(item);
  save();
  return item;
}

function remove(id) {
  const db = load();
  db.fences = db.fences.filter((f) => f.id !== id);
  for (const serial of Object.keys(db.state)) {
    if (db.state[serial]) delete db.state[serial][id];
  }
  save();
  return true;
}

/**
 * Compare a fresh location against every saved zone. Fires desktop
 * notifications, audit entries and optional phone vibrations on transitions.
 */
async function evaluate(serial, loc, deps) {
  if (!serial || !loc || loc.lat == null || loc.lon == null) return [];
  const db = load();
  if (!db.fences.length) return [];
  const st = db.state[serial] || (db.state[serial] = {});
  const events = [];
  const { agent, audit, notify } = deps || {};
  for (const f of db.fences) {
    const dist = telemetry.distanceMeters(loc, f);
    const inside = dist <= f.radius;
    const prev = st[f.id] && typeof st[f.id].inside === 'boolean' ? st[f.id] : null;
    if (!prev) {
      st[f.id] = { inside, since: Date.now() };
      continue;
    }
    if (prev.inside === inside) continue;
    st[f.id] = { inside, since: Date.now() };
    const type = inside ? 'enter' : 'exit';
    if ((type === 'enter' && !f.onEnter) || (type === 'exit' && !f.onExit)) continue;
    const ev = {
      fence: f, serial, type, dist: Math.round(dist),
      ts: Date.now(), lat: Number(loc.lat), lon: Number(loc.lon),
    };
    events.push(ev);
    const msg = `${type === 'enter' ? 'Entered' : 'Exited'} zone "${f.name}" (${Math.round(dist)} m from centre)`;
    if (audit) audit.add(serial, 'geofence', msg, true);
    if (notify) {
      try {
        const { Notification } = require('electron');
        if (Notification && Notification.isSupported()) {
          new Notification({ title: `D-Argo — Geofence ${type.toUpperCase()}`, body: msg }).show();
        }
      } catch (_) {}
    }
    if (f.vibrate && agent) {
      try { await agent.call(serial, '/vibrate', { ms: 900 }, 3000); } catch (_) {}
    }
    if (deps && deps.onEvent) { try { deps.onEvent(ev); } catch (_) {} }
  }
  save();
  return events;
}

function flush() { if (cache) save(); }

module.exports = { list, upsert, remove, evaluate, flush };
