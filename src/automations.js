'use strict';

const store = require('./store');

const FILE = 'automations.json';

/** Condition catalogue — `test(snapshot, value)` decides whether a rule matches. */
const CONDITIONS = {
  battery_low:  { label: 'Battery level ≤',          unit: '%',  value: true,  def: 20,  test: (s, v) => !!(s.battery && s.battery.level != null && s.battery.level <= v) },
  battery_high: { label: 'Battery level ≥',          unit: '%',  value: true,  def: 90,  test: (s, v) => !!(s.battery && s.battery.level != null && s.battery.level >= v) },
  battery_temp: { label: 'Battery temperature ≥',    unit: '°C', value: true,  def: 40,  test: (s, v) => !!(s.battery && s.battery.temperature != null && s.battery.temperature >= v) },
  charging:     { label: 'Charger connected',        unit: '',   value: false, def: 0,   test: (s) => !!(s.battery && (s.battery.plugged > 0 || /Charging|Full/i.test(s.battery.status || ''))) },
  unplugged:    { label: 'Charger disconnected',     unit: '',   value: false, def: 0,   test: (s) => !!(s.battery && !s.battery.plugged && /Discharging/i.test(s.battery.status || '')) },
  screen_on:    { label: 'Screen turned on',         unit: '',   value: false, def: 0,   test: (s) => !!(s.screen && s.screen.on) },
  screen_off:   { label: 'Screen turned off',        unit: '',   value: false, def: 0,   test: (s) => !s.screen || !s.screen.on },
  storage_high: { label: 'Storage used ≥',           unit: '%',  value: true,  def: 90,  test: (s, v) => (s.storage || []).some((d) => d.usePercent >= v) },
  memory_low:   { label: 'Memory available ≤',       unit: '%',  value: true,  def: 12,  test: (s, v) => { const m = s.memory || {}; if (!m.total) return false; const avail = m.available ?? m.free ?? 0; return (avail / m.total) * 100 <= v; } },
};

/** Action catalogue (descriptions only — execution lives in main.js). */
const ACTIONS = {
  notify:     { label: 'Desktop notification',   value: false, def: '' },
  screenshot: { label: 'Save screenshot to PC',  value: false, def: '' },
  key:        { label: 'Send key event',         value: true,  def: 'lock' },
  url:        { label: 'Open URL on device',     value: true,  def: 'https://example.com' },
  shell:      { label: 'Run ADB shell command',  value: true,  def: '' },
};

function list() {
  const stored = store.readJson(FILE, []);
  return Array.isArray(stored) ? stored : [];
}

function saveAll(rules) {
  store.writeJson(FILE, rules);
}

function newId() {
  return 'rule-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function upsert(rule) {
  const rules = list();
  const condType = CONDITIONS[rule && rule.condition && rule.condition.type] ? rule.condition.type : 'battery_low';
  const actType = ACTIONS[rule && rule.action && rule.action.type] ? rule.action.type : 'notify';
  const condMeta = CONDITIONS[condType];
  const actMeta = ACTIONS[actType];
  const rawValue = rule && rule.condition ? rule.condition.value : condMeta.def;
  const clean = {
    id: (rule && rule.id) || newId(),
    name: String((rule && rule.name) || 'Untitled rule').trim().slice(0, 80) || 'Untitled rule',
    enabled: !(rule && rule.enabled === false),
    condition: {
      type: condType,
      value: condMeta.value ? Number(rawValue ?? condMeta.def) : 0,
    },
    action: {
      type: actType,
      value: actMeta.value ? String((rule && rule.action && rule.action.value) ?? actMeta.def) : '',
    },
    cooldownMin: Math.max(0, Math.min(1440, Number((rule && rule.cooldownMin) ?? 15))),
  };
  const idx = rules.findIndex((r) => r.id === clean.id);
  if (idx >= 0) rules[idx] = { ...rules[idx], ...clean, lastFired: Number(rules[idx].lastFired || 0) };
  else rules.push({ ...clean, lastFired: 0 });
  saveAll(rules);
  return clean;
}

function remove(id) {
  saveAll(list().filter((r) => r.id !== id));
}

function toggle(id, enabled) {
  const rules = list();
  const rule = rules.find((r) => r.id === id);
  if (rule) { rule.enabled = !!enabled; saveAll(rules); }
  return rule || null;
}

function touch(id) {
  const rules = list();
  const rule = rules.find((r) => r.id === id);
  if (rule) { rule.lastFired = Date.now(); saveAll(rules); }
}

/**
 * Evaluate every enabled rule against a snapshot. Returns rules that matched
 * and are past their cooldown; their `lastFired` is stamped immediately.
 */
function evaluate(snap) {
  const rules = list();
  const now = Date.now();
  const fired = [];
  let changed = false;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const meta = CONDITIONS[rule.condition && rule.condition.type];
    if (!meta) continue;
    let matched = false;
    try { matched = meta.test(snap, Number(rule.condition.value)); } catch (_) { matched = false; }
    if (!matched) continue;
    const cooldownMs = Math.max(0, Number(rule.cooldownMin || 0)) * 60000;
    if (now - Number(rule.lastFired || 0) < cooldownMs) continue;
    rule.lastFired = now;
    fired.push(rule);
    changed = true;
  }
  if (changed) saveAll(rules);
  return fired;
}

module.exports = { CONDITIONS, ACTIONS, list, upsert, remove, toggle, touch, evaluate };
