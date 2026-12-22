package com.pramod.androidcommander.agent;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.UnsupportedEncodingException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground service exposing the D-Argo JSON HTTP API on port 8765.
 * Read-only telemetry + notifications plus control endpoints for camera,
 * recorders, SMS, calls, contacts, media, clipboard, accessibility gestures,
 * MDM and the walkie-talkie PCM bridge on port 8766.
 */
public class AgentService extends Service {
    static final String TAG = "ACAgent";
    static final int PORT = 8765;
    static final String CHANNEL_ID = "agent";
    static final int NOTIF_ID = 8701;

    private static volatile boolean running = false;

    private ServerSocket server;
    private Thread acceptThread;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private LocationManager locationManager;
    private LocationListener locationListener;
    private volatile Location lastLocation;

    static boolean isRunning() { return running; }

    @Override public void onCreate() {
        super.onCreate();
        running = true;
        startForegroundCompat();
        startLocationUpdates();
        startHttpServer();
        WalkieServer.start(this);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override public void onDestroy() {
        running = false;
        try { if (server != null) server.close(); } catch (Throwable ignored) {}
        try { if (locationManager != null && locationListener != null) locationManager.removeUpdates(locationListener); } catch (Throwable ignored) {}
        WalkieServer.stop();
        try { CameraHelper.close(); } catch (Throwable ignored) {}
        try { LocalApi.alarmStop(this); } catch (Throwable ignored) {}
        pool.shutdownNow();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    // ------------------------------------------------------------ foreground ---

    private void startForegroundCompat() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "D-Argo agent service", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Keeps the D-Argo agent reachable on port " + PORT);
            nm.createNotificationChannel(ch);
        }
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_agent)
                .setContentTitle("D-Argo Agent running")
                .setContentText("Listening on ports " + PORT + " / " + WalkieServer.PORT)
                .setOngoing(true);
        Notification n = b.build();
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                try {
                    int all = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                            | ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
                            | ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                            | ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
                    startForeground(NOTIF_ID, n, all);
                } catch (Throwable t) {
                    Log.w(TAG, "startForeground(all types) failed: " + t);
                    startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
                }
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Throwable t) {
            Log.w(TAG, "startForeground failed: " + t);
        }
    }

    // --------------------------------------------------------------- location ---

    private void startLocationUpdates() {
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (locationManager == null) return;
        if (!hasLocationPermission()) return;
        lastLocation = bestLastKnown();
        locationListener = new LocationListener() {
            @Override public void onLocationChanged(Location l) {
                if (l != null) lastLocation = l;
            }
            @Override public void onProviderEnabled(String provider) {}
            @Override public void onProviderDisabled(String provider) {}
        };
        try {
            locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 2000L, 0f, locationListener, Looper.getMainLooper());
        } catch (Throwable t) { Log.w(TAG, "gps: " + t); }
        try {
            locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 5000L, 0f, locationListener, Looper.getMainLooper());
        } catch (Throwable t) { Log.w(TAG, "network: " + t); }
    }

    private Location bestLastKnown() {
        Location best = null;
        try {
            List<String> providers = locationManager.getProviders(true);
            for (String p : providers) {
                Location l = locationManager.getLastKnownLocation(p);
                if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
            }
        } catch (Throwable ignored) {}
        return best;
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission("android.permission.ACCESS_FINE_LOCATION") == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission("android.permission.ACCESS_COARSE_LOCATION") == PackageManager.PERMISSION_GRANTED;
    }

    // ------------------------------------------------------------------ HTTP ---

    private void startHttpServer() {
        acceptThread = new Thread(new Runnable() {
            @Override public void run() {
                try {
                    server = new ServerSocket();
                    server.setReuseAddress(true);
                    server.bind(new InetSocketAddress(PORT));
                    while (running) {
                        final Socket sock = server.accept();
                        pool.execute(new Runnable() {
                            @Override public void run() { handle(sock); }
                        });
                    }
                } catch (Throwable t) {
                    if (running) Log.w(TAG, "http server stopped: " + t);
                }
            }
        }, "agent-http");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    private static class Resp {
        int status;
        String type;
        byte[] body;
        Resp(int status, String type, byte[] body) { this.status = status; this.type = type; this.body = body; }
    }

    private static Resp json(String s) {
        return new Resp(200, "application/json; charset=utf-8", s.getBytes(StandardCharsets.UTF_8));
    }

    private static Resp jsonErr(String message) {
        return new Resp(200, "application/json; charset=utf-8", Json.err(message).getBytes(StandardCharsets.UTF_8));
    }

    private static Resp bin(byte[] data, String type) {
        if (data == null || data.length == 0) return null;
        return new Resp(200, type, data);
    }

    private static Map<String, String> parseQuery(String qs) {
        Map<String, String> map = new HashMap<String, String>();
        if (qs == null || qs.isEmpty()) return map;
        for (String pair : qs.split("&")) {
            int i = pair.indexOf('=');
            String k = i >= 0 ? pair.substring(0, i) : pair;
            String v = i >= 0 ? pair.substring(i + 1) : "";
            try {
                map.put(URLDecoder.decode(k, "UTF-8"), URLDecoder.decode(v, "UTF-8"));
            } catch (UnsupportedEncodingException ignored) {}
        }
        return map;
    }

    private static String q(Map<String, String> p, String key, String def) {
        String v = p.get(key);
        return v == null ? def : v;
    }

    private static int qi(Map<String, String> p, String key, int def) {
        try { return Integer.parseInt(q(p, key, String.valueOf(def)).trim()); } catch (Throwable t) { return def; }
    }

    private static boolean qb(Map<String, String> p, String key, boolean def) {
        String v = q(p, key, null);
        if (v == null) return def;
        return "1".equals(v) || "true".equalsIgnoreCase(v) || "on".equalsIgnoreCase(v) || "yes".equalsIgnoreCase(v);
    }

    private void handle(Socket sock) {
        try {
            sock.setSoTimeout(6000);
            BufferedReader in = new BufferedReader(new InputStreamReader(sock.getInputStream(), StandardCharsets.UTF_8));
            String requestLine = in.readLine();
            if (requestLine == null) return;
            String[] parts = requestLine.split(" ");
            String path = parts.length > 1 ? parts[1] : "/";
            String qs = "";
            int qm = path.indexOf('?');
            if (qm >= 0) {
                qs = path.substring(qm + 1);
                path = path.substring(0, qm);
            }
            String h;
            while ((h = in.readLine()) != null && !h.isEmpty()) { /* drain headers */ }
            Map<String, String> p = parseQuery(qs);

            Resp r = route(path, p);
            if (r == null) r = new Resp(404, "application/json; charset=utf-8", "{\"error\":\"not_found\"}".getBytes(StandardCharsets.UTF_8));

            OutputStream out = sock.getOutputStream();
            String head = "HTTP/1.1 " + r.status + " " + (r.status == 200 ? "OK" : r.status == 404 ? "Not Found" : "Error") + "\r\n"
                    + "Content-Type: " + r.type + "\r\n"
                    + "Content-Length: " + r.body.length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(head.getBytes(StandardCharsets.UTF_8));
            out.write(r.body);
            out.flush();
        } catch (Throwable ignored) {
        } finally {
            try { sock.close(); } catch (Throwable ignored) {}
        }
    }

    private Resp route(String path, Map<String, String> p) {
        try {
            if ("/ping".equals(path)) return json(pingJson());
            if ("/location".equals(path)) return json(locationJson());
            if ("/notifications".equals(path)) return json(NotifListener.snapshotJson());
            if ("/notification/reply".equals(path)) return json(NotifListener.reply(q(p, "key", ""), q(p, "text", "")));

            if ("/sms/list".equals(path)) return json(LocalApi.smsList(this, qi(p, "limit", 120)));
            if ("/sms/send".equals(path)) return json(LocalApi.smsSend(this, q(p, "to", ""), q(p, "text", "")));
            if ("/sms/read".equals(path)) return json(LocalApi.smsMarkRead(this, q(p, "ids", ""), qb(p, "read", true)));
            if ("/sms/delete".equals(path)) return json(LocalApi.smsDelete(this, q(p, "ids", "")));

            if ("/contacts".equals(path)) return json(LocalApi.contacts(this, qi(p, "limit", 300)));
            if ("/calls".equals(path)) return json(LocalApi.calls(this, qi(p, "limit", 120)));
            if ("/call/dial".equals(path)) return json(LocalApi.dial(this, q(p, "number", "")));
            if ("/call/answer".equals(path)) return json(LocalApi.answerCall(this));
            if ("/call/end".equals(path)) return json(LocalApi.endCall(this));
            if ("/call/speaker".equals(path)) return json(LocalApi.setSpeaker(this, qb(p, "on", true)));
            if ("/call/mute".equals(path)) return json(LocalApi.setMicMute(this, qb(p, "on", true)));

            if ("/media/list".equals(path)) return json(LocalApi.mediaList(this, q(p, "kind", "images"), qi(p, "limit", 80)));
            if ("/media/thumb".equals(path)) {
                byte[] b = LocalApi.mediaThumb(this, q(p, "kind", "images"), qi(p, "id", 0));
                return b == null ? null : bin(b, "image/jpeg");
            }
            if ("/media/delete".equals(path)) return json(LocalApi.mediaDelete(this, q(p, "kind", "images"), qi(p, "id", 0)));

            if ("/camera/list".equals(path)) return json(CameraHelper.listJson());
            if ("/camera/open".equals(path)) return json(CameraHelper.open(q(p, "lens", "back")));
            if ("/camera/frame".equals(path)) {
                byte[] f = CameraHelper.frame();
                return f == null ? new Resp(404, "application/json; charset=utf-8", "{\"error\":\"no_frame\"}".getBytes(StandardCharsets.UTF_8)) : bin(f, "image/jpeg");
            }
            if ("/camera/close".equals(path)) return json(CameraHelper.close());
            if ("/camera/photo".equals(path)) {
                byte[] b = CameraHelper.photo(q(p, "lens", ""));
                return b == null ? jsonErr("photo capture failed") : bin(b, "image/jpeg");
            }
            if ("/camera/record/start".equals(path)) return json(CameraHelper.startVideo(this, q(p, "lens", "")));
            if ("/camera/record/stop".equals(path)) return json(CameraHelper.stopVideo());
            if ("/camera/torch".equals(path)) return json(CameraHelper.torch(qb(p, "on", true), this));
            if ("/camera/zoom".equals(path)) return json(CameraHelper.zoom(qi(p, "percent", 100)));

            if ("/recorder/voice/start".equals(path)) return json(LocalApi.voiceStart(this));
            if ("/recorder/voice/stop".equals(path)) return json(LocalApi.voiceStop());

            if ("/alarm/start".equals(path)) return json(LocalApi.alarmStart(this));
            if ("/alarm/stop".equals(path)) return json(LocalApi.alarmStop(this));
            if ("/vibrate".equals(path)) return json(LocalApi.vibrate(this, qi(p, "ms", 500)));
            if ("/volume/get".equals(path)) return json(LocalApi.volumeGet(this));
            if ("/volume/set".equals(path)) return json(LocalApi.volumeSet(this, q(p, "stream", "music"), qi(p, "percent", 50)));

            if ("/clipboard/get".equals(path)) return json(LocalApi.clipboardGet(this));
            if ("/clipboard/set".equals(path)) return json(LocalApi.clipboardSet(this, q(p, "text", "")));

            if ("/a11y/tree".equals(path)) return json(DArgoA11y.treeJson());
            if ("/a11y/tap".equals(path)) return json(DArgoA11y.tapNode(qi(p, "index", -1)));
            if ("/a11y/gesture".equals(path)) return json(DArgoA11y.gesturePoints(q(p, "points", ""), qi(p, "duration", 0)));
            if ("/a11y/global".equals(path)) return json(DArgoA11y.globalAction(q(p, "action", "home")));

            if ("/mdm/status".equals(path)) return json(LocalApi.mdmStatus(this));
            if ("/mdm/camera".equals(path)) return json(LocalApi.mdmCamera(this, qb(p, "disabled", true)));
            if ("/mdm/hide".equals(path)) return json(LocalApi.mdmHideApp(this, q(p, "pkg", ""), qb(p, "hidden", true)));
            if ("/mdm/lock".equals(path)) return json(LocalApi.mdmLock(this));
            if ("/mdm/reboot".equals(path)) return json(LocalApi.mdmReboot(this));
        } catch (Throwable t) {
            return jsonErr("agent error: " + t);
        }
        return null;
    }

    private String pingJson() {
        int level = -1;
        try {
            BatteryManager bm = (BatteryManager) getSystemService(Context.BATTERY_SERVICE);
            level = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        } catch (Throwable ignored) {}
        return "{\"ok\":true,\"agent\":\"d-argo-agent\",\"version\":2"
                + ",\"model\":" + Json.str(Build.MODEL)
                + ",\"manufacturer\":" + Json.str(Build.MANUFACTURER)
                + ",\"android\":" + Json.str(Build.VERSION.RELEASE)
                + ",\"sdk\":" + Build.VERSION.SDK_INT
                + ",\"battery\":" + level
                + ",\"ip\":" + Json.str(wifiIp())
                + ",\"port\":" + PORT
                + ",\"walkiePort\":" + WalkieServer.PORT
                + ",\"locationPermission\":" + hasLocationPermission()
                + ",\"notificationAccess\":" + NotifListener.isConnected()
                + ",\"notificationCount\":" + NotifListener.count()
                + ",\"accessibility\":" + DArgoA11y.isConnected()
                + ",\"walkie\":" + WalkieServer.isRunning()
                + ",\"cameraRecording\":" + CameraHelper.isRecording()
                + ",\"voiceRecording\":" + LocalApi.isVoiceRecording()
                + "}";
    }

    private String locationJson() {
        Location l = lastLocation;
        if (l == null) {
            try {
                l = bestLastKnown();
                if (l != null) lastLocation = l;
            } catch (Throwable ignored) {}
        }
        if (l == null) {
            return "{\"ok\":false,\"error\":\"no_fix\",\"permission\":" + hasLocationPermission() + "}";
        }
        return "{\"ok\":true"
                + ",\"lat\":" + String.format(Locale.US, "%.6f", l.getLatitude())
                + ",\"lon\":" + String.format(Locale.US, "%.6f", l.getLongitude())
                + ",\"accuracy\":" + (l.hasAccuracy() ? String.format(Locale.US, "%.1f", l.getAccuracy()) : "-1")
                + ",\"provider\":" + Json.str(l.getProvider())
                + ",\"time\":" + l.getTime()
                + ",\"ageMs\":" + Math.max(0L, System.currentTimeMillis() - l.getTime())
                + "}";
    }

    static String wifiIp() {
        String fallback = null;
        try {
            Enumeration<NetworkInterface> ifs = NetworkInterface.getNetworkInterfaces();
            while (ifs != null && ifs.hasMoreElements()) {
                NetworkInterface ni = ifs.nextElement();
                if (!ni.isUp() || ni.isLoopback()) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (a instanceof Inet4Address && !a.isLoopbackAddress()) {
                        String ip = a.getHostAddress();
                        if (ni.getName().startsWith("wlan")) return ip;
                        if (fallback == null) fallback = ip;
                    }
                }
            }
        } catch (Throwable ignored) {}
        return fallback;
    }
}
