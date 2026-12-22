'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

/** Persistent JSON storage under the Electron userData folder. */
function dataDir() {
  const dir = path.join(app.getPath('userData'), 'commander-data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function filePath(name) {
  return path.join(dataDir(), path.basename(name));
}

function readJson(name, fallback) {
  try {
    const raw = fs.readFileSync(filePath(name), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  } catch (_) {
    return fallback;
  }
}

function writeJson(name, value) {
  try {
    const target = filePath(name);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = { dataDir, filePath, readJson, writeJson };
