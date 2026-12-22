'use strict';

const store = require('./store');

const FILE = 'audit.json';
const MAX = 400;
let cache = null;

function load() {
  if (!cache) {
    const stored = store.readJson(FILE, []);
    cache = Array.isArray(stored) ? stored : [];
  }
  return cache;
}

/** Record an action performed through Android Commander (newest first). */
function add(serial, kind, message, ok = true) {
  const list = load();
  list.unshift({
    ts: Date.now(),
    serial: serial || null,
    kind: String(kind || 'general'),
    message: String(message || '').slice(0, 320),
    ok: ok !== false,
  });
  if (list.length > MAX) list.length = MAX;
  store.writeJson(FILE, list);
}

function list() {
  return load().slice();
}

function clear() {
  cache = [];
  store.writeJson(FILE, []);
}

module.exports = { add, list, clear };
