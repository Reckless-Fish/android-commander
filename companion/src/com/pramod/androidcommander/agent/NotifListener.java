package com.pramod.androidcommander.agent;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Intent;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Captures posted notifications so the desktop app can display live content
 * (shell-only dumpsys access is redacted on Android 12+) and send inline replies.
 */
public class NotifListener extends NotificationListenerService {
    private static final int MAX = 80;
    private static final Map<String, String> ITEMS = new LinkedHashMap<String, String>();
    private static volatile boolean connected = false;
    private static volatile NotifListener instance = null;

    static boolean isConnected() { return connected; }

    static int count() {
        synchronized (ITEMS) { return ITEMS.size(); }
    }

    static String snapshotJson() {
        List<String> copy;
        synchronized (ITEMS) { copy = new ArrayList<String>(ITEMS.values()); }
        StringBuilder b = new StringBuilder("[");
        for (int i = 0; i < copy.size(); i++) {
            if (i > 0) b.append(',');
            b.append(copy.get(i));
        }
        return b.append(']').toString();
    }

    @Override public void onListenerConnected() {
        connected = true;
        instance = this;
        refreshAll();
    }

    @Override public void onListenerDisconnected() {
        connected = false;
        instance = null;
        synchronized (ITEMS) { ITEMS.clear(); }
    }

    @Override public void onDestroy() {
        instance = null;
        connected = false;
        super.onDestroy();
    }

    @Override public void onNotificationPosted(StatusBarNotification sbn) {
        put(sbn);
    }

    @Override public void onNotificationRemoved(StatusBarNotification sbn) {
        if (sbn == null) return;
        synchronized (ITEMS) { ITEMS.remove(key(sbn)); }
    }

    private void refreshAll() {
        try {
            StatusBarNotification[] all = getActiveNotifications();
            synchronized (ITEMS) { ITEMS.clear(); }
            if (all != null) for (StatusBarNotification sbn : all) put(sbn);
        } catch (Throwable ignored) {}
    }

    private static String key(StatusBarNotification sbn) {
        return sbn.getPackageName() + ":" + sbn.getId() + ":" + (sbn.getTag() == null ? "" : sbn.getTag());
    }

    private void put(StatusBarNotification sbn) {
        if (sbn == null || sbn.getNotification() == null) return;
        try {
            String pkg = sbn.getPackageName();
            if ("com.android.systemui".equals(pkg)) return;
            Notification n = sbn.getNotification();
            Bundle ex = n.extras;
            CharSequence title = ex != null ? ex.getCharSequence(Notification.EXTRA_TITLE) : null;
            CharSequence text = ex != null ? ex.getCharSequence(Notification.EXTRA_TEXT) : null;
            if (text == null && ex != null) text = ex.getCharSequence(Notification.EXTRA_BIG_TEXT);
            String json = "{\"package\":" + Json.str(pkg)
                    + ",\"key\":" + Json.str(key(sbn))
                    + ",\"title\":" + Json.str(title == null ? "" : title.toString())
                    + ",\"text\":" + Json.str(text == null ? "" : text.toString())
                    + ",\"when\":" + sbn.getPostTime()
                    + ",\"ongoing\":" + ((n.flags & Notification.FLAG_ONGOING_EVENT) != 0)
                    + ",\"hasReply\":" + hasReply(n)
                    + "}";
            synchronized (ITEMS) {
                ITEMS.remove(key(sbn));
                ITEMS.put(key(sbn), json);
                while (ITEMS.size() > MAX) {
                    String first = ITEMS.keySet().iterator().next();
                    ITEMS.remove(first);
                }
            }
        } catch (Throwable ignored) {}
    }

    private static boolean hasReply(Notification n) {
        try {
            if (n.actions == null) return false;
            for (Notification.Action a : n.actions) {
                if (a == null || a.getRemoteInputs() == null) continue;
                for (RemoteInput ri : a.getRemoteInputs()) {
                    if (!ri.getAllowFreeFormInput()) continue;
                    // Heuristic: skip action buttons without a text reply hint.
                    if (a.title != null) return true;
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    /** Send an inline RemoteInput reply to an active notification. */
    static String reply(String key, String replyText) {
        NotifListener l = instance;
        if (l == null) return Json.err("notification listener not connected");
        if (key == null || key.isEmpty()) return Json.err("missing key");
        try {
            StatusBarNotification[] all = l.getActiveNotifications();
            if (all == null) return Json.err("no active notifications");
            for (StatusBarNotification sbn : all) {
                if (!key.equals(key(sbn))) continue;
                Notification n = sbn.getNotification();
                if (n == null || n.actions == null) return Json.err("notification has no actions");
                for (Notification.Action a : n.actions) {
                    RemoteInput[] inputs = a.getRemoteInputs();
                    if (inputs == null || inputs.length == 0) continue;
                    boolean free = false;
                    for (RemoteInput ri : inputs) if (ri.getAllowFreeFormInput()) free = true;
                    if (!free) continue;
                    PendingIntent pi = a.actionIntent;
                    if (pi == null) continue;
                    Intent intent = new Intent();
                    Bundle results = new Bundle();
                    for (RemoteInput ri : inputs) {
                        results.putCharSequence(ri.getResultKey(), replyText == null ? "" : replyText);
                    }
                    RemoteInput.addResultsToIntent(inputs, intent, results);
                    pi.send(l, 0, intent);
                    return Json.ok("\"sent\":true");
                }
                return Json.err("no reply action on notification");
            }
            return Json.err("notification not found (it may have been dismissed)");
        } catch (Throwable t) {
            return Json.err("reply failed: " + t);
        }
    }
}
