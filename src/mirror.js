'use strict';

const { execFile } = require('child_process');
const { nativeImage } = require('electron');
const { findAdb, screenSize } = require('./adb');

/**
 * Screen mirroring over plain ADB: repeatedly captures `screencap -p`,
 * downscales to a lightweight JPEG and streams frames to the renderer.
 * No device-side app, root or scrcpy binary required.
 */
class Mirror {
  constructor(serial, onFrame, onError) {
    this.serial = serial;
    this.onFrame = onFrame;
    this.onError = onError;
    this.timer = null;
    this.stopped = false;
    this.busy = false;
    this.size = { width: 1080, height: 1920 };
    this.fps = 0;
    this.intervalMs = 220; // ~4.5 fps ceiling
    this.maxWidth = 480;
    this.quality = 72;
  }

  async start() {
    try {
      this.size = await screenSize(this.serial);
    } catch (_) { /* keep defaults */ }
    this.stopped = false;
    this._tick();
    this._statsTimer = setInterval(() => {
      this.onStats && this.onStats({ fps: this.fps, width: this.size.width, height: this.size.height });
      this.fps = 0;
    }, 1000);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this._statsTimer) clearInterval(this._statsTimer);
    this.timer = null;
  }

  _tick() {
    if (this.stopped) return;
    const started = Date.now();
    this._capture().then(
      (sent) => { if (sent) this.fps++; },
      (err) => { if (!this.stopped) this.onError && this.onError(String(err.message || err)); }
    ).finally(() => {
      if (this.stopped) return;
      const elapsed = Date.now() - started;
      this.timer = setTimeout(() => this._tick(), Math.max(0, this.intervalMs - elapsed));
    });
  }

  _capture() {
    if (this.busy) return Promise.resolve(false);
    this.busy = true;
    return new Promise((resolve, reject) => {
      execFile(
        findAdb(),
        ['-s', this.serial, 'exec-out', 'screencap', '-p'],
        { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 5000, windowsHide: true },
        (err, stdout) => {
          this.busy = false;
          if (err) return reject(err);
          if (!stdout || stdout.length < 16) return reject(new Error('empty screencap'));
          try {
            let img = nativeImage.createFromBuffer(stdout);
            if (img.isEmpty()) return reject(new Error('unsupported screencap image'));
            const { width, height } = img.getSize();
            if (width > this.maxWidth) {
              img = img.resize({ width: this.maxWidth, height: Math.round((height * this.maxWidth) / width), quality: 'good' });
            }
            const jpeg = img.toJPEG(this.quality);
            this.onFrame({
              dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
              deviceWidth: this.size.width,
              deviceHeight: this.size.height,
              ts: Date.now(),
            });
            resolve(true);
          } catch (e) {
            reject(e);
          }
        }
      );
    });
  }
}

module.exports = { Mirror };
