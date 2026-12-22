package com.pramod.androidcommander.agent;

import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.util.Log;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;

/**
 * Raw 16 kHz mono PCM push-to-talk audio bridge on port 8766:
 *   PC -> phone : streamed straight to an AudioTrack on the ALARM usage
 *                 (play through speaker even when the phone is locked/silent).
 *   phone -> PC : phone microphone streamed back to the PC (two-way talk).
 */
public class WalkieServer {
    static final String TAG = "ACAgent";
    static final int PORT = 8766;
    static final int SAMPLE_RATE = 16000;

    private static volatile boolean running = false;
    private static ServerSocket server;
    private static Thread acceptThread;
    private static volatile Session session;

    static boolean isRunning() { return running; }

    static void start(Context ctx) {
        if (running) return;
        running = true;
        final Context app = ctx.getApplicationContext();
        acceptThread = new Thread(new Runnable() {
            @Override public void run() {
                try {
                    server = new ServerSocket();
                    server.setReuseAddress(true);
                    server.bind(new InetSocketAddress(PORT));
                    while (running) {
                        final Socket sock = server.accept();
                        new Thread(new Runnable() {
                            @Override public void run() {
                                Session s = new Session(app, sock);
                                s.run();
                            }
                        }, "walkie-session").start();
                    }
                } catch (Throwable t) {
                    if (running) Log.w(TAG, "walkie server stopped: " + t);
                }
            }
        }, "walkie-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    static void stop() {
        running = false;
        try { if (server != null) server.close(); } catch (Throwable ignored) {}
        server = null;
    }

    static class Session {
        private final Context ctx;
        private final Socket sock;
        private AudioTrack track;
        private AudioRecord record;
        private volatile boolean alive = true;

        Session(Context ctx, Socket sock) {
            this.ctx = ctx;
            this.sock = sock;
        }

        void run() {
            try {
                sock.setTcpNoDelay(true);
                final InputStream in = sock.getInputStream();
                final OutputStream out = sock.getOutputStream();

                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build();
                AudioFormat fmt = new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build();
                track = new AudioTrack.Builder()
                        .setAudioAttributes(attrs)
                        .setAudioFormat(fmt)
                        .setBufferSizeInBytes(SAMPLE_RATE * 2 * 2)
                        .setTransferMode(AudioTrack.MODE_STREAM)
                        .build();
                track.play();

                final boolean canRecord = ctx.checkSelfPermission("android.permission.RECORD_AUDIO")
                        == PackageManager.PERMISSION_GRANTED;
                if (canRecord) {
                    try {
                        int min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                        record = new AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE,
                                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                                Math.max(min * 2, SAMPLE_RATE / 2));
                        record.startRecording();
                    } catch (Throwable t) {
                        record = null;
                        Log.w(TAG, "walkie mic: " + t);
                    }
                }

                Thread sender = null;
                if (record != null) {
                    sender = new Thread(new Runnable() {
                        @Override public void run() {
                            byte[] buf = new byte[640];
                            try {
                                while (alive) {
                                    int n = record.read(buf, 0, buf.length);
                                    if (n <= 0) break;
                                    out.write(buf, 0, n);
                                    out.flush();
                                }
                            } catch (Throwable ignored) {
                            } finally {
                                alive = false;
                                closeQuietly();
                            }
                        }
                    }, "walkie-tx");
                    sender.setDaemon(true);
                    sender.start();
                }

                byte[] buf = new byte[1280];
                int n;
                while (alive && (n = in.read(buf)) > 0) {
                    if (track != null) track.write(buf, 0, n);
                }
            } catch (Throwable ignored) {
            } finally {
                alive = false;
                closeQuietly();
            }
        }

        private void closeQuietly() {
            try { if (record != null) { record.stop(); record.release(); } } catch (Throwable ignored) {}
            record = null;
            try { if (track != null) { track.stop(); track.release(); } } catch (Throwable ignored) {}
            track = null;
            try { sock.close(); } catch (Throwable ignored) {}
        }
    }
}
