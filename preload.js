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
  },

  notifications: () => invoke('notifications:list'),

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

  shell: (cmd) => invoke('shell:exec', { cmd }),
  logcat: (lines, filter) => invoke('logcat:dump', { lines, filter }),
  logcatStart: () => invoke('logcat:start'),
  logcatStop: () => invoke('logcat:stop'),
  onLogcatLine: (cb) => { const h = (_e, l) => cb(l); ipcRenderer.on('logcat:line', h); return () => ipcRenderer.removeListener('logcat:line', h); },
  onLogcatExit: (cb) => { const h = (_e, c) => cb(c); ipcRenderer.on('logcat:exit', h); return () => ipcRenderer.removeListener('logcat:exit', h); },

  tools: {
    screenshot: () => invoke('tools:screenshot'),
    reboot: (mode) => invoke('tools:reboot', { mode }),
  },

  onMirrorFrame: (cb) => { const h = (_e, f) => cb(f); ipcRenderer.on('mirror:frame', h); return () => ipcRenderer.removeListener('mirror:frame', h); },
  onMirrorStats: (cb) => { const h = (_e, s) => cb(s); ipcRenderer.on('mirror:stats', h); return () => ipcRenderer.removeListener('mirror:stats', h); },
  onMirrorError: (cb) => { const h = (_e, m) => cb(m); ipcRenderer.on('mirror:error', h); return () => ipcRenderer.removeListener('mirror:error', h); },
});
