package com.pramod.androidcommander.agent;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/** Status screen + one-tap setup for the Android Commander agent. */
public class MainActivity extends Activity {
    private static final int REQ_PERMS = 101;

    private TextView statusView;
    private TextView logView;
    private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable refresher = new Runnable() {
        @Override public void run() {
            refresh();
            handler.postDelayed(this, 1500);
        }
    };

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.parseColor("#0B0F14"));
        scroll.setFillViewport(true);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(22);
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Commander Agent");
        title.setTextColor(Color.parseColor("#E6EDF6"));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("Android Commander companion • v1");
        subtitle.setTextColor(Color.parseColor("#8B9BB4"));
        subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        subtitle.setPadding(0, dp(4), 0, dp(18));
        root.addView(subtitle);

        statusView = new TextView(this);
        statusView.setTextColor(Color.parseColor("#DCE7F5"));
        statusView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        statusView.setTypeface(Typeface.MONOSPACE);
        statusView.setLineSpacing(dp(3), 1f);
        statusView.setPadding(dp(14), dp(12), dp(14), dp(12));
        statusView.setBackgroundColor(Color.parseColor("#111722"));
        root.addView(statusView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        addGap(root, 16);
        addButton(root, "1. Start agent service", true, new View.OnClickListener() {
            @Override public void onClick(View v) { startAgent(); refresh(); }
        });
        addButton(root, "2. Grant location + notification permissions", false, new View.OnClickListener() {
            @Override public void onClick(View v) { requestMissingPermissions(); }
        });
        addButton(root, "3. Enable notification access (opens Android settings)", false, new View.OnClickListener() {
            @Override public void onClick(View v) {
                try {
                    startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
                } catch (Throwable t) {
                    setLog("Could not open notification access settings: " + t);
                }
            }
        });
        addButton(root, "Stop agent service", false, new View.OnClickListener() {
            @Override public void onClick(View v) {
                stopService(new Intent(MainActivity.this, AgentService.class));
                refresh();
            }
        });
        addButton(root, "Refresh status", false, new View.OnClickListener() {
            @Override public void onClick(View v) { refresh(); }
        });

        addGap(root, 16);
        logView = new TextView(this);
        logView.setTextColor(Color.parseColor("#8B9BB4"));
        logView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        logView.setPadding(0, dp(6), 0, 0);
        root.addView(logView);

        scroll.addView(root);
        setContentView(scroll);

        if (!AgentService.isRunning()) startAgent();
    }

    @Override protected void onResume() {
        super.onResume();
        handler.removeCallbacks(refresher);
        handler.post(refresher);
    }

    @Override protected void onPause() {
        super.onPause();
        handler.removeCallbacks(refresher);
    }

    private void startAgent() {
        try {
            Intent svc = new Intent(this, AgentService.class);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc);
            else startService(svc);
        } catch (Throwable t) {
            setLog("Failed to start service: " + t);
        }
    }

    private void requestMissingPermissions() {
        List<String> need = new ArrayList<String>();
        if (checkSelfPermission("android.permission.ACCESS_FINE_LOCATION") != PackageManager.PERMISSION_GRANTED) {
            need.add("android.permission.ACCESS_FINE_LOCATION");
            need.add("android.permission.ACCESS_COARSE_LOCATION");
        }
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            need.add("android.permission.POST_NOTIFICATIONS");
        }
        if (need.isEmpty()) {
            setLog("All runtime permissions are already granted.");
            return;
        }
        requestPermissions(need.toArray(new String[need.size()]), REQ_PERMS);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        setLog("Permission dialog finished. Restarting agent service to apply.");
        stopService(new Intent(this, AgentService.class));
        startAgent();
        refresh();
    }

    private boolean listenerEnabledInSettings() {
        try {
            String flat = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
            return flat != null && flat.contains(getPackageName());
        } catch (Throwable t) {
            return false;
        }
    }

    private void refresh() {
        boolean running = AgentService.isRunning();
        boolean loc = checkSelfPermission("android.permission.ACCESS_FINE_LOCATION") == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission("android.permission.ACCESS_COARSE_LOCATION") == PackageManager.PERMISSION_GRANTED;
        boolean listenerGranted = listenerEnabledInSettings();
        boolean listenerLive = NotifListener.isConnected();
        String ip = AgentService.wifiIp();

        StringBuilder sb = new StringBuilder();
        sb.append("Service        : ").append(running ? "RUNNING" : "stopped").append('\n');
        sb.append("Endpoint       : ").append(running && ip != null ? "http://" + ip + ":" + AgentService.PORT : (running ? "port " + AgentService.PORT : "—")).append('\n');
        sb.append("Location perm  : ").append(loc ? "granted" : "NOT granted").append('\n');
        sb.append("Notif. access  : ").append(listenerGranted ? "allowed" : "not allowed")
                .append(listenerGranted ? (listenerLive ? " (connected)" : " (waiting for connection)") : "").append('\n');
        sb.append("Notifications  : ").append(NotifListener.count()).append(" captured").append('\n');
        sb.append("Device         : ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL)
                .append(" / Android ").append(Build.VERSION.RELEASE).append('\n');
        sb.append("API paths      : /ping  /location  /notifications");
        statusView.setText(sb.toString());
    }

    private void setLog(String msg) {
        if (logView != null) logView.setText(msg);
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private void addGap(LinearLayout root, int dp) {
        View v = new View(this);
        root.addView(v, new LinearLayout.LayoutParams(1, dp(dp)));
    }

    private void addButton(LinearLayout root, String label, boolean primary, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setOnClickListener(l);
        if (primary) {
            b.setBackgroundColor(Color.parseColor("#2563EB"));
            b.setTextColor(Color.WHITE);
        }
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(8);
        root.addView(b, lp);
    }
}
