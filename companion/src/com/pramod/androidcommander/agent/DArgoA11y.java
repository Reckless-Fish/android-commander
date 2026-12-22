package com.pramod.androidcommander.agent;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.graphics.Path;
import android.graphics.Rect;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.util.ArrayList;
import java.util.List;

/**
 * Gesture + UI-tree engine used by the D-Argo desktop for pattern unlock,
 * remote tap/swipe gestures and accessibility tree inspection.
 */
public class DArgoA11y extends AccessibilityService {
    private static volatile DArgoA11y instance = null;
    private static final List<AccessibilityNodeInfo> NODES = new ArrayList<AccessibilityNodeInfo>();

    public static boolean isConnected() { return instance != null; }

    @Override protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
    }

    @Override public void onDestroy() {
        instance = null;
        super.onDestroy();
    }

    @Override public void onInterrupt() {}

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {}

    private static int[] parseBounds(AccessibilityNodeInfo n) {
        Rect r = new Rect();
        n.getBoundsInScreen(r);
        return new int[]{r.left, r.top, r.right, r.bottom};
    }

    private static String nodeJson(AccessibilityNodeInfo n, int depth, int[] counter, StringBuilder out) {
        if (n == null || depth > 14 || counter[0] > 420) return "";
        int index = counter[0]++;
        NODES.add(n);
        Rect r = new Rect();
        n.getBoundsInScreen(r);
        StringBuilder b = new StringBuilder();
        b.append("{\"i\":").append(index);
        b.append(",\"text\":").append(Json.str(n.getText() == null ? "" : n.getText().toString()));
        b.append(",\"desc\":").append(Json.str(n.getContentDescription() == null ? "" : n.getContentDescription().toString()));
        String id = n.getViewIdResourceName();
        b.append(",\"id\":").append(Json.str(id == null ? "" : id));
        CharSequence cls = n.getClassName();
        String clsName = cls == null ? "" : cls.toString();
        int dot = clsName.lastIndexOf('.');
        if (dot >= 0) clsName = clsName.substring(dot + 1);
        b.append(",\"cls\":").append(Json.str(clsName));
        b.append(",\"b\":[").append(r.left).append(',').append(r.top).append(',').append(r.right).append(',').append(r.bottom).append(']');
        b.append(",\"click\":").append(n.isClickable());
        b.append(",\"edit\":").append(n.isEditable());
        b.append(",\"checkable\":").append(n.isCheckable());
        b.append(",\"checked\":").append(n.isChecked());
        b.append(",\"focus\":").append(n.isFocused());
        b.append(",\"enabled\":").append(n.isEnabled());
        b.append(",\"kids\":[");
        boolean first = true;
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo c = null;
            try { c = n.getChild(i); } catch (Throwable ignored) {}
            if (c == null) continue;
            String kid = nodeJson(c, depth + 1, counter, out);
            if (kid == null || kid.isEmpty()) continue;
            if (!first) b.append(',');
            b.append(kid);
            first = false;
        }
        b.append("]}");
        return b.toString();
    }

    /** Serialize the active window's accessibility tree. */
    static synchronized String treeJson() {
        DArgoA11y svc = instance;
        if (svc == null) return Json.err("accessibility service not enabled");
        NODES.clear();
        AccessibilityNodeInfo root = null;
        try { root = svc.getRootInActiveWindow(); } catch (Throwable ignored) {}
        if (root == null) {
            try {
                List<AccessibilityWindowInfo> wins = svc.getWindows();
                if (wins != null) {
                    for (AccessibilityWindowInfo w : wins) {
                        if (w == null) continue;
                        AccessibilityNodeInfo wr = w.getRoot();
                        if (wr != null) { root = wr; break; }
                    }
                }
            } catch (Throwable ignored) {}
        }
        if (root == null) return Json.err("no active window");
        String tree = nodeJson(root, 0, new int[]{0}, null);
        return "{\"ok\":true,\"count\":" + NODES.size() + ",\"tree\":" + tree + "}";
    }

    static synchronized String tapNode(int index) {
        DArgoA11y svc = instance;
        if (svc == null) return Json.err("accessibility service not enabled");
        if (index < 0 || index >= NODES.size()) return Json.err("node index out of range");
        AccessibilityNodeInfo n = NODES.get(index);
        if (n == null) return Json.err("node gone");
        try {
            // Try clickable self or nearest clickable ancestor.
            AccessibilityNodeInfo cur = n;
            for (int i = 0; cur != null && i < 5; i++) {
                if (cur.isClickable() && cur.isEnabled()) {
                    if (cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return Json.ok("\"via\":\"click\"");
                }
                cur = cur.getParent();
            }
        } catch (Throwable ignored) {}
        int[] b = parseBounds(n);
        int x = (b[0] + b[2]) / 2;
        int y = (b[1] + b[3]) / 2;
        boolean ok = gestureTap(x, y);
        return ok ? Json.ok("\"via\":\"gesture\",\"x\":" + x + ",\"y\":" + y) : Json.err("gesture failed");
    }

    static boolean gestureTap(int x, int y) {
        Path p = new Path();
        p.moveTo(x, y);
        p.lineTo(x + 1, y);
        return gesturePath(p, 70);
    }

    static boolean gestureSwipe(int x1, int y1, int x2, int y2, long durationMs) {
        Path p = new Path();
        p.moveTo(x1, y1);
        p.lineTo(x2, y2);
        return gesturePath(p, Math.max(40, durationMs));
    }

    /** points: "x,y;x,y;..." — dispatched as one continuous stroke (pattern lock). */
    static String gesturePoints(String points, long durationMs) {
        if (points == null || points.trim().isEmpty()) return Json.err("missing points");
        String[] parts = points.split(";");
        List<int[]> pts = new ArrayList<int[]>();
        for (String part : parts) {
            String[] xy = part.split(",");
            if (xy.length != 2) continue;
            try {
                pts.add(new int[]{Integer.parseInt(xy[0].trim()), Integer.parseInt(xy[1].trim())});
            } catch (Throwable ignored) {}
        }
        if (pts.size() < 1) return Json.err("invalid points");
        Path p = new Path();
        p.moveTo(pts.get(0)[0], pts.get(0)[1]);
        for (int i = 1; i < pts.size(); i++) p.lineTo(pts.get(i)[0], pts.get(i)[1]);
        long dur = durationMs > 0 ? durationMs : Math.max(350, pts.size() * 150L);
        boolean ok = gesturePath(p, dur);
        return ok ? Json.ok("\"points\":" + pts.size()) : Json.err("gesture failed");
    }

    static boolean gesturePath(Path path, long durationMs) {
        DArgoA11y svc = instance;
        if (svc == null) return false;
        try {
            GestureDescription.StrokeDescription stroke =
                    new GestureDescription.StrokeDescription(path, 0, Math.max(20, Math.min(60000, durationMs)));
            GestureDescription desc = new GestureDescription.Builder().addStroke(stroke).build();
            return svc.dispatchGesture(desc, null, null);
        } catch (Throwable t) {
            return false;
        }
    }

    static String globalAction(String name) {
        DArgoA11y svc = instance;
        if (svc == null) return Json.err("accessibility service not enabled");
        int action;
        String n = name == null ? "" : name.toLowerCase();
        if ("back".equals(n)) action = GLOBAL_ACTION_BACK;
        else if ("home".equals(n)) action = GLOBAL_ACTION_HOME;
        else if ("recents".equals(n)) action = GLOBAL_ACTION_RECENTS;
        else if ("notifications".equals(n)) action = GLOBAL_ACTION_NOTIFICATIONS;
        else if ("quick_settings".equals(n)) action = GLOBAL_ACTION_QUICK_SETTINGS;
        else if ("lock".equals(n)) {
            // GLOBAL_ACTION_LOCK_SCREEN is API 28+.
            try {
                boolean ok = svc.performGlobalAction(AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN);
                return ok ? Json.ok("\"action\":\"lock\"") : Json.err("lock gesture failed");
            } catch (Throwable t) { return Json.err("lock unsupported: " + t); }
        } else if ("power".equals(n)) {
            try {
                boolean ok = svc.performGlobalAction(AccessibilityService.GLOBAL_ACTION_POWER_DIALOG);
                return ok ? Json.ok("\"action\":\"power\"") : Json.err("power dialog failed");
            } catch (Throwable t) { return Json.err("power unsupported: " + t); }
        }
        else return Json.err("unknown global action");
        try {
            boolean ok = svc.performGlobalAction(action);
            return ok ? Json.ok("\"action\":" + Json.str(n)) : Json.err("global action failed");
        } catch (Throwable t) {
            return Json.err("global action failed: " + t);
        }
    }
}
