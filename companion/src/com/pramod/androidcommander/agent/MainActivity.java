package com.pramod.androidcommander.agent;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/** Compact terminal-style status + control deck for the D-Argo companion agent. */
public class MainActivity extends Activity {
    private static final int REQ_PERMS = 101;
    private static final int C_BG = Color.parseColor("#020604");
    private static final int C_PANEL = Color.parseColor("#06110b");
    private static final int C_PANEL_2 = Color.parseColor("#08170e");
    private static final int C_LINE = Color.parseColor("#123a23");
    private static final int C_GREEN = Color.parseColor("#39ff14");
    private static final int C_GREEN_SOFT = Color.parseColor("#8dff9a");
    private static final int C_DIM = Color.parseColor("#4f8a63");
    private static final int C_OFF = Color.parseColor("#24312a");
    private static final int C_RED = Color.parseColor("#ff4d5e");

    private static final String[] RUNTIME_PERMS = {
            "android.permission.ACCESS_FINE_LOCATION",
            "android.permission.ACCESS_COARSE_LOCATION",
            "android.permission.ACCESS_BACKGROUND_LOCATION",
            "android.permission.POST_NOTIFICATIONS",
            "android.permission.CAMERA",
            "android.permission.RECORD_AUDIO",
            "android.permission.READ_SMS",
            "android.permission.SEND_SMS",
            "android.permission.READ_CONTACTS",
            "android.permission.READ_CALL_LOG",
            "android.permission.CALL_PHONE",
            "android.permission.ANSWER_PHONE_CALLS",
            "android.permission.READ_PHONE_STATE",
            "android.permission.READ_MEDIA_IMAGES",
            "android.permission.READ_MEDIA_VIDEO",
            "android.permission.READ_MEDIA_AUDIO",
            "android.permission.READ_EXTERNAL_STORAGE",
    };

    private TextView statusView;
    private TextView logView;
    private TextView svcState;
    private TextView svcSub;
    private TextView permState;
    private TextView permSub;
    private TextView notifState;
    private TextView notifSub;
    private TextView a11yState;
    private TextView a11ySub;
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
        scroll.setBackgroundColor(C_BG);
        scroll.setFillViewport(true);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(18);
        root.setPadding(pad, pad, pad, pad);

        // ---- header ----
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        TextView title = new TextView(this);
        title.setText("D-ARGO // AGENT NODE");
        title.setTextColor(C_GREEN);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
        title.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        title.setLetterSpacing(0.06f);
        titles.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("desktop bridge  ·  v2.0  ·  ports 8765 / 8766");
        subtitle.setTextColor(C_DIM);
        subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
        subtitle.setTypeface(Typeface.MONOSPACE);
        subtitle.setPadding(0, dp(3), 0, 0);
        titles.addView(subtitle);
        header.addView(titles, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView node = new TextView(this);
        node.setText("● NODE");
        node.setTextColor(C_GREEN_SOFT);
        node.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        node.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        node.setPadding(dp(9), dp(4), dp(9), dp(4));
        node.setBackground(rounded(20, Color.parseColor("#07180e"), C_LINE, 1));
        header.addView(node);
        root.addView(header);

        addGap(root, 14);

        // ---- status readout ----
        statusView = new TextView(this);
        statusView.setTextColor(C_GREEN_SOFT);
        statusView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        statusView.setTypeface(Typeface.MONOSPACE);
        statusView.setLineSpacing(dp(4), 1f);
        statusView.setPadding(dp(13), dp(11), dp(13), dp(11));
        statusView.setBackground(rounded(10, C_PANEL, C_LINE, 1));
        root.addView(statusView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        addGap(root, 14);

        TextView deckLabel = new TextView(this);
        deckLabel.setText("// CONTROL DECK");
        deckLabel.setTextColor(C_DIM);
        deckLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        deckLabel.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        deckLabel.setLetterSpacing(0.14f);
        deckLabel.setPadding(dp(2), 0, 0, dp(7));
        root.addView(deckLabel);

        // ---- compact toggle rows ----
        svcState = new TextView(this);
        svcSub = new TextView(this);
        addToggleRow(root, "01", "AGENT SERVICE", "foreground listener on 8765 / 8766", svcState, svcSub, new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (AgentService.isRunning()) stopService(new Intent(MainActivity.this, AgentService.class));
                else startAgent();
                handler.postDelayed(new Runnable() { @Override public void run() { refresh(); } }, 350);
            }
        });

        permState = new TextView(this);
        permSub = new TextView(this);
        addToggleRow(root, "02", "RUNTIME PERMISSIONS", "location · camera · mic · SMS · calls · media", permState, permSub, new View.OnClickListener() {
            @Override public void onClick(View v) { requestMissingPermissions(); }
        });

        notifState = new TextView(this);
        notifSub = new TextView(this);
        addToggleRow(root, "03", "NOTIFICATION ACCESS", "read live notifications · inline replies", notifState, notifSub, new View.OnClickListener() {
            @Override public void onClick(View v) {
                try { startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)); }
                catch (Throwable t) { setLog("Could not open notification access settings: " + t); }
            }
        });

        a11yState = new TextView(this);
        a11ySub = new TextView(this);
        addToggleRow(root, "04", "GESTURE ENGINE (A11Y)", "pattern unlock · UI tree · remote gestures", a11yState, a11ySub, new View.OnClickListener() {
            @Override public void onClick(View v) {
                try { startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); }
                catch (Throwable t) { setLog("Could not open accessibility settings: " + t); }
            }
        });

        addGap(root, 8);

        // ---- compact action bar ----
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        TextView restart = chipButton("↻ RESTART SERVICE", true);
        restart.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                stopService(new Intent(MainActivity.this, AgentService.class));
                startAgent();
                handler.postDelayed(new Runnable() { @Override public void run() { refresh(); } }, 500);
            }
        });
        TextView refresh = chipButton("⟳ REFRESH", false);
        refresh.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { refresh(); }
        });
        LinearLayout.LayoutParams lp1 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp1.rightMargin = dp(8);
        bar.addView(restart, lp1);
        bar.addView(refresh, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        root.addView(bar);

        addGap(root, 12);
        logView = new TextView(this);
        logView.setTextColor(C_DIM);
        logView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
        logView.setTypeface(Typeface.MONOSPACE);
        logView.setPadding(dp(2), 0, 0, 0);
        logView.setLineSpacing(dp(3), 1f);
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
        for (String perm : RUNTIME_PERMS) {
            if (Build.VERSION.SDK_INT < 33 && (perm.equals("android.permission.POST_NOTIFICATIONS")
                    || perm.equals("android.permission.READ_MEDIA_IMAGES")
                    || perm.equals("android.permission.READ_MEDIA_VIDEO")
                    || perm.equals("android.permission.READ_MEDIA_AUDIO"))) continue;
            if (Build.VERSION.SDK_INT >= 33 && perm.equals("android.permission.READ_EXTERNAL_STORAGE")) continue;
            try {
                if (checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED) need.add(perm);
            } catch (Throwable ignored) {}
        }
        if (need.isEmpty()) {
            setLog("ALL RUNTIME PERMISSIONS ALREADY GRANTED");
            return;
        }
        List<String> req = new ArrayList<String>();
        for (String perm : need) if (!perm.equals("android.permission.ACCESS_BACKGROUND_LOCATION")) req.add(perm);
        if (req.isEmpty()) req.add("android.permission.ACCESS_BACKGROUND_LOCATION");
        requestPermissions(req.toArray(new String[req.size()]), REQ_PERMS);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        setLog("PERMISSION DIALOG FINISHED · RESTARTING AGENT SERVICE");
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

    private boolean a11yEnabledInSettings() {
        try {
            String flat = Settings.Secure.getString(getContentResolver(), "enabled_accessibility_services");
            return flat != null && flat.contains(getPackageName());
        } catch (Throwable t) {
            return false;
        }
    }

    private int grantedCount() {
        int n = 0;
        for (String perm : RUNTIME_PERMS) {
            if (Build.VERSION.SDK_INT < 33 && (perm.equals("android.permission.POST_NOTIFICATIONS")
                    || perm.equals("android.permission.READ_MEDIA_IMAGES")
                    || perm.equals("android.permission.READ_MEDIA_VIDEO")
                    || perm.equals("android.permission.READ_MEDIA_AUDIO"))) continue;
            if (Build.VERSION.SDK_INT >= 33 && perm.equals("android.permission.READ_EXTERNAL_STORAGE")) continue;
            try { if (checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED) n++; } catch (Throwable ignored) {}
        }
        return n;
    }

    private int relevantPermCount() {
        int n = 0;
        for (String perm : RUNTIME_PERMS) {
            if (Build.VERSION.SDK_INT < 33 && (perm.equals("android.permission.POST_NOTIFICATIONS")
                    || perm.equals("android.permission.READ_MEDIA_IMAGES")
                    || perm.equals("android.permission.READ_MEDIA_VIDEO")
                    || perm.equals("android.permission.READ_MEDIA_AUDIO"))) continue;
            if (Build.VERSION.SDK_INT >= 33 && perm.equals("android.permission.READ_EXTERNAL_STORAGE")) continue;
            n++;
        }
        return n;
    }

    private void refresh() {
        boolean running = AgentService.isRunning();
        boolean listenerGranted = listenerEnabledInSettings();
        boolean listenerLive = NotifListener.isConnected();
        boolean a11ySetting = a11yEnabledInSettings();
        boolean a11y = DArgoA11y.isConnected();
        boolean walkie = WalkieServer.isRunning();
        String ip = AgentService.wifiIp();

        // header node badge text is not tracked; status panel carries the detail
        int gc = grantedCount(), tc = relevantPermCount();
        setPill(svcState, running ? "ON" : "OFF", running);
        svcSub.setText(running ? ("listening · " + (ip != null ? ip : "localhost")) : "tap to start service");
        setPill(permState, gc + "/" + tc, gc >= tc);
        permSub.setText(gc >= tc ? "all critical permissions granted" : "tap to grant missing permissions");
        setPill(notifState, listenerLive ? "LIVE" : (listenerGranted ? "WAIT" : "OFF"), listenerLive);
        notifSub.setText(listenerLive ? (NotifListener.count() + " notifications captured") : "tap to allow notification access");
        setPill(a11yState, a11y ? "READY" : (a11ySetting ? "WAIT" : "OFF"), a11y);
        a11ySub.setText(a11y ? "UI tree + gesture engine connected" : "tap to enable gesture engine");

        StringBuilder sb = new StringBuilder();
        sb.append("SERVICE   ").append(running ? "RUNNING" : "STOPPED").append('\n');
        sb.append("ENDPOINT  ").append(running && ip != null ? "http://" + ip + ":" + AgentService.PORT : "port " + AgentService.PORT).append('\n');
        sb.append("WALKIE    ").append(walkie ? "port " + WalkieServer.PORT + " LISTENING" : "stopped").append('\n');
        sb.append("NOTIF     ").append(listenerLive ? "connected" : (listenerGranted ? "allowed · waiting" : "not allowed"))
                .append(" · ").append(NotifListener.count()).append(" captured").append('\n');
        sb.append("A11Y      ").append(a11y ? "connected" : (a11ySetting ? "enabled · waiting" : "not enabled")).append('\n');
        sb.append("DEVICE    ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL)
                .append(" · Android ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append(")\n");
        sb.append("API       /ping /location /notifications /sms/* /contacts /calls /call/*\n");
        sb.append("          /media/* /camera/* /recorder/* /volume/* /clipboard/* /a11y/* /mdm/*\n");
        sb.append("READY FOR D-ARGO DESKTOP LINK");
        statusView.setText(sb.toString());
    }

    private void setPill(TextView pill, String text, boolean on) {
        if (pill == null) return;
        pill.setText(text);
        pill.setTextColor(on ? Color.parseColor("#03140a") : C_GREEN_SOFT);
        pill.setBackground(rounded(20, on ? C_GREEN : Color.parseColor("#0a1b11"), on ? C_GREEN : C_LINE, 1));
    }

    private void setLog(String msg) {
        if (logView != null) logView.setText("> " + msg);
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private GradientDrawable rounded(int radiusDp, int fill, int stroke, int strokeDp) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.RECTANGLE);
        g.setCornerRadius(dp(radiusDp));
        g.setColor(fill);
        g.setStroke(Math.max(1, dp(strokeDp)), stroke);
        return g;
    }

    private void addGap(LinearLayout root, int dp) {
        View v = new View(this);
        root.addView(v, new LinearLayout.LayoutParams(1, dp(dp)));
    }

    /** Squashed two-line toggle row: index + label + sub on the left, status pill on the right. */
    private void addToggleRow(LinearLayout root, String idx, String label, String sub,
                              final TextView statePill, TextView subView, View.OnClickListener click) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(12), dp(9), dp(12), dp(9));
        row.setBackground(rounded(10, C_PANEL_2, C_LINE, 1));
        row.setClickable(true);
        row.setFocusable(true);
        row.setOnClickListener(click);

        TextView num = new TextView(this);
        num.setText(idx);
        num.setTextColor(C_DIM);
        num.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        num.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        num.setPadding(0, 0, dp(10), 0);
        row.addView(num);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        TextView lbl = new TextView(this);
        lbl.setText(label);
        lbl.setTextColor(C_GREEN_SOFT);
        lbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        lbl.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        lbl.setSingleLine(true);
        col.addView(lbl);
        subView.setText(sub);
        subView.setTextColor(C_DIM);
        subView.setTypeface(Typeface.MONOSPACE);
        subView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 9.5f);
        subView.setSingleLine(true);
        col.addView(subView);
        row.addView(col, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        statePill.setText("—");
        statePill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 9.5f);
        statePill.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        statePill.setPadding(dp(10), dp(3), dp(10), dp(3));
        statePill.setBackground(rounded(20, Color.parseColor("#0a1b11"), C_LINE, 1));
        row.addView(statePill);

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(7);
        root.addView(row, lp);
    }

    private TextView chipButton(String label, boolean primary) {
        TextView b = new TextView(this);
        b.setText(label);
        b.setGravity(Gravity.CENTER);
        b.setPadding(dp(12), dp(10), dp(12), dp(10));
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
        b.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        b.setTextColor(primary ? Color.parseColor("#03140a") : C_GREEN_SOFT);
        b.setBackground(primary
                ? rounded(9, C_GREEN, C_GREEN, 1)
                : rounded(9, C_PANEL_2, C_LINE, 1));
        b.setClickable(true);
        b.setFocusable(true);
        return b;
    }
}
