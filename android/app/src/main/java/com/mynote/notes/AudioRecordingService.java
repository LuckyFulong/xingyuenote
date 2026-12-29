package com.mynote.notes;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Foreground service that records AAC (.m4a) audio via Android's native MediaRecorder
 * so long voice notes survive screen lock and background app switching, with pause/resume,
 * notification bar controls, and automatic rescue if the task is swiped away.
 */
public class AudioRecordingService extends Service {
    public static final String ACTION_START = "com.mynote.notes.action.START_AUDIO_RECORDING";
    public static final String ACTION_PAUSE = "com.mynote.notes.action.PAUSE_AUDIO_RECORDING";
    public static final String ACTION_RESUME = "com.mynote.notes.action.RESUME_AUDIO_RECORDING";
    public static final String ACTION_STOP = "com.mynote.notes.action.STOP_AUDIO_RECORDING";
    public static final String ACTION_NOTIF_PAUSE = "com.mynote.notes.action.NOTIF_PAUSE_AUDIO";
    public static final String ACTION_NOTIF_RESUME = "com.mynote.notes.action.NOTIF_RESUME_AUDIO";
    public static final String ACTION_NOTIF_STOP_SAVE = "com.mynote.notes.action.NOTIF_STOP_SAVE_AUDIO";

    private static final String CHANNEL_ID = "xingyuenote_audio_recording_v2";
    private static final String PENDING_DIR_NAME = "pending_recordings";
    private static final int NOTIFICATION_ID = 4201;

    private static final Object LOCK = new Object();
    private static MediaRecorder recorder;
    private static File activeFile;
    private static long segmentStartedAtMs;
    private static long accumulatedMs;
    private static boolean recording;
    private static boolean paused;
    private static String lastError;

    public static class StopResult {
        public final File file;
        public final int durationSec;
        public final String error;

        public StopResult(File file, int durationSec, String error) {
            this.file = file;
            this.durationSec = durationSec;
            this.error = error;
        }
    }

    public static boolean isRecording() {
        synchronized (LOCK) {
            return recording;
        }
    }

    public static boolean isPaused() {
        synchronized (LOCK) {
            return recording && paused;
        }
    }

    private static long currentElapsedMsLocked() {
        if (!recording) return 0L;
        if (paused || segmentStartedAtMs <= 0L) return accumulatedMs;
        return accumulatedMs + Math.max(0L, System.currentTimeMillis() - segmentStartedAtMs);
    }

    public static int getElapsedSec() {
        synchronized (LOCK) {
            return (int) Math.max(0L, currentElapsedMsLocked() / 1000L);
        }
    }

    public static String startRecordingSync(Context context) {
        synchronized (LOCK) {
            if (recording) {
                return "当前已有正在进行的录音";
            }
            lastError = null;
            try {
                File dir = new File(context.getCacheDir(), "recordings");
                if (!dir.exists() && !dir.mkdirs()) {
                    return "无法创建本地录音缓存目录";
                }
                String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
                File out = new File(dir, "语音笔记_" + stamp + ".m4a");

                MediaRecorder mr = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                    ? new MediaRecorder(context)
                    : new MediaRecorder();
                mr.setAudioSource(MediaRecorder.AudioSource.MIC);
                mr.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
                mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
                mr.setAudioChannels(1);
                mr.setAudioSamplingRate(44100);
                mr.setAudioEncodingBitRate(64000);
                mr.setOutputFile(out.getAbsolutePath());
                mr.prepare();
                mr.start();

                recorder = mr;
                activeFile = out;
                accumulatedMs = 0L;
                segmentStartedAtMs = System.currentTimeMillis();
                recording = true;
                paused = false;

                Intent svc = new Intent(context, AudioRecordingService.class);
                svc.setAction(ACTION_START);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(svc);
                } else {
                    context.startService(svc);
                }
                return null;
            } catch (Exception e) {
                releaseRecorderLocked(true);
                lastError = e.getMessage() != null ? e.getMessage() : "启动原生录音失败";
                return lastError;
            }
        }
    }

    public static String pauseRecordingSync(Context context) {
        synchronized (LOCK) {
            if (!recording || recorder == null) {
                return "当前没有正在进行的录音";
            }
            if (paused) return null;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
                return "当前 Android 系统版本不支持暂停录音";
            }
            try {
                recorder.pause();
                accumulatedMs = currentElapsedMsLocked();
                segmentStartedAtMs = 0L;
                paused = true;
                Intent svc = new Intent(context, AudioRecordingService.class);
                svc.setAction(ACTION_PAUSE);
                context.startService(svc);
                return null;
            } catch (Exception e) {
                return e.getMessage() != null ? e.getMessage() : "暂停录音失败";
            }
        }
    }

    public static String resumeRecordingSync(Context context) {
        synchronized (LOCK) {
            if (!recording || recorder == null) {
                return "当前没有正在进行的录音";
            }
            if (!paused) return null;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
                return "当前 Android 系统版本不支持恢复录音";
            }
            try {
                recorder.resume();
                segmentStartedAtMs = System.currentTimeMillis();
                paused = false;
                Intent svc = new Intent(context, AudioRecordingService.class);
                svc.setAction(ACTION_RESUME);
                context.startService(svc);
                return null;
            } catch (Exception e) {
                return e.getMessage() != null ? e.getMessage() : "继续录音失败";
            }
        }
    }

    public static StopResult stopRecordingSync(Context context, boolean discard) {
        synchronized (LOCK) {
            if (!recording || recorder == null) {
                return new StopResult(null, 0, "当前没有正在进行的录音");
            }
            File out = activeFile;
            int durationSec = Math.max(1, (int) Math.round(currentElapsedMsLocked() / 1000.0));
            String err = null;
            try {
                // Some Android OEM MediaRecorder implementations fail if stop() is called while paused
                if (paused && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    try {
                        recorder.resume();
                    } catch (Exception ignored) {
                    }
                }
                recorder.stop();
            } catch (Exception e) {
                err = e.getMessage() != null ? e.getMessage() : "停止录音失败";
            } finally {
                releaseRecorderLocked(discard || err != null);
                try {
                    Intent svc = new Intent(context, AudioRecordingService.class);
                    context.stopService(svc);
                } catch (Exception ignored) {
                }
            }
            if (discard) {
                return new StopResult(null, 0, null);
            }
            if (err != null || out == null || !out.exists() || out.length() == 0) {
                return new StopResult(null, 0, err != null ? err : "录音文件为空");
            }
            return new StopResult(out, durationSec, null);
        }
    }

    private static void releaseRecorderLocked(boolean deleteFile) {
        if (recorder != null) {
            try {
                recorder.reset();
            } catch (Exception ignored) {
            }
            try {
                recorder.release();
            } catch (Exception ignored) {
            }
            recorder = null;
        }
        if (deleteFile && activeFile != null && activeFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            activeFile.delete();
        }
        activeFile = null;
        segmentStartedAtMs = 0L;
        accumulatedMs = 0L;
        recording = false;
        paused = false;
    }

    public static class PendingRecording {
        public final File file;
        public final int durationSec;
        public final String name;
        public final String reason;

        public PendingRecording(File file, int durationSec, String name, String reason) {
            this.file = file;
            this.durationSec = durationSec;
            this.name = name;
            this.reason = reason;
        }
    }

    public static boolean stopRecordingToPendingSync(Context context, String reason) {
        StopResult res = stopRecordingSync(context, false);
        if (res.error != null || res.file == null || !res.file.exists() || res.file.length() == 0) {
            return false;
        }
        try {
            File dir = new File(context.getFilesDir(), PENDING_DIR_NAME);
            if (!dir.exists() && !dir.mkdirs()) return false;
            File targetAudio = new File(dir, "pending.m4a");
            File targetMeta = new File(dir, "pending.meta");
            try (FileInputStream in = new FileInputStream(res.file);
                 FileOutputStream out = new FileOutputStream(targetAudio)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                out.flush();
            }
            String meta = res.durationSec + "\n" + res.file.getName() + "\n" + (reason != null ? reason : "task_removed");
            try (FileOutputStream out = new FileOutputStream(targetMeta)) {
                out.write(meta.getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
            //noinspection ResultOfMethodCallIgnored
            res.file.delete();
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    public static PendingRecording consumePendingRecordingSync(Context context) {
        File dir = new File(context.getFilesDir(), PENDING_DIR_NAME);
        File audio = new File(dir, "pending.m4a");
        File meta = new File(dir, "pending.meta");
        if (!audio.exists() || audio.length() == 0) {
            if (meta.exists()) { //noinspection ResultOfMethodCallIgnored
                meta.delete();
            }
            return null;
        }
        int durationSec = 1;
        String name = "语音笔记_恢复.m4a";
        String reason = "task_removed";
        if (meta.exists()) {
            try (FileInputStream in = new FileInputStream(meta)) {
                byte[] buf = new byte[(int) Math.min(meta.length(), 4096)];
                int n = in.read(buf);
                if (n > 0) {
                    String[] lines = new String(buf, 0, n, StandardCharsets.UTF_8).split("\n");
                    if (lines.length >= 1) durationSec = Math.max(1, Integer.parseInt(lines[0].trim()));
                    if (lines.length >= 2 && !lines[1].trim().isEmpty()) name = lines[1].trim();
                    if (lines.length >= 3 && !lines[2].trim().isEmpty()) reason = lines[2].trim();
                }
            } catch (Exception ignored) {
            }
            //noinspection ResultOfMethodCallIgnored
            meta.delete();
        }
        return new PendingRecording(audio, durationSec, name, reason);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_NOTIF_PAUSE.equals(action)) {
            pauseRecordingSync(getApplicationContext());
            return START_NOT_STICKY;
        }
        if (ACTION_NOTIF_RESUME.equals(action)) {
            resumeRecordingSync(getApplicationContext());
            return START_NOT_STICKY;
        }
        if (ACTION_NOTIF_STOP_SAVE.equals(action)) {
            stopRecordingToPendingSync(getApplicationContext(), "notification");
            stopSelf();
            return START_NOT_STICKY;
        }
        ensureChannel();
        Notification notification = buildNotification(ACTION_PAUSE.equals(action) || isPaused());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (isRecording()) {
            stopRecordingToPendingSync(getApplicationContext(), "task_removed");
        }
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "语音笔记录音控制",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            ch.setDescription("用于在通知栏和锁屏界面显示实时录音计时与暂停/停止按钮");
            ch.setSound(null, null);
            ch.enableVibration(false);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
    }

    private static String formatSec(int totalSec) {
        int m = Math.max(0, totalSec) / 60;
        int s = Math.max(0, totalSec) % 60;
        return String.format(Locale.US, "%02d:%02d", m, s);
    }

    private Notification buildNotification(boolean isPausedState) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent openPi = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        Intent toggleIntent = new Intent(this, AudioRecordingService.class);
        toggleIntent.setAction(isPausedState ? ACTION_NOTIF_RESUME : ACTION_NOTIF_PAUSE);
        PendingIntent togglePi = PendingIntent.getService(this, 1, toggleIntent, piFlags);

        Intent stopIntent = new Intent(this, AudioRecordingService.class);
        stopIntent.setAction(ACTION_NOTIF_STOP_SAVE);
        PendingIntent stopPi = PendingIntent.getService(this, 2, stopIntent, piFlags);

        long elapsedMs;
        synchronized (LOCK) {
            elapsedMs = currentElapsedMsLocked();
        }

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(isPausedState ? ("星月笔记录音已暂停 · " + formatSec((int) (elapsedMs / 1000L))) : "星月笔记正在录音")
            .setContentText(isPausedState ? "点击返回笔记继续或保存录音" : "可在通知栏直接暂停或停止保存")
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setSilent(true)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openPi)
            .addAction(0, isPausedState ? "继续" : "暂停", togglePi)
            .addAction(0, "停止并保存", stopPi);

        if (!isPausedState) {
            builder.setShowWhen(true)
                .setUsesChronometer(true)
                .setWhen(System.currentTimeMillis() - elapsedMs);
        } else {
            builder.setShowWhen(false).setUsesChronometer(false);
        }
        return builder.build();
    }
}
