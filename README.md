# Android Commander

Desktop console (Electron, Windows/macOS/Linux) that **tracks and controls an Android device** through ADB — no root and no phone-side app required for USB or Wi-Fi use. Night-ops "cyberdeck" UI with live mirror, telemetry readout and streaming logcat.

## Features

| Tab | What it does |
| --- | --- |
| **Mirror & Control** | Live screen mirror (`adb exec-out screencap` streamed as JPEG, 1–5 fps) with quality presets (Smooth / Balanced / Sharp), FPS sparkline and fullscreen stage (`Esc`), click = tap, drag = swipe, text typing, full key pad (Back/Home/Recents/Menu/D-pad/Enter/Del/Vol/Power/Wake/Sleep), quick actions (open URL, unlock, screenshot). |
| **Tracking** | Auto-refreshing (3 s) device snapshot with a terminal-style live readout: model/Android/serial/uptime, battery %, status/health/temp/voltage, screen state, foreground app + activity, network interfaces/IP, live RX/TX traffic rate, mobile-data & airplane flags, storage per mount, memory, real GPS via the Companion Agent — plus a **24 h battery/thermal history chart** (sampled by the background engine) and a **GPS trail map** with distance travelled. |
| **Apps** | Lists third-party packages with running/enabled state. Install APK, launch, force-stop, clear data, view details (`dumpsys package`), **export APK to PC** (`pm path` + pull), uninstall. |
| **Files** | Browse device folders, pull/push files via native file dialogs, create folders, delete, and **edit text files on the device** in a built-in editor (reads up to 512 KB, writes back via `adb push`). |
| **Notifications** | Live notification list — full content via the Companion Agent listener, or best-effort `dumpsys notification` fallback. **OTP/verification codes are detected automatically** and shown as a one-tap copy chip. |
| **Shell & Logcat** | Live `adb shell` with command history, plus streaming logcat (`adb logcat -T 60`) with filter, dump and clear. |
| **Tools** | Screenshot to PC, lock/wake, reboot (normal / recovery / bootloader), media keys, **Companion Agent install & setup**. |
| **Controls** *(Argo-inspired)* | Remote device settings dashboard: brightness slider + auto-brightness, screen timeout, font scale, animation scale, auto-rotate, and radio toggles (Wi-Fi, Bluetooth, mobile data, airplane mode, location) via `settings`/`svc`/`cmd`, plus 10 quick key commands (lock, wake, home, back, recents, shade, volume, mute, play/pause). |
| **Automations** *(Argo-inspired)* | IF → THEN rules evaluated every 15 s by the desktop engine: conditions (battery ≤/≥, battery temperature ≥, charger connected/disconnected, screen on/off, storage ≥ %, memory available ≤ %) → actions (desktop notification, save screenshot to PC, send key event, open URL on device, run ADB shell command), per-rule cooldowns, 6 one-click templates, enable/pause, edit, run-now, delete. Also shows the **command audit log** of every action taken through the app. |
| **LAN Scanner** *(Argo-inspired)* | Shows this PC's LAN interfaces, sweeps the local `/24` with parallel pings, enriches hosts with ARP MAC, reverse DNS and common open ports (ADB `5555`, Companion Agent `8765`, Web `80`/`443`/`8080`, SSH `22`), with one-click **Ping**, **ADB connect** and agent endpoint links. |

### Background engine & persistence

While the app is open, a desktop-side engine ticks every **15 seconds** for the selected device:

1. Takes a batched snapshot and queries the Companion Agent (if online) for a GPS fix.
2. Appends a telemetry sample (battery %, temperature, voltage, screen state, memory/storage use — at most one per ~30 s) and a GPS trail point (when moved, at most one per ~15 s). History is kept for 24 h and can be cleared from the Tracking tab / command palette.
3. Evaluates all enabled automation rules, applies cooldowns, runs matching actions, records them in the audit log and pushes a toast + desktop notification where relevant.

Data lives under Electron's `userData/commander-data/` as small JSON files (`telemetry.json`, `automations.json`, `audit.json`; the audit log keeps the latest 400 entries).

### Keyboard & palette

- `Ctrl+K` — command palette (every navigation and device action, live-filtered, `↑`/`↓` + `Enter`).
- `1`–`9`, `0` — jump to a tab (ignored while typing in an input).
- `Esc` — close palette, then exit the fullscreen mirror stage.

The bottom status line always shows device state: mirror/active tab, agent status, foreground app, last sync time.

## Companion Agent (on-device app)

The optional companion APK (`companion/AndroidCommanderAgent.apk`, source in `companion/`) unlocks what shell-only ADB cannot:

- **Real location** — GPS/network fix via `LocationManager` (`GET /location`)
- **Real notification content** — via a `NotificationListenerService` (`GET /notifications`); shell `dumpsys` is redacted on Android 12+
- **Heartbeat** — `/ping` with model, battery, IP, permission state

It runs a foreground service listening on port **8765**; the desktop app reaches it through `adb forward tcp:18765 tcp:8765` (works over USB and Wi-Fi ADB) or directly at `http://<phone-ip>:8765`.

**Install from the desktop app:** Tools → *Install & set up agent* (installs the bundled APK, grants location + notification permissions via `pm grant`, allows the notification listener via `cmd notification allow_listener`, and opens the app). On the phone you can also open **Commander Agent** to see live status and buttons.

**Rebuild the APK** (no Gradle; uses Android SDK build-tools 36 + Android Studio's JBR):

```powershell
cd companion
powershell -ExecutionPolicy Bypass -File .\build.ps1            # build + install on connected device
powershell -ExecutionPolicy Bypass -File .\build.ps1 -SkipInstall  # build only
```

**PC install:** run `start.cmd` (or the Desktop / Start Menu shortcut *Android Commander*) — the shortcut points at the project's Electron binary, so keep the project folder where it is.

## Connection methods

- **USB** — enable *USB debugging* in Developer options, plug in, accept the RSA prompt.
- **Wi-Fi (same LAN)** — with USB connected press **Connect / Pair → Enable Wi-Fi ADB** (`adb tcpip 5555` + `adb connect <phone-ip>:5555`), then unplug. Or on Android 11+ use *Wireless debugging → Pair device with pairing code* and the **Pair** fields, then Connect using the Wireless-debugging IP:port shown on the phone.
- **Remote over internet / mobile data** — plain ADB cannot cross carrier NAT. Reach the phone via a VPN/tunnel (e.g. Tailscale) and use the Connect field with that IP:port. True mobile-data relay (agent dialing out to a relay server) is not built yet. Note: the Companion Agent's HTTP endpoint *is* reachable from any network once the phone is reachable (LAN, hotspot, VPN, port-forward).
- **Location** requires the phone's Location toggle to be ON. If the toggle is off, the agent reports `no_fix` until it is enabled.

## Run

```powershell
cd android-commander
npm install        # downloads Electron
npm start          # or double-click start.cmd
```

Requires `adb` from the Android SDK (`%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe` is auto-detected) or on PATH; override with `ADB_PATH` env var.

## Honest limits

- `input text` is ASCII-only (Android's input injector limitation); non-ASCII typing needs a device-side IME/app.
- Screen mirroring uses PNG `screencap` polling, so frame rate is ~1–3 fps on USB (lower on Wi-Fi/emulator) and no audio. A scrcpy-based high-FPS mode is a possible upgrade.
- Location and real-time notification content are restricted by Android for shell-only access (no root). The bundled **Companion Agent** (`companion/`) supplies both over its local HTTP endpoint.
- Pinch/multi-touch gestures and drag-and-drop from PC to device screen are not implemented; single-pointer tap/swipe are.
- Radio toggles in **Controls** (`svc`/`cmd`) work on most devices but some OEM builds restrict Bluetooth/mobile-data/airplane-mode changes for shell users; the UI re-reads the device after each change so a refused toggle simply snaps back.
- **Automations** are evaluated desktop-side while Android Commander is running (it is not an on-device background service), and the LAN scanner sweeps the `/24` around this PC's first non-loopback IPv4 interface.
- Tested on Windows 11 with an Android 17 (API 37) emulator and a physical Xiaomi 25053RT47C over Wi-Fi ADB (Android 17, API 37).
