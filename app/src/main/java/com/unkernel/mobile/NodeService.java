package com.unkernel.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Map;

public class NodeService extends Service {

    private static final String TAG = "Unkernel";
    private static final String CHANNEL_ID = "unkernel";
    private static final int NOTIFICATION_ID = 1;
    private static final String ACTION_STOP = "com.unkernel.mobile.STOP";

    public static volatile int port = 0;
    public static volatile String status = "Starting\u2026";

    private Process proc;
    private Thread worker;
    private volatile String note = "Starting runtime";

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "Unkernel guest", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Keeps the unkernel guest running");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.createNotificationChannel(channel);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            shutdown();
            stopSelf();
            return START_NOT_STICKY;
        }
        startForegroundCompat();
        if (proc == null && (worker == null || !worker.isAlive())) {
            worker = new Thread(this::boot, "node-boot");
            worker.start();
        }
        return START_STICKY;
    }

    private void startForegroundCompat() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent open = PendingIntent.getActivity(
                this, 0, new Intent(this, MainActivity.class), flags);
        PendingIntent stop = PendingIntent.getService(
                this, 1, new Intent(this, NodeService.class).setAction(ACTION_STOP), flags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setSmallIcon(R.drawable.ic_stat_unkernel)
                .setContentTitle("Unkernel")
                .setContentText(note)
                .setContentIntent(open)
                .setOngoing(true)
                .setShowWhen(false)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stop);

        Notification notification = builder.build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void setNote(String text) {
        note = text;
        if (Build.VERSION.SDK_INT >= 26) startForegroundCompat();
    }

    private void boot() {
        File root = new File(getFilesDir(), "node");
        try {
            status = "Preparing runtime\u2026";
            setNote("Preparing runtime");
            AssetInstaller.install(this, root);

            File binary = new File(getApplicationInfo().nativeLibraryDir, "libnode.so");
            if (!binary.isFile()) {
                throw new IOException("libnode.so not found in " + binary.getParent());
            }

            File tmp = new File(getCacheDir(), "tmp");
            if (!tmp.isDirectory() && !tmp.mkdirs()) {
                throw new IOException("cannot create " + tmp);
            }
            File cache = new File(getFilesDir(), ".cache");
            if (!cache.isDirectory() && !cache.mkdirs()) {
                throw new IOException("cannot create " + cache);
            }

            ProcessBuilder builder = new ProcessBuilder(binary.getAbsolutePath(), "server.js");
            builder.directory(root);
            builder.redirectErrorStream(true);
            Map<String, String> env = builder.environment();
            env.put("HOME", getFilesDir().getAbsolutePath());
            env.put("TMPDIR", tmp.getAbsolutePath());
            env.put("XDG_CACHE_HOME", cache.getAbsolutePath());
            env.put("UNKERNEL_CACHE_DIR", new File(cache, "unkernel").getAbsolutePath());
            String proxy = SystemProxy.detect(this);
            if (proxy != null && !proxy.isEmpty()) {
                env.put("UNKERNEL_PROXY", proxy);
                Log.i(TAG, "system proxy " + proxy);
            }
            env.put("TERM", "xterm-256color");
            env.put("LANG", "C.UTF-8");
            env.put("PATH", "/product/bin:/apex/com.android.runtime/bin:/system/bin:/system/xbin");
            env.remove("LD_PRELOAD");
            env.remove("LD_LIBRARY_PATH");
            env.remove("NODE_OPTIONS");

            status = "Starting Node.js\u2026";
            setNote("Starting Node.js");
            Process process = builder.start();
            proc = process;
            Log.i(TAG, "node started");

            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8));
            String line;
            while ((line = reader.readLine()) != null) {
                Log.i(TAG, "node: " + line);
                if (line.startsWith("PORT ")) {
                    try {
                        port = Integer.parseInt(line.substring(5).trim());
                        status = "Ready";
                        setNote("Running on port " + port);
                    } catch (NumberFormatException e) {
                        Log.w(TAG, "bad port line: " + line);
                    }
                }
            }

            int code = process.waitFor();
            Log.i(TAG, "node exited with " + code);
            if (port == 0) {
                status = "Node.js exited (" + code + ")";
                setNote(status);
            }
        } catch (Throwable t) {
            Log.e(TAG, "boot failed", t);
            status = "Error: " + t.getMessage();
            setNote("Error: " + t.getMessage());
        } finally {
            proc = null;
            port = 0;
        }
    }

    private void shutdown() {
        status = "Stopping\u2026";
        note = "Stopping";
        Process process = proc;
        if (process != null) {
            process.destroy();
            try {
                if (!process.waitFor(4, java.util.concurrent.TimeUnit.SECONDS)) {
                    process.destroyForcibly();
                }
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        proc = null;
        port = 0;
        status = "Stopped";
    }

    @Override
    public void onDestroy() {
        if (worker != null) worker.interrupt();
        shutdown();
        super.onDestroy();
    }
}
