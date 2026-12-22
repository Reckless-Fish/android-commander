package com.pramod.androidcommander.agent;

final class Json {
    private Json() {}

    static String esc(String s) {
        if (s == null) return "";
        StringBuilder b = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default:
                    if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
                    else b.append(c);
            }
        }
        return b.toString();
    }

    static String str(String s) {
        return "\"" + esc(s) + "\"";
    }

    static String err(String message) {
        return "{\"ok\":false,\"error\":" + str(message) + "}";
    }

    static String ok(String extra) {
        return "{\"ok\":true" + (extra == null || extra.isEmpty() ? "" : "," + extra) + "}";
    }

    static String kv(String key, String value) {
        return str(key) + ":" + str(value);
    }

    static String kv(String key, long value) {
        return str(key) + ":" + value;
    }

    static String kv(String key, boolean value) {
        return str(key) + ":" + value;
    }
}
