package com.pramod.androidcommander.agent;

import android.app.admin.DevicePolicyManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.CallLog;
import android.provider.ContactsContract;
import android.provider.MediaStore;
import android.provider.Telephony;
import android.telecom.TelecomManager;
import android.telephony.SmsManager;
import android.util.Log;
import android.util.Size;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Content-provider, telephony, media, recorder, alarm, clipboard and MDM
 * operations exposed to the D-Argo desktop through AgentService.
 */
final class LocalApi {
    private static final String TAG = "ACAgent";

    private LocalApi() {}

    // --------------------------------------------------------------- SMS ---

    static String smsList(Context ctx, int limit) {
        if (limit <= 0) limit = 120;
        if (limit > 500) limit = 500;
        StringBuilder b = new StringBuilder("{\"ok\":true,\"items\":[");
        Cursor c = null;
        try {
            c = ctx.getContentResolver().query(Uri.parse("content://sms"),
                    new String[]{"_id", "address", "body", "date", "read", "type"}, null, null, "date DESC");
            int n = 0;
            if (c != null) {
                int iId = c.getColumnIndex("_id");
                int iAddr = c.getColumnIndex("address");
                int iBody = c.getColumnIndex("body");
                int iDate = c.getColumnIndex("date");
                int iRead = c.getColumnIndex("read");
                int iType = c.getColumnIndex("type");
                while (c.moveToNext() && n < limit) {
                    if (n > 0) b.append(',');
                    b.append("{\"id\":").append(c.getString(iId))
                            .append(",\"address\":").append(Json.str(c.getString(iAddr)))
                            .append(",\"body\":").append(Json.str(c.getString(iBody)))
                            .append(",\"date\":").append(c.getLong(iDate))
                            .append(",\"read\":").append(c.getInt(iRead))
                            .append(",\"type\":").append(c.getInt(iType))
                            .append('}');
                    n++;
                }
            }
        } catch (Throwable t) {
            return Json.err("sms read failed: " + t.getMessage());
        } finally {
            try { if (c != null) c.close(); } catch (Throwable ignored) {}
        }
        return b.append("]}").toString();
    }

    static String smsSend(Context ctx, String to, String text) {
        if (to == null || to.trim().isEmpty()) return Json.err("missing recipient");
        if (text == null) text = "";
        try {
            SmsManager sm = Build.VERSION.SDK_INT >= 31
                    ? ctx.getSystemService(SmsManager.class)
                    : SmsManager.getDefault();
            if (sm == null) return Json.err("SMS service unavailable");
            ArrayList<String> parts = sm.divideMessage(text);
            if (parts.size() <= 1) {
                sm.sendTextMessage(to, null, text, null, null);
            } else {
                sm.sendMultipartTextMessage(to, null, parts, null, null);
            }
            return Json.ok("\"to\":" + Json.str(to));
        } catch (Throwable t) {
            return Json.err("sms send failed: " + t.getMessage());
        }
    }

    private static String safeIdList(String idsCsv) {
        if (idsCsv == null) return null;
        StringBuilder out = new StringBuilder();
        for (String p : idsCsv.split(",")) {
            String t = p.trim();
            if (t.matches("\\d+")) {
                if (out.length() > 0) out.append(',');
                out.append(t);
            }
        }
        return out.length() == 0 ? null : out.toString();
    }

    static String smsMarkRead(Context ctx, String idsCsv, boolean read) {
        String ids = safeIdList(idsCsv);
        if (ids == null) return Json.err("no valid ids");
        try {
            ContentValues cv = new ContentValues();
            cv.put("read", read ? 1 : 0);
            int n = ctx.getContentResolver().update(Uri.parse("content://sms"), cv, "_id IN (" + ids + ")", null);
            return Json.ok("\"updated\":" + n);
        } catch (Throwable t) {
            return Json.err("sms update failed: " + t.getMessage());
        }
    }

    static String smsDelete(Context ctx, String idsCsv) {
        String ids = safeIdList(idsCsv);
        if (ids == null) return Json.err("no valid ids");
        try {
            int n = ctx.getContentResolver().delete(Uri.parse("content://sms"), "_id IN (" + ids + ")", null);
            return Json.ok("\"deleted\":" + n);
        } catch (Throwable t) {
            return Json.err("sms delete failed: " + t.getMessage());
        }
    }

    // ---------------------------------------------------- contacts / calls ---

    static String contacts(Context ctx, int limit) {
        if (limit <= 0) limit = 300;
        StringBuilder b = new StringBuilder("{\"ok\":true,\"items\":[");
        Cursor c = null;
        try {
            c = ctx.getContentResolver().query(ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                    new String[]{ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME, ContactsContract.CommonDataKinds.Phone.NUMBER},
                    null, null, ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " COLLATE NOCASE ASC");
            int n = 0;
            Map<String, Boolean> seen = new HashMap<String, Boolean>();
            if (c != null) {
                int iName = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                int iNum = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                while (c.moveToNext() && n < limit) {
                    String name = c.getString(iName);
                    String num = c.getString(iNum);
                    if (num == null || num.trim().isEmpty()) continue;
                    String key = num.replaceAll("[\\s-]", "");
                    if (seen.containsKey(key)) continue;
                    seen.put(key, Boolean.TRUE);
                    if (n > 0) b.append(',');
                    b.append("{\"name\":").append(Json.str(name == null ? "" : name))
                            .append(",\"number\":").append(Json.str(num)).append('}');
                    n++;
                }
            }
        } catch (Throwable t) {
            return Json.err("contacts read failed: " + t.getMessage());
        } finally {
            try { if (c != null) c.close(); } catch (Throwable ignored) {}
        }
        return b.append("]}").toString();
    }

    static String calls(Context ctx, int limit) {
        if (limit <= 0) limit = 120;
        StringBuilder b = new StringBuilder("{\"ok\":true,\"items\":[");
        Cursor c = null;
        try {
            c = ctx.getContentResolver().query(CallLog.Calls.CONTENT_URI,
                    new String[]{CallLog.Calls.NUMBER, CallLog.Calls.CACHED_NAME, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION},
                    null, null, CallLog.Calls.DATE + " DESC");
            int n = 0;
            if (c != null) {
                int iNum = c.getColumnIndex(CallLog.Calls.NUMBER);
                int iName = c.getColumnIndex(CallLog.Calls.CACHED_NAME);
                int iType = c.getColumnIndex(CallLog.Calls.TYPE);
                int iDate = c.getColumnIndex(CallLog.Calls.DATE);
                int iDur = c.getColumnIndex(CallLog.Calls.DURATION);
                while (c.moveToNext() && n < limit) {
                    if (n > 0) b.append(',');
                    b.append("{\"number\":").append(Json.str(c.getString(iNum)))
                            .append(",\"name\":").append(Json.str(c.getString(iName) == null ? "" : c.getString(iName)))
                            .append(",\"type\":").append(c.getInt(iType))
                            .append(",\"date\":").append(c.getLong(iDate))
                            .append(",\"duration\":").append(c.getLong(iDur)).append('}');
                    n++;
                }
            }
        } catch (Throwable t) {
            return Json.err("call log read failed: " + t.getMessage());
        } finally {
            try { if (c != null) c.close(); } catch (Throwable ignored) {}
        }
        return b.append("]}").toString();
    }

    static String dial(Context ctx, String number) {
        if (number == null || number.trim().isEmpty()) return Json.err("missing number");
        try {
            TelecomManager tm = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
            if (tm != null) {
                tm.placeCall(Uri.parse("tel:" + Uri.encode(number.trim())), new Bundle());
                return Json.ok("\"dialing\":" + Json.str(number));
            }
        } catch (Throwable t) {
            Log.w(TAG, "placeCall: " + t);
        }
        try {
            Intent i = new Intent(Intent.ACTION_CALL, Uri.parse("tel:" + Uri.encode(number.trim())));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            return Json.ok("\"dialing\":" + Json.str(number));
        } catch (Throwable t) {
            return Json.err("dial failed: " + t.getMessage());
        }
    }

    static String answerCall(Context ctx) {
        try {
            TelecomManager tm = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
            if (tm == null) return Json.err("telecom unavailable");
            tm.acceptRingingCall();
            return Json.ok("\"answered\":true");
        } catch (Throwable t) {
            return Json.err("answer failed: " + t.getMessage());
        }
    }

    static String endCall(Context ctx) {
        try {
            TelecomManager tm = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
            if (tm == null) return Json.err("telecom unavailable");
            if (Build.VERSION.SDK_INT >= 28) tm.endCall();
            return Json.ok("\"ended\":true");
        } catch (Throwable t) {
            return Json.err("end call failed: " + t.getMessage());
        }
    }

    static String setSpeaker(Context ctx, boolean on) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return Json.err("audio unavailable");
            am.setSpeakerphoneOn(on);
            return Json.ok("\"speaker\":" + on);
        } catch (Throwable t) {
            return Json.err("speaker failed: " + t.getMessage());
        }
    }

    static String setMicMute(Context ctx, boolean muted) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return Json.err("audio unavailable");
            am.setMicrophoneMute(muted);
            return Json.ok("\"muted\":" + muted);
        } catch (Throwable t) {
            return Json.err("mute failed: " + t.getMessage());
        }
    }

    // -------------------------------------------------------------- media ---

    private static Uri mediaUri(String kind) {
        if ("videos".equals(kind) || "video".equals(kind)) return MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
        if ("audio".equals(kind)) return MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        return MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
    }

    static String mediaList(Context ctx, String kind, int limit) {
        if (limit <= 0) limit = 80;
        if (limit > 500) limit = 500;
        boolean isAudio = "audio".equals(kind);
        boolean isVideo = "videos".equals(kind) || "video".equals(kind);
        Uri uri = mediaUri(kind);
        String[] cols;
        if (Build.VERSION.SDK_INT >= 29) {
            if (isAudio) cols = new String[]{"_id", "_display_name", "date_added", "_size", "duration", "relative_path"};
            else cols = new String[]{"_id", "_display_name", "date_added", "_size", "duration", "width", "height", "relative_path"};
        } else {
            if (isAudio) cols = new String[]{"_id", "_display_name", "date_added", "_size", "duration", "_data"};
            else if (isVideo) cols = new String[]{"_id", "_display_name", "date_added", "_size", "duration", "width", "height", "_data", "bucket_display_name"};
            else cols = new String[]{"_id", "_display_name", "date_added", "_size", "width", "height", "_data", "bucket_display_name"};
        }
        StringBuilder b = new StringBuilder("{\"ok\":true,\"kind\":").append(Json.str(isVideo ? "videos" : isAudio ? "audio" : "images")).append(",\"items\":[");
        Cursor c = null;
        try {
            c = ctx.getContentResolver().query(uri, cols, null, null, "date_added DESC");
            int n = 0;
            if (c != null) {
                int iId = c.getColumnIndex("_id");
                int iName = c.getColumnIndex("_display_name");
                int iDate = c.getColumnIndex("date_added");
                int iSize = c.getColumnIndex("_size");
                int iDur = c.getColumnIndex("duration");
                int iW = isAudio ? -1 : c.getColumnIndex("width");
                int iH = isAudio ? -1 : c.getColumnIndex("height");
                int iRel = Build.VERSION.SDK_INT >= 29 ? c.getColumnIndex("relative_path") : -1;
                int iData = Build.VERSION.SDK_INT < 29 ? c.getColumnIndex("_data") : -1;
                int iBucket = c.getColumnIndex("bucket_display_name");
                while (c.moveToNext() && n < limit) {
                    long id = c.getLong(iId);
                    String name = iName >= 0 && !c.isNull(iName) ? c.getString(iName) : "";
                    if (name == null) name = "";
                    String path = null;
                    String bucket = null;
                    try {
                        if (iRel >= 0) {
                            String rel = c.getString(iRel);
                            if (rel != null) {
                                String dir = rel.endsWith("/") ? rel : rel + "/";
                                path = "/storage/emulated/0/" + (dir.startsWith("/") ? dir.substring(1) : dir) + name;
                                String trimmed = dir.endsWith("/") ? dir.substring(0, dir.length() - 1) : dir;
                                int slash = trimmed.lastIndexOf('/');
                                bucket = slash >= 0 ? trimmed.substring(slash + 1) : trimmed;
                            }
                        } else if (iData >= 0) {
                            path = c.getString(iData);
                        }
                    } catch (Throwable ignored) {}
                    if (bucket == null && iBucket >= 0) {
                        try { bucket = c.getString(iBucket); } catch (Throwable ignored) {}
                    }
                    if (bucket == null) bucket = "";
                    if (n > 0) b.append(',');
                    b.append("{\"id\":").append(id)
                            .append(",\"uri\":").append(Json.str(uri.toString() + "/" + id))
                            .append(",\"name\":").append(Json.str(name))
                            .append(",\"date\":").append(iDate >= 0 && !c.isNull(iDate) ? c.getLong(iDate) * 1000L : 0L)
                            .append(",\"size\":").append(iSize >= 0 && !c.isNull(iSize) ? c.getLong(iSize) : 0)
                            .append(",\"duration\":").append(iDur >= 0 && !c.isNull(iDur) ? c.getLong(iDur) : 0)
                            .append(",\"width\":").append(iW >= 0 && !c.isNull(iW) ? c.getInt(iW) : 0)
                            .append(",\"height\":").append(iH >= 0 && !c.isNull(iH) ? c.getInt(iH) : 0)
                            .append(",\"bucket\":").append(Json.str(bucket))
                            .append(",\"path\":").append(Json.str(path == null ? "" : path))
                            .append('}');
                    n++;
                }
            }
        } catch (Throwable t) {
            return Json.err("media list failed: " + t.getMessage());
        } finally {
            try { if (c != null) c.close(); } catch (Throwable ignored) {}
        }
        return b.append("]}").toString();
    }

    static byte[] mediaThumb(Context ctx, String kind, long id) {
        try {
            Uri uri = ContentUris.withAppendedId(mediaUri(kind), id);
            Bitmap bmp;
            if (Build.VERSION.SDK_INT >= 29) {
                bmp = ctx.getContentResolver().loadThumbnail(uri, new Size(360, 360), null);
            } else {
                bmp = MediaStore.Images.Thumbnails.getThumbnail(ctx.getContentResolver(), id, MediaStore.Images.Thumbnails.MINI_KIND, null);
            }
            if (bmp == null) return null;
            ByteArrayOutputStream baos = new ByteArrayOutputStream(24576);
            bmp.compress(Bitmap.CompressFormat.JPEG, 78, baos);
            bmp.recycle();
            return baos.toByteArray();
        } catch (Throwable t) {
            Log.w(TAG, "thumb: " + t);
            return null;
        }
    }

    static String mediaDelete(Context ctx, String kind, long id) {
        try {
            Uri uri = ContentUris.withAppendedId(mediaUri(kind), id);
            int n = ctx.getContentResolver().delete(uri, null, null);
            return n > 0 ? Json.ok("\"deleted\":" + n) : Json.err("nothing deleted (Android may require user consent)");
        } catch (Throwable t) {
            return Json.err("media delete failed: " + t.getMessage());
        }
    }

    // ---------------------------------------------------------- recorders ---

    private static MediaRecorder voiceRecorder = null;
    private static String voicePath = null;

    static synchronized String voiceStart(Context ctx) {
        if (voiceRecorder != null) return Json.err("already recording");
        try {
            File dir = ctx.getExternalFilesDir(Environment.DIRECTORY_MUSIC);
            if (dir == null) dir = ctx.getFilesDir();
            if (!dir.exists()) dir.mkdirs();
            File f = new File(dir, "voice-" + System.currentTimeMillis() + ".m4a");
            MediaRecorder mr = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(ctx) : new MediaRecorder();
            mr.setAudioSource(MediaRecorder.AudioSource.MIC);
            mr.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            mr.setAudioEncodingBitRate(96000);
            mr.setAudioSamplingRate(44100);
            mr.setOutputFile(f.getAbsolutePath());
            mr.prepare();
            mr.start();
            voiceRecorder = mr;
            voicePath = f.getAbsolutePath();
            return Json.ok("\"path\":" + Json.str(voicePath));
        } catch (Throwable t) {
            return Json.err("voice start failed: " + t.getMessage());
        }
    }

    static synchronized String voiceStop() {
        if (voiceRecorder == null) return Json.err("not recording");
        String path = voicePath;
        try { voiceRecorder.stop(); } catch (Throwable ignored) {}
        try { voiceRecorder.reset(); voiceRecorder.release(); } catch (Throwable ignored) {}
        voiceRecorder = null;
        voicePath = null;
        return Json.ok("\"path\":" + Json.str(path));
    }

    static boolean isVoiceRecording() { return voiceRecorder != null; }

    // ------------------------------------------- alarm / vibrate / volume ---

    private static MediaPlayer alarmPlayer = null;
    private static int prevAlarmVolume = -1;

    static synchronized String alarmStart(Context ctx) {
        if (alarmPlayer != null) return Json.ok("\"alarm\":true");
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                prevAlarmVolume = am.getStreamVolume(AudioManager.STREAM_ALARM);
                try { am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0); } catch (Throwable ignored) {}
            }
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri == null) return Json.err("no alarm sound available");
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            mp.setDataSource(ctx, uri);
            mp.setLooping(true);
            mp.prepare();
            mp.setVolume(1f, 1f);
            mp.start();
            alarmPlayer = mp;
            return Json.ok("\"alarm\":true");
        } catch (Throwable t) {
            return Json.err("alarm failed: " + t.getMessage());
        }
    }

    static synchronized String alarmStop(Context ctx) {
        try { if (alarmPlayer != null) { alarmPlayer.stop(); alarmPlayer.release(); } } catch (Throwable ignored) {}
        alarmPlayer = null;
        try {
            if (prevAlarmVolume >= 0) {
                AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
                if (am != null) am.setStreamVolume(AudioManager.STREAM_ALARM, prevAlarmVolume, 0);
            }
        } catch (Throwable ignored) {}
        prevAlarmVolume = -1;
        return Json.ok("\"alarm\":false");
    }

    static String vibrate(Context ctx, long ms) {
        if (ms <= 0) ms = 500;
        if (ms > 10000) ms = 10000;
        try {
            Vibrator v;
            if (Build.VERSION.SDK_INT >= 31) {
                VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                v = vm != null ? vm.getDefaultVibrator() : null;
            } else {
                v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (v == null) return Json.err("vibrator unavailable");
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
            else v.vibrate(ms);
            return Json.ok("\"ms\":" + ms);
        } catch (Throwable t) {
            return Json.err("vibrate failed: " + t.getMessage());
        }
    }

    private static int streamOf(String name) {
        if (name == null) return AudioManager.STREAM_MUSIC;
        String n = name.toLowerCase();
        if (n.contains("ring")) return AudioManager.STREAM_RING;
        if (n.contains("alarm")) return AudioManager.STREAM_ALARM;
        if (n.contains("notif")) return AudioManager.STREAM_NOTIFICATION;
        if (n.contains("call")) return AudioManager.STREAM_VOICE_CALL;
        if (n.contains("system")) return AudioManager.STREAM_SYSTEM;
        return AudioManager.STREAM_MUSIC;
    }

    static String volumeGet(Context ctx) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return Json.err("audio unavailable");
            StringBuilder b = new StringBuilder("{\"ok\":true");
            String[] names = {"music", "ring", "alarm", "call", "notification"};
            int[] streams = {AudioManager.STREAM_MUSIC, AudioManager.STREAM_RING, AudioManager.STREAM_ALARM, AudioManager.STREAM_VOICE_CALL, AudioManager.STREAM_NOTIFICATION};
            for (int i = 0; i < names.length; i++) {
                int cur = am.getStreamVolume(streams[i]);
                int max = Math.max(1, am.getStreamMaxVolume(streams[i]));
                b.append(",\"").append(names[i]).append("\":{\"value\":").append(cur)
                        .append(",\"max\":").append(max)
                        .append(",\"percent\":").append(Math.round(cur * 100f / max)).append('}');
            }
            return b.append('}').toString();
        } catch (Throwable t) {
            return Json.err("volume read failed: " + t.getMessage());
        }
    }

    static String volumeSet(Context ctx, String stream, int percent) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return Json.err("audio unavailable");
            int s = streamOf(stream);
            int max = am.getStreamMaxVolume(s);
            int v = Math.max(0, Math.min(max, Math.round(max * Math.max(0, Math.min(100, percent)) / 100f)));
            am.setStreamVolume(s, v, 0);
            return Json.ok("\"stream\":" + Json.str(stream) + ",\"value\":" + v + ",\"max\":" + max + ",\"percent\":" + percent);
        } catch (Throwable t) {
            return Json.err("volume set failed: " + t.getMessage());
        }
    }

    // ----------------------------------------------------------- clipboard ---

    private interface MainOp { String run(); }

    private static String onMain(MainOp op) {
        final String[] out = new String[]{null};
        final CountDownLatch latch = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override public void run() {
                try { out[0] = op.run(); } catch (Throwable t) { out[0] = Json.err("ui thread op failed: " + t.getMessage()); }
                finally { latch.countDown(); }
            }
        });
        try { latch.await(2500, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        return out[0];
    }

    static String clipboardGet(final Context ctx) {
        final Context app = ctx.getApplicationContext();
        String r = onMain(new MainOp() {
            @Override public String run() {
                try {
                    ClipboardManager cm = (ClipboardManager) app.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm == null || !cm.hasPrimaryClip()) return Json.err("clipboard empty");
                    ClipData cd = cm.getPrimaryClip();
                    if (cd == null || cd.getItemCount() == 0) return Json.err("clipboard empty");
                    CharSequence txt = cd.getItemAt(0).coerceToText(app);
                    return Json.ok("\"text\":" + Json.str(txt == null ? "" : txt.toString()));
                } catch (Throwable t) {
                    return Json.err("clipboard read failed: " + t.getMessage());
                }
            }
        });
        return r == null ? Json.err("clipboard timeout") : r;
    }

    static String clipboardSet(final Context ctx, final String text) {
        final Context app = ctx.getApplicationContext();
        String r = onMain(new MainOp() {
            @Override public String run() {
                try {
                    ClipboardManager cm = (ClipboardManager) app.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm == null) return Json.err("clipboard unavailable");
                    cm.setPrimaryClip(ClipData.newPlainText("dargo", text == null ? "" : text));
                    return Json.ok("\"length\":" + (text == null ? 0 : text.length()));
                } catch (Throwable t) {
                    return Json.err("clipboard write failed: " + t.getMessage());
                }
            }
        });
        return r == null ? Json.err("clipboard timeout") : r;
    }

    // ----------------------------------------------------------------- MDM ---

    static String mdmStatus(Context ctx) {
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
            ComponentName admin = new ComponentName(ctx, DArgoAdmin.class);
            return Json.ok("\"deviceOwner\":" + dpm.isDeviceOwnerApp(ctx.getPackageName())
                    + ",\"adminActive\":" + dpm.isAdminActive(admin));
        } catch (Throwable t) {
            return Json.err("mdm status failed: " + t.getMessage());
        }
    }

    static String mdmCamera(Context ctx, boolean disabled) {
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
            ComponentName admin = new ComponentName(ctx, DArgoAdmin.class);
            dpm.setCameraDisabled(admin, disabled);
            return Json.ok("\"cameraDisabled\":" + disabled);
        } catch (Throwable t) {
            return Json.err("needs Device Owner: " + t.getMessage());
        }
    }

    static String mdmHideApp(Context ctx, String pkg, boolean hidden) {
        if (pkg == null || pkg.trim().isEmpty()) return Json.err("missing package");
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
            ComponentName admin = new ComponentName(ctx, DArgoAdmin.class);
            boolean r = dpm.setApplicationHidden(admin, pkg.trim(), hidden);
            return r ? Json.ok("\"pkg\":" + Json.str(pkg) + ",\"hidden\":" + hidden) : Json.err("hide failed");
        } catch (Throwable t) {
            return Json.err("needs Device Owner: " + t.getMessage());
        }
    }

    static String mdmLock(Context ctx) {
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
            ComponentName admin = new ComponentName(ctx, DArgoAdmin.class);
            dpm.lockNow();
            return Json.ok("\"locked\":true");
        } catch (Throwable t) {
            return Json.err("lock failed: " + t.getMessage());
        }
    }

    static String mdmReboot(Context ctx) {
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
            ComponentName admin = new ComponentName(ctx, DArgoAdmin.class);
            dpm.reboot(admin);
            return Json.ok("\"rebooting\":true");
        } catch (Throwable t) {
            return Json.err("needs Device Owner: " + t.getMessage());
        }
    }
}
