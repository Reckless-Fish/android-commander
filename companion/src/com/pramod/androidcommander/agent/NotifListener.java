package com.pramod.androidcommander.agent;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Captures posted notifications so the desktop app can display live content
 * (shell-only dumpsys access is redacted on Android 12+).
 */
public class NotifListener extends NotificationListenerService {
    private static final int MAX = 80;
    private static final Map<String, String> ITEMS = new LinkedHashMap<String, String>();
    private static volatile boolean connected = false;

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
        refreshAll();
    }

    @Override public void onListenerDisconnected() {
        connected = false;
        synchronized (ITEMS) { ITEMS.clear(); }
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
                    + ",\"title\":" + Json.str(title == null ? "" : title.toString())
                    + ",\"text\":" + Json.str(text == null ? "" : text.toString())
                    + ",\"when\":" + sbn.getPostTime() + "}";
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
}
