package com.pramod.androidcommander.agent;

import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.SurfaceTexture;
import android.graphics.YuvImage;
import android.hardware.Camera;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Live camera viewfinder (JPEG frames), still photos, video and torch using
 * the legacy Camera1 API — tiny footprint and works without CameraX.
 */
public class CameraHelper {
    private static final String TAG = "ACAgent";

    private static HandlerThread thread;
    private static Handler handler;
    private static volatile Camera camera;
    private static String lens = "back";
    private static int activeLensId = 0;
    private static volatile byte[] latestFrame;
    private static volatile long lastFrameAt = 0;
    private static volatile byte[] stillPhoto;
    private static volatile long stillAt = 0;
    private static volatile int pendingZoomPercent = 100;
    private static volatile boolean pendingTorch = false;
    private static MediaRecorder recorder;
    private static String recordPath;
    private static Camera recordCamera = null;
    private static SurfaceTexture previewSurface = null;
    private static volatile int previewW = 640;
    private static volatile int previewH = 480;

    private static synchronized void ensureThread() {
        if (handler != null) return;
        thread = new HandlerThread("dargo-camera");
        thread.start();
        handler = new Handler(thread.getLooper());
    }

    private static void runOnCam(Runnable r, boolean wait, long waitMs) {
        ensureThread();
        if (Looper.myLooper() == handler.getLooper()) { r.run(); return; }
        if (!wait) { handler.post(r); return; }
        final CountDownLatch latch = new CountDownLatch(1);
        handler.post(new Runnable() {
            @Override public void run() {
                try { r.run(); } finally { latch.countDown(); }
            }
        });
        try { latch.await(waitMs, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
    }

    private static int lensIdFor(String name) {
        int want = -1;
        if ("front".equalsIgnoreCase(name)) want = Camera.CameraInfo.CAMERA_FACING_FRONT;
        else if ("back".equalsIgnoreCase(name) || "rear".equalsIgnoreCase(name)) want = Camera.CameraInfo.CAMERA_FACING_BACK;
        try {
            if (want >= 0) {
                int n = Camera.getNumberOfCameras();
                for (int i = 0; i < n; i++) {
                    Camera.CameraInfo info = new Camera.CameraInfo();
                    Camera.getCameraInfo(i, info);
                    if (info.facing == want) return i;
                }
            } else if (name != null) {
                int id = Integer.parseInt(name.trim());
                if (id >= 0 && id < Camera.getNumberOfCameras()) return id;
            }
        } catch (Throwable ignored) {}
        return 0;
    }

    static String listJson() {
        StringBuilder b = new StringBuilder("{\"ok\":true,\"cameras\":[");
        try {
            int n = Camera.getNumberOfCameras();
            for (int i = 0; i < n; i++) {
                Camera.CameraInfo info = new Camera.CameraInfo();
                Camera.getCameraInfo(i, info);
                if (i > 0) b.append(',');
                b.append("{\"id\":").append(i)
                        .append(",\"lens\":").append(Json.str(info.facing == Camera.CameraInfo.CAMERA_FACING_FRONT ? "front" : "back"))
                        .append(",\"orientation\":").append(info.orientation).append('}');
            }
        } catch (Throwable t) {
            return Json.err("camera list failed: " + t);
        }
        b.append("],\"open\":").append(camera != null).append(",\"lens\":").append(Json.str(lens)).append('}');
        return b.toString();
    }

    static String open(String lensName) {
        lens = lensName == null || lensName.isEmpty() ? "back" : lensName;
        final int id = lensIdFor(lens);
        final boolean[] ok = new boolean[]{false};
        final String[] err = new String[]{null};
        runOnCam(new Runnable() {
            @Override public void run() {
                try {
                    releaseCamera();
                    Camera c = Camera.open(id);
                    Camera.Parameters p = c.getParameters();
                    if (p.getSupportedPreviewSizes() != null) {
                        Camera.Size best = null;
                        for (Camera.Size s : p.getSupportedPreviewSizes()) {
                            if (s.width <= 640 && s.height <= 480) {
                                if (best == null || s.width > best.width) best = s;
                            }
                        }
                        if (best == null) best = p.getSupportedPreviewSizes().get(0);
                        p.setPreviewSize(best.width, best.height);
                    }
                    p.setPreviewFormat(ImageFormat.NV21);
                    try {
                        List<Integer> rates = p.getSupportedPreviewFrameRates();
                        if (rates != null && !rates.isEmpty()) {
                            int target = 15;
                            int chosen = rates.get(0);
                            for (int r : rates) if (Math.abs(r - target) < Math.abs(chosen - target)) chosen = r;
                            p.setPreviewFrameRate(chosen);
                        }
                    } catch (Throwable ignored) {}
                    applyZoom(p, pendingZoomPercent);
                    applyTorch(p, pendingTorch);
                    c.setParameters(p);
                    try {
                        c.setDisplayOrientation(90);
                    } catch (Throwable ignored) {}
                    try {
                        Camera.Size psz = c.getParameters().getPreviewSize();
                        if (psz != null) { previewW = psz.width; previewH = psz.height; }
                    } catch (Throwable ignored) {}
                    try {
                        // Camera1 needs a bound preview surface before startPreview() delivers frames.
                        previewSurface = new SurfaceTexture(10);
                        c.setPreviewTexture(previewSurface);
                    } catch (Throwable t) {
                        Log.w(TAG, "camera surface: " + t);
                    }
                    c.setPreviewCallback(new Camera.PreviewCallback() {
                        @Override public void onPreviewFrame(byte[] data, Camera cam) {
                            long now = System.currentTimeMillis();
                            if (now - lastFrameAt < 120) return;
                            lastFrameAt = now;
                            try {
                                YuvImage yuv = new YuvImage(data, ImageFormat.NV21, previewW, previewH, null);
                                ByteArrayOutputStream baos = new ByteArrayOutputStream(32768);
                                yuv.compressToJpeg(new Rect(0, 0, previewW, previewH), 68, baos);
                                latestFrame = baos.toByteArray();
                            } catch (Throwable ignored) {}
                        }
                    });
                    c.startPreview();
                    camera = c;
                    activeLensId = id;
                    ok[0] = true;
                } catch (Throwable t) {
                    err[0] = String.valueOf(t.getMessage());
                    Log.w(TAG, "camera open: " + t);
                }
            }
        }, true, 6000);
        if (!ok[0]) return Json.err("camera open failed: " + err[0]);
        return Json.ok("\"lens\":" + Json.str(lens) + ",\"id\":" + id);
    }

    private static void applyZoom(Camera.Parameters p, int percent) {
        try {
            if (!p.isZoomSupported()) return;
            int max = p.getMaxZoom();
            if (max <= 0) return;
            int z = (int) Math.round(max * Math.max(0, Math.min(800, percent) - 100) / 700.0);
            p.setZoom(Math.max(0, Math.min(max, z)));
        } catch (Throwable ignored) {}
    }

    private static void applyTorch(Camera.Parameters p, boolean on) {
        try {
            List<String> modes = p.getSupportedFlashModes();
            if (modes == null) return;
            if (on && modes.contains(Camera.Parameters.FLASH_MODE_TORCH)) p.setFlashMode(Camera.Parameters.FLASH_MODE_TORCH);
            else if (!on && modes.contains(Camera.Parameters.FLASH_MODE_OFF)) p.setFlashMode(Camera.Parameters.FLASH_MODE_OFF);
        } catch (Throwable ignored) {}
    }

    private static void releaseCamera() {
        if (camera == null) return;
        try { camera.setPreviewCallback(null); } catch (Throwable ignored) {}
        try { camera.stopPreview(); } catch (Throwable ignored) {}
        try { camera.release(); } catch (Throwable ignored) {}
        camera = null;
        latestFrame = null;
        try { if (previewSurface != null) previewSurface.release(); } catch (Throwable ignored) {}
        previewSurface = null;
    }

    static String close() {
        runOnCam(new Runnable() { @Override public void run() { releaseCamera(); } }, true, 3000);
        return Json.ok("\"open\":false");
    }

    static byte[] frame() {
        return latestFrame;
    }

    /** Capture a JPEG still from the open (or freshly opened) camera. */
    static byte[] photo(String lensName) {
        if (camera == null) {
            String r = open(lensName == null || lensName.isEmpty() ? lens : lensName);
            if (r.contains("\"ok\":false")) return null;
        }
        stillPhoto = null;
        stillAt = 0;
        final CountDownLatch latch = new CountDownLatch(1);
        runOnCam(new Runnable() {
            @Override public void run() {
                try {
                    if (camera == null) return;
                    camera.takePicture(null, null, new Camera.PictureCallback() {
                        @Override public void onPictureTaken(byte[] data, Camera cam) {
                            stillPhoto = data;
                            stillAt = System.currentTimeMillis();
                            latch.countDown();
                            try { cam.startPreview(); } catch (Throwable ignored) {}
                        }
                    });
                } catch (Throwable t) {
                    Log.w(TAG, "photo: " + t);
                    latch.countDown();
                }
            }
        }, false, 0);
        try { latch.await(6000, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        if (stillPhoto == null) {
            // Some Camera1 HALs (e.g. Xiaomi virtual-camera hooks) reject takePicture;
            // fall back to the latest preview frame as a JPEG still.
            for (int i = 0; i < 10 && latestFrame == null; i++) {
                try { Thread.sleep(100); } catch (InterruptedException ignored) {}
            }
            if (latestFrame != null) return latestFrame;
        }
        return stillPhoto;
    }

    static String torch(boolean on, Context ctx) {
        pendingTorch = on;
        if (camera != null) {
            runOnCam(new Runnable() {
                @Override public void run() {
                    try {
                        if (camera == null) return;
                        Camera.Parameters p = camera.getParameters();
                        applyTorch(p, pendingTorch);
                        camera.setParameters(p);
                    } catch (Throwable ignored) {}
                }
            }, false, 0);
            return Json.ok("\"torch\":" + on);
        }
        try {
            CameraManager cm = (CameraManager) ctx.getSystemService(Context.CAMERA_SERVICE);
            String id = null;
            for (String cid : cm.getCameraIdList()) {
                Integer facing = cm.getCameraCharacteristics(cid).get(CameraCharacteristics.LENS_FACING);
                if (facing != null && ("front".equals(lens) ? facing == CameraCharacteristics.LENS_FACING_FRONT : facing == CameraCharacteristics.LENS_FACING_BACK)) {
                    id = cid;
                    break;
                }
            }
            if (id == null && cm.getCameraIdList().length > 0) id = cm.getCameraIdList()[0];
            if (id == null) return Json.err("no camera");
            cm.setTorchMode(id, on);
            return Json.ok("\"torch\":" + on);
        } catch (Throwable t) {
            return Json.err("torch failed: " + t.getMessage());
        }
    }

    static String zoom(int percent) {
        pendingZoomPercent = Math.max(100, Math.min(800, percent));
        if (camera != null) {
            runOnCam(new Runnable() {
                @Override public void run() {
                    try {
                        if (camera == null) return;
                        Camera.Parameters p = camera.getParameters();
                        applyZoom(p, pendingZoomPercent);
                        camera.setParameters(p);
                    } catch (Throwable ignored) {}
                }
            }, false, 0);
        }
        return Json.ok("\"zoom\":" + pendingZoomPercent);
    }

    // ------------------------------------------------------------- video ---

    static synchronized String startVideo(Context ctx, String lensName) {
        if (recorder != null) return Json.err("already recording");
        if (lensName != null && !lensName.isEmpty()) lens = lensName;
        final int id = lensIdFor(lens);
        final String[] err = new String[]{null};
        final String[] out = new String[]{null};
        runOnCam(new Runnable() {
            @Override public void run() {
                File dir = ctx.getExternalFilesDir(Environment.DIRECTORY_MOVIES);
                if (dir == null) dir = ctx.getFilesDir();
                if (!dir.exists()) dir.mkdirs();
                File f = new File(dir, "cam-" + System.currentTimeMillis() + ".mp4");
                Camera c = null;
                try {
                    releaseCamera();
                    c = Camera.open(id);
                    try { c.setDisplayOrientation(90); } catch (Throwable ignored) {}
                    Camera.Parameters p = c.getParameters();
                    java.util.ArrayList<Camera.Size> cands = new java.util.ArrayList<>();
                    try {
                        List<Camera.Size> vs = p.getSupportedVideoSizes();
                        if (vs == null || vs.isEmpty()) vs = p.getSupportedPreviewSizes();
                        if (vs != null) {
                            java.util.List<Camera.Size> small = new java.util.ArrayList<>();
                            java.util.List<Camera.Size> rest = new java.util.ArrayList<>();
                            for (Camera.Size s : vs) {
                                if (s.width <= 1280 && s.height <= 720) small.add(s); else rest.add(s);
                            }
                            java.util.Collections.sort(small, new java.util.Comparator<Camera.Size>() {
                                @Override public int compare(Camera.Size a, Camera.Size b) { return b.width - a.width; }
                            });
                            java.util.Collections.sort(rest, new java.util.Comparator<Camera.Size>() {
                                @Override public int compare(Camera.Size a, Camera.Size b) { return a.width - b.width; }
                            });
                            cands.addAll(small);
                            cands.addAll(rest);
                        }
                    } catch (Throwable ignored) {}
                    if (cands.isEmpty()) cands.add(null);
                    boolean mic = ctx.checkSelfPermission("android.permission.RECORD_AUDIO") == PackageManager.PERMISSION_GRANTED;
                    try {
                        previewSurface = new SurfaceTexture(10);
                        c.setPreviewTexture(previewSurface);
                    } catch (Throwable ignored) {}
                    String lastErr = null;
                    // Try camcorder sizes largest-first; retry without audio if the audio encoder is rejected.
                    for (int pass = 0; pass < (mic ? 2 : 1); pass++) {
                        boolean withAudio = mic && pass == 0;
                        for (Camera.Size pick : cands) {
                            MediaRecorder mr = null;
                            try {
                                if (pick != null) {
                                    try { p.setPreviewSize(pick.width, pick.height); } catch (Throwable ignored) {}
                                    try { c.setParameters(p); } catch (Throwable ignored) {}
                                }
                                c.unlock();
                                mr = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(ctx) : new MediaRecorder();
                                mr.setCamera(c);
                                if (withAudio) mr.setAudioSource(MediaRecorder.AudioSource.MIC);
                                mr.setVideoSource(MediaRecorder.VideoSource.CAMERA);
                                mr.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
                                if (pick != null) mr.setVideoSize(pick.width, pick.height);
                                mr.setVideoFrameRate(30);
                                mr.setVideoEncodingBitRate(4000000);
                                mr.setVideoEncoder(MediaRecorder.VideoEncoder.H264);
                                if (withAudio) {
                                    mr.setAudioSamplingRate(48000);
                                    mr.setAudioChannels(1);
                                    mr.setAudioEncodingBitRate(128000);
                                    mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
                                }
                                mr.setOrientationHint(90);
                                mr.setOutputFile(f.getAbsolutePath());
                                mr.prepare();
                                mr.start();
                                recordCamera = c;
                                recorder = mr;
                                recordPath = f.getAbsolutePath();
                                out[0] = recordPath;
                                return;
                            } catch (Throwable t) {
                                lastErr = String.valueOf(t.getMessage()) + (pick != null ? " @" + pick.width + "x" + pick.height : "") + (withAudio ? " +audio" : "");
                                Log.w(TAG, "video start: " + t);
                                try { if (mr != null) { mr.reset(); mr.release(); } } catch (Throwable ignored) {}
                                try { c.lock(); } catch (Throwable ignored) {}
                                try { f.delete(); } catch (Throwable ignored) {}
                            }
                        }
                    }
                    err[0] = lastErr;
                    try { c.release(); } catch (Throwable ignored) {}
                    c = null;
                } catch (Throwable t) {
                    err[0] = String.valueOf(t.getMessage());
                    Log.w(TAG, "video start: " + t);
                    try { if (c != null) c.release(); } catch (Throwable ignored) {}
                }
            }
        }, true, 12000);
        if (err[0] != null) return Json.err("video start failed: " + err[0]);
        if (out[0] == null) return Json.err("video start failed: timeout");
        return Json.ok("\"path\":" + Json.str(out[0]) + ",\"file\":" + Json.str(new File(out[0]).getName()));
    }

    static synchronized String stopVideo() {
        final String path = recordPath;
        runOnCam(new Runnable() {
            @Override public void run() {
                try { if (recorder != null) { recorder.stop(); } } catch (Throwable ignored) {}
                try { if (recorder != null) { recorder.reset(); recorder.release(); } } catch (Throwable ignored) {}
                recorder = null;
                try { if (recordCamera != null) { recordCamera.lock(); recordCamera.release(); } } catch (Throwable ignored) {}
                recordCamera = null;
                try { if (previewSurface != null) previewSurface.release(); } catch (Throwable ignored) {}
                previewSurface = null;
            }
        }, true, 5000);
        recordPath = null;
        if (path == null) return Json.err("not recording");
        return Json.ok("\"path\":" + Json.str(path));
    }

    static boolean isRecording() { return recorder != null; }
}
