'use strict';

const net = require('net');
const agent = require('./agent');

/**
 * Desktop end of the walkie-talkie PCM bridge. The phone exposes raw
 * 16 kHz mono 16-bit PCM on port 8766 (forwarded to 127.0.0.1:18766):
 *   write()  -> streamed to the phone's AudioTrack (ALARM usage / speaker)
 *   'data'   -> phone mic samples streamed back for playback on the PC
 */
class Walkie {
  constructor(onStatus, onAudio) {
    this.onStatus = onStatus || (() => {});
    this.onAudio = onAudio || (() => {});
    this.sock = null;
    this.serial = null;
    this.connected = false;
    this.txBytes = 0;
    this.rxBytes = 0;
  }

  async start(serial, win) {
    await agent.bind(serial);
    this.stop();
    this.serial = serial;
    this.txBytes = 0;
    this.rxBytes = 0;
    return new Promise((resolve) => {
      const ep = agent.netEndpoint();
      const sock = net.connect({ host: ep.host, port: ep.walkiePort });
      this.sock = sock;
      let settled = false;
      const done = (status) => {
        if (!settled) { settled = true; resolve(status); }
      };
      sock.on('connect', () => {
        this.connected = true;
        try { sock.setNoDelay(true); } catch (_) {}
        this.emit('connected', { serial });
        done({ ok: true });
      });
      sock.on('data', (buf) => {
        this.rxBytes += buf.length;
        this.emit('audio', buf);
      });
      sock.on('error', (err) => {
        this.connected = false;
        this.emit('error', { message: String(err.message || err) });
        done({ ok: false, error: String(err.message || err) });
      });
      sock.on('close', () => {
        if (this.sock === sock) {
          this.sock = null;
          this.connected = false;
          this.emit('closed', {});
        }
      });
      setTimeout(() => { if (!this.connected) done({ ok: false, error: 'walkie bridge timeout (is the agent running?)' }); }, 3500);
    });
  }

  emit(type, payload) {
    if (type === 'audio') { this.onAudio(payload); return; }
    this.onStatus(type, payload);
  }

  send(buffer) {
    if (!this.sock || !this.connected) return false;
    try {
      const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
      this.sock.write(buf);
      this.txBytes += buf.length;
      return true;
    } catch (_) { return false; }
  }

  stop() {
    const s = this.sock;
    this.sock = null;
    this.connected = false;
    if (s) { try { s.destroy(); } catch (_) {} }
  }

  stats() {
    return { connected: this.connected, serial: this.serial, txBytes: this.txBytes, rxBytes: this.rxBytes };
  }
}

module.exports = { Walkie };
