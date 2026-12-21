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
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground service exposing a tiny read-only JSON HTTP API on port 8765:
 *   GET /ping           heartbeat + device metadata
 *   GET /location       last known fix (GPS / network)
 *   GET /notifications  active notifications captured by NotifListener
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
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override public void onDestroy() {
        running = false;
        try { if (server != null) server.close(); } catch (Throwable ignored) {}
        try { if (locationManager != null && locationListener != null) locationManager.removeUpdates(locationListener); } catch (Throwable ignored) {}
        pool.shutdownNow();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    // ------------------------------------------------------------ foreground ---

    private void startForegroundCompat() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Agent service", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Keeps the Android Commander agent reachable on port " + PORT);
            nm.createNotificationChannel(ch);
        }
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_agent)
                .setContentTitle("Commander Agent running")
                .setContentText("Listening on port " + PORT)
                .setOngoing(true);
        Notification n = b.build();
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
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

    private void handle(Socket sock) {
        try {
            sock.setSoTimeout(4000);
            BufferedReader in = new BufferedReader(new InputStreamReader(sock.getInputStream(), StandardCharsets.UTF_8));
            String requestLine = in.readLine();
            if (requestLine == null) return;
            String[] parts = requestLine.split(" ");
            String path = parts.length > 1 ? parts[1] : "/";
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            String h;
            while ((h = in.readLine()) != null && !h.isEmpty()) { /* drain headers */ }

            int status = 200;
            String body;
            if ("/ping".equals(path)) body = pingJson();
            else if ("/location".equals(path)) body = locationJson();
            else if ("/notifications".equals(path)) body = NotifListener.snapshotJson();
            else { status = 404; body = "{\"error\":\"not_found\"}"; }

            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            OutputStream out = sock.getOutputStream();
            String head = "HTTP/1.1 " + status + (status == 200 ? " OK" : " Not Found") + "\r\n"
                    + "Content-Type: application/json; charset=utf-8\r\n"
                    + "Content-Length: " + bytes.length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(head.getBytes(StandardCharsets.UTF_8));
            out.write(bytes);
            out.flush();
        } catch (Throwable ignored) {
        } finally {
            try { sock.close(); } catch (Throwable ignored) {}
        }
    }

    private String pingJson() {
        int level = -1;
        try {
            BatteryManager bm = (BatteryManager) getSystemService(Context.BATTERY_SERVICE);
            level = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        } catch (Throwable ignored) {}
        return "{\"ok\":true,\"agent\":\"android-commander-agent\",\"version\":1"
                + ",\"model\":" + Json.str(Build.MODEL)
                + ",\"manufacturer\":" + Json.str(Build.MANUFACTURER)
                + ",\"android\":" + Json.str(Build.VERSION.RELEASE)
                + ",\"sdk\":" + Build.VERSION.SDK_INT
                + ",\"battery\":" + level
                + ",\"ip\":" + Json.str(wifiIp())
                + ",\"port\":" + PORT
                + ",\"locationPermission\":" + hasLocationPermission()
                + ",\"notificationAccess\":" + NotifListener.isConnected()
                + ",\"notificationCount\":" + NotifListener.count()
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
