'use strict';

const os = require('os');
const net = require('net');
const dns = require('dns');
const { execFile } = require('child_process');

const PROBE_PORTS = [5555, 8765, 80, 443, 8080, 22];
const PORT_LABELS = { 5555: 'ADB', 8765: 'Agent', 80: 'Web', 443: 'HTTPS', 8080: 'Web', 22: 'SSH' };
const CONCURRENCY = 64;

function run(cmd, args, timeout = 4000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => {
      resolve(String(stdout || ''));
    });
  });
}

/** IPv4 LAN interfaces on this PC (skip loopback / link-local). */
function localInterfaces() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue;
      out.push({ name, ip: a.address, netmask: a.netmask, mac: a.mac, cidr: a.cidr || null });
    }
  }
  return out;
}

function parsePingMs(out) {
  const m = String(out).match(/time[=<]\s*([\d.]+)\s*ms/i) || String(out).match(/Average = (\d+)ms/i);
  return m ? Number(m[1]) : null;
}

async function pingDetailed(ip) {
  const target = String(ip || '').trim();
  if (!/^[a-zA-Z0-9.:-]+$/.test(target)) throw new Error('Invalid host');
  const isWin = process.platform === 'win32';
  const args = isWin ? ['-n', '1', '-w', '1200', target] : ['-c', '1', '-W', '2', target];
  const out = await run('ping', args, 3000);
  const ok = /ttl[=:]\s*\d+/i.test(out);
  return { ip: target, ok, ms: ok ? parsePingMs(out) : null };
}

async function pingHost(ip) {
  const isWin = process.platform === 'win32';
  const args = isWin ? ['-n', '1', '-w', '350', ip] : ['-c', '1', '-W', '1', ip];
  const out = await run('ping', args, 1200);
  return /ttl[=:]\s*\d+/i.test(out);
}

function probePort(ip, port, timeout = 350) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: ip, port });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (_) {}
      resolve(v);
    };
    sock.setTimeout(timeout, () => finish(false));
    sock.on('connect', () => finish(true));
    sock.on('error', () => finish(false));
  });
}

async function arpTable() {
  const out = await run('arp', ['-a'], 4000);
  const map = {};
  for (const line of out.split(/\r?\n/)) {
    const win = line.match(/(\d+\.\d+\.\d+\.\d+)\s+([0-9a-fA-F]{2}[-:][0-9a-fA-F]{2}[-:][0-9a-fA-F]{2}[-:][0-9a-fA-F]{2}[-:][0-9a-fA-F]{2}[-:][0-9a-fA-F]{2})/);
    if (win) { map[win[1]] = win[2].toLowerCase().replace(/-/g, ':'); continue; }
    const unix = line.match(/\((\d+\.\d+\.\d+\.\d+)\)\s+at\s+([0-9a-fA-F:]{17})/);
    if (unix) { map[unix[1]] = unix[2].toLowerCase(); continue; }
  }
  return map;
}

function reverseDns(ip) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, 700);
    dns.reverse(ip, (err, names) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(!err && names && names.length ? names[0] : null);
    });
  });
}

/** Sweep the local /24 with parallel pings, enrich hosts with ARP, DNS and common ports. */
async function scan() {
  const ifaces = localInterfaces();
  const iface = ifaces[0];
  if (!iface) throw new Error('No LAN interface found on this PC.');
  const base = iface.ip.split('.').slice(0, 3).join('.');
  const self = iface.ip;

  const ips = [];
  for (let i = 1; i <= 254; i++) ips.push(`${base}.${i}`);

  const alive = new Set();
  let idx = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, ips.length) }, async () => {
    while (idx < ips.length) {
      const ip = ips[idx++];
      if (await pingHost(ip)) alive.add(ip);
    }
  });
  await Promise.all(workers);
  alive.add(self);

  const arp = await arpTable();
  const hosts = await Promise.all(Array.from(alive).map(async (ip) => {
    const ports = [];
    await Promise.all(PROBE_PORTS.map(async (p) => { if (await probePort(ip, p)) ports.push(p); }));
    const hostname = ip === self ? os.hostname() : await reverseDns(ip);
    return {
      ip,
      self: ip === self,
      mac: arp[ip] || null,
      hostname: hostname || null,
      ports: ports.sort((a, b) => a - b),
    };
  }));

  hosts.sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  return { interface: iface, hosts, scannedAt: Date.now() };
}

module.exports = { localInterfaces, pingDetailed, scan, PORT_LABELS };
