'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('ac', {
  appInfo: () => invoke('app:info'),

  devices: {
    list: () => invoke('devices:list'),
    select: (serial) => invoke('devices:select', { serial }),
    connect: (address) => invoke('devices:connect', { address }),
    disconnect: (address) => invoke('devices:disconnect', { address }),
    pair: (address, code) => invoke('devices:pair', { address, code }),
    connectAgent: (address) => invoke('devices:connectAgent', { address }),
    disconnectAgent: () => invoke('devices:disconnectAgent'),
    enableWifi: () => invoke('devices:enableWifi'),
    useUsb: () => invoke('devices:useUsb'),
  },

  mirror: {
    start: () => invoke('mirror:start'),
    stop: () => invoke('mirror:stop'),
    setQuality: (opts) => invoke('mirror:setQuality', opts),
  },

  input: {
    tap: (x, y) => invoke('input:tap', { x, y }),
    swipe: (x1, y1, x2, y2, duration) => invoke('input:swipe', { x1, y1, x2, y2, duration }),
    text: (text) => invoke('input:text', { text }),
    key: (key) => invoke('input:key', { key }),
    keycode: (code) => invoke('input:keycode', { code }),
  },

  track: () => invoke('track:snapshot'),

  apps: {
    list: () => invoke('apps:list'),
    install: () => invoke('apps:install'),
    uninstall: (pkg) => invoke('apps:uninstall', { pkg }),
    launch: (pkg) => invoke('apps:launch', { pkg }),
    forceStop: (pkg) => invoke('apps:forceStop', { pkg }),
    clear: (pkg) => invoke('apps:clear', { pkg }),
    details: (pkg) => invoke('apps:details', { pkg }),
    pullApk: (pkg) => invoke('apps:pullApk', { pkg }),
  },

  files: {
    list: (dir) => invoke('files:list', { dir }),
    pull: (remote) => invoke('files:pull', { remote }),
    push: (remoteDir) => invoke('files:push', { remoteDir }),
    mkdir: (remote) => invoke('files:mkdir', { remote }),
    delete: (remote) => invoke('files:delete', { remote }),
    readText: (remote) => invoke('files:readText', { remote }),
    writeText: (remote, text) => invoke('files:writeText', { remote, text }),
    rename: (remote, newName) => invoke('files:rename', { remote, newName }),
  },

  notifications: () => invoke('notifications:list'),
  replyNotification: (key, text) => invoke('notifications:reply', { key, text }),

  // ---- Argo-inspired additions ----
  controls: {
    get: () => invoke('controls:get'),
    set: (key, value) => invoke('controls:set', { key, value }),
  },

  history: {
    get: () => invoke('history:get'),
    clear: () => invoke('history:clear'),
  },

  automations: {
    list: () => invoke('automations:list'),
    meta: () => invoke('automations:meta'),
    save: (rule) => invoke('automations:save', { rule }),
    remove: (id) => invoke('automations:delete', { id }),
    toggle: (id, enabled) => invoke('automations:toggle', { id, enabled }),
    run: (id) => invoke('automations:run', { id }),
  },

  audit: {
    list: () => invoke('audit:list'),
    clear: () => invoke('audit:clear'),
  },

  network: {
    info: () => invoke('network:info'),
    scan: () => invoke('network:scan'),
    ping: (ip) => invoke('network:ping', { ip }),
  },

  openExternal: (url) => invoke('open:external', { url }),
  onAutomationFired: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on('automation:fired', h); return () => ipcRenderer.removeListener('automation:fired', h); },

  agentApi: {
    status: () => invoke('agent:status'),
    setup: () => invoke('agent:setup'),
    launch: () => invoke('agent:launch'),
  },

  // ---- D-Argo: captures ----
  captures: {
    list: () => invoke('captures:list'),
    read: (id) => invoke('captures:read', { id }),
    remove: (id) => invoke('captures:delete', { id }),
    openFolder: () => invoke('captures:openFolder'),
  },

  // ---- D-Argo: camera & recorders ----
  camera: {
    list: () => invoke('camera:list'),
    open: (lens) => invoke('camera:open', { lens }),
    close: () => invoke('camera:close'),
    frame: () => invoke('camera:frame'),
    photo: (lens, save = true) => invoke('camera:photo', { lens, save }),
    torch: (on) => invoke('camera:torch', { on }),
    zoom: (percent) => invoke('camera:zoom', { percent }),
    videoStart: (lens) => invoke('camera:videoStart', { lens }),
    videoStop: () => invoke('camera:videoStop'),
  },

  recorder: {
    voiceStart: () => invoke('recorder:voiceStart'),
    voiceStop: () => invoke('recorder:voiceStop'),
  },

  screenRec: {
    start: (seconds) => invoke('screen:start', { seconds }),
    stop: () => invoke('screen:stop'),
    status: () => invoke('screen:status'),
  },

  // ---- D-Argo: walkie-talkie ----
  walkie: {
    start: (serial) => invoke('walkie:start', { serial }),
    stop: () => invoke('walkie:stop'),
    send: (data) => invoke('walkie:send', { data }),
    stats: () => invoke('walkie:stats'),
    onStatus: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on('walkie:status', h); return () => ipcRenderer.removeListener('walkie:status', h); },
    onAudio: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on('walkie:audio', h); return () => ipcRenderer.removeListener('walkie:audio', h); },
  },

  // ---- D-Argo: SMS / calls / contacts ----
  sms: {
    list: (limit) => invoke('sms:list', { limit }),
    send: (to, text) => invoke('sms:send', { to, text }),
    markRead: (ids, read = true) => invoke('sms:read', { ids, read }),
    remove: (ids) => invoke('sms:delete', { ids }),
    exportBackup: () => invoke('sms:export'),
  },

  comms: {
    contacts: () => invoke('comms:contacts'),
    calls: () => invoke('comms:calls'),
    exportContacts: () => invoke('comms:exportContacts'),
    dial: (number) => invoke('comms:dial', { number }),
    answer: () => invoke('comms:answer'),
    end: () => invoke('comms:end'),
    speaker: (on) => invoke('comms:speaker', { on }),
    mute: (on) => invoke('comms:mute', { on }),
  },

  // ---- D-Argo: gallery ----
  media: {
    list: (kind, limit) => invoke('media:list', { kind, limit }),
    thumb: (kind, id) => invoke('media:thumb', { kind, id }),
    pull: (item) => invoke('media:pull', { item }),
    remove: (kind, id, mediaPath) => invoke('media:delete', { kind, id, path: mediaPath }),
  },

  // ---- D-Argo: location / geofence / lost-phone / unlock ----
  geo: {
    reverse: (lat, lon) => invoke('geo:reverse', { lat, lon }),
    geofences: () => invoke('geo:geofences'),
    saveGeofence: (fence) => invoke('geo:geofenceSave', { fence }),
    removeGeofence: (id) => invoke('geo:geofenceRemove', { id }),
    onEvent: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on('geofence:event', h); return () => ipcRenderer.removeListener('geofence:event', h); },
  },

  lost: {
    activate: () => invoke('lost:activate'),
    deactivate: () => invoke('lost:deactivate'),
    status: () => invoke('lost:status'),
    onLocation: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on('lost:location', h); return () => ipcRenderer.removeListener('lost:location', h); },
  },

  unlock: {
    get: () => invoke('unlock:get'),
    save: (type, value) => invoke('unlock:save', { type, value }),
    clear: () => invoke('unlock:clear'),
    run: () => invoke('unlock:run'),
  },

  // ---- D-Argo: accessibility UI tree & gestures ----
  a11y: {
    tree: () => invoke('a11y:tree'),
    tap: (index) => invoke('a11y:tap', { index }),
    gesture: (points, duration) => invoke('a11y:gesture', { points, duration }),
    global: (action) => invoke('a11y:global', { action }),
  },

  // ---- D-Argo: volume / clipboard / alarm / vibrate / MDM ----
  volume: {
    get: () => invoke('volume:get'),
    set: (stream, percent) => invoke('volume:set', { stream, percent }),
  },
  clipboard: {
    get: () => invoke('clipboard:get'),
    set: (text) => invoke('clipboard:set', { text }),
  },
  alarm: {
    start: () => invoke('alarm:start'),
    stop: () => invoke('alarm:stop'),
  },
  vibrate: (ms) => invoke('vibrate', { ms }),
  mdm: {
    status: () => invoke('mdm:status'),
    camera: (disabled) => invoke('mdm:camera', { disabled }),
    hide: (pkg, hidden = true) => invoke('mdm:hide', { pkg, hidden }),
    lock: () => invoke('mdm:lock'),
    reboot: () => invoke('mdm:reboot'),
  },

  // ---- D-Argo: storage, backups, boost, broadcast ----
  storage: {
    analyze: () => invoke('storage:analyze'),
    pullBackup: (remote) => invoke('backup:pull', { remote }),
    openBackups: (dir) => invoke('backup:openFolder', { dir }),
  },

  tools: {
    screenshot: () => invoke('tools:screenshot'),
    reboot: (mode) => invoke('tools:reboot', { mode }),
    boost: () => invoke('tools:boost'),
  },

  broadcast: {
    run: (type, value, serials) => invoke('broadcast:run', { type, value, serials }),
  },

  shell: (cmd) => invoke('shell:exec', { cmd }),
  logcat: (lines, filter) => invoke('logcat:dump', { lines, filter }),
  logcatStart: () => invoke('logcat:start'),
  logcatStop: () => invoke('logcat:stop'),
  onLogcatLine: (cb) => { const h = (_e, l) => cb(l); ipcRenderer.on('logcat:line', h); return () => ipcRenderer.removeListener('logcat:line', h); },
  onLogcatExit: (cb) => { const h = (_e, c) => cb(c); ipcRenderer.on('logcat:exit', h); return () => ipcRenderer.removeListener('logcat:exit', h); },

  onMirrorFrame: (cb) => { const h = (_e, f) => cb(f); ipcRenderer.on('mirror:frame', h); return () => ipcRenderer.removeListener('mirror:frame', h); },
  onMirrorStats: (cb) => { const h = (_e, s) => cb(s); ipcRenderer.on('mirror:stats', h); return () => ipcRenderer.removeListener('mirror:stats', h); },
  onMirrorError: (cb) => { const h = (_e, m) => cb(m); ipcRenderer.on('mirror:error', h); return () => ipcRenderer.removeListener('mirror:error', h); },
});
