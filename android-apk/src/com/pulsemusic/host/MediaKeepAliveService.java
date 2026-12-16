package com.pulsemusic.host;

import android.app.*;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.*;
import android.media.audiofx.AudioEffect;
import android.media.audiofx.Visualizer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

public class MediaKeepAliveService extends Service {
    public static final String ACTION_UPDATE = "com.pulsemusic.host.UPDATE";
    public static final String ACTION_CMD = "com.pulsemusic.host.CMD";
    public static final String ACTION_PLAY_NATIVE = "com.pulsemusic.host.PLAY_NATIVE";
    public static final String ACTION_CTRL_NATIVE = "com.pulsemusic.host.CTRL_NATIVE";
    private static final String CH_ID = "pulsemusic_media_ch";

    private static volatile MediaKeepAliveService instance;
    private MediaSession mediaSession;
    private AudioManager audioManager;
    private AudioTrack silentAnchor;
    private MediaPlayer mediaPlayer;
    private Visualizer visualizer;
    private int audioSessionId = 0;
    private boolean sessionOpened = false;

    private static volatile boolean nativeMode = false;
    private static volatile boolean nativePrepared = false;
    private static volatile boolean nativePlaying = false;
    private static volatile String activeVid = "";
    private static volatile String lastError = "";
    private static volatile int[] liveFft16 = new int[16];
    private static volatile int liveBass = 0;
    private static volatile boolean hasHardwareVis = false;

    private String curTitle = "NextMusic", curArtist = "Gotowy", curThumb = "";
    private Bitmap cachedThumb = null;
    private boolean curPlaying = false;
    private float curVol = 0.85f;
    private long playSeq = 0L;

    public static boolean isNativeActive() {
        return nativeMode && instance != null;
    }

    public static JSONObject getPlaybackSnapshot() {
        JSONObject o = new JSONObject();
        try {
            MediaKeepAliveService svc = instance;
            long pos = 0, dur = 0;
            boolean pl = nativePlaying;
            if (svc != null && svc.mediaPlayer != null && nativePrepared) {
                try {
                    pos = Math.max(0, svc.mediaPlayer.getCurrentPosition());
                    dur = Math.max(0, svc.mediaPlayer.getDuration());
                    pl = svc.mediaPlayer.isPlaying();
                } catch (Throwable ignored) {}
            }
            JSONArray fft = new JSONArray();
            for (int v : liveFft16) fft.put(v);
            o.put("native_active", nativeMode)
             .put("prepared", nativePrepared)
             .put("playing", pl)
             .put("pos_ms", pos)
             .put("dur_ms", dur)
             .put("vid", activeVid)
             .put("error", lastError)
             .put("session_id", svc != null ? svc.audioSessionId : 0)
             .put("has_vis", hasHardwareVis)
             .put("bass", liveBass)
             .put("fft16", fft);
        } catch (Throwable ignored) {}
        return o;
    }

    public static void handleControlFromServer(Context ctx, JSONObject p) {
        String cmd = p.optString("cmd", "");
        if ("play".equals(cmd)) {
            Intent i = new Intent(ctx, MediaKeepAliveService.class).setAction(ACTION_PLAY_NATIVE);
            i.putExtra("vid", p.optString("vid", ""));
            i.putExtra("url", p.optString("url", ""));
            i.putExtra("title", p.optString("title", "NextMusic"));
            i.putExtra("artist", p.optString("artist", ""));
            i.putExtra("thumb", p.optString("thumb", ""));
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
        } else {
            Intent i = new Intent(ctx, MediaKeepAliveService.class).setAction(ACTION_CTRL_NATIVE);
            i.putExtra("cmd", cmd);
            i.putExtra("seek_ms", p.optLong("seek_ms", 0L));
            i.putExtra("volume", (float) p.optDouble("volume", 0.85));
            ctx.startService(i);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        LocalServer.ensureStarted(this);
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (Build.VERSION.SDK_INT >= 29 && audioManager != null) try { audioManager.setAllowedCapturePolicy(AudioAttributes.ALLOW_CAPTURE_BY_ALL); } catch (Throwable ignored) {}
        if (audioManager != null) {
            audioSessionId = audioManager.generateAudioSessionId();
            AudioAttributes attrs = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).setAllowedCapturePolicy(AudioAttributes.ALLOW_CAPTURE_BY_ALL).build();
            if (Build.VERSION.SDK_INT >= 26) audioManager.requestAudioFocus(new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(attrs).build());
            try {
                int sr = 8000, bufSize = Math.max(AudioTrack.getMinBufferSize(sr, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT), sr);
                silentAnchor = new AudioTrack.Builder().setAudioAttributes(attrs).setAudioFormat(new AudioFormat.Builder().setSampleRate(sr).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()).setBufferSizeInBytes(bufSize).setTransferMode(AudioTrack.MODE_STATIC).setSessionId(audioSessionId).build();
                byte[] zeros = new byte[bufSize]; silentAnchor.write(zeros, 0, zeros.length); silentAnchor.setLoopPoints(0, zeros.length / 2, -1);
            } catch (Throwable ignored) {}
        }

        mediaSession = new MediaSession(this, "NextMusicStandalone");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { if (nativeMode) resumeNative(); else MainActivity.dispatchJs("togglePlay"); }
            @Override public void onPause() { if (nativeMode) pauseNative(); else MainActivity.dispatchJs("togglePlay"); }
            @Override public void onSkipToNext() { MainActivity.dispatchJs("nextTrack"); }
            @Override public void onSkipToPrevious() { MainActivity.dispatchJs("prevTrack"); }
            @Override public void onSeekTo(long pos) { if (nativeMode && mediaPlayer != null && nativePrepared) { try { mediaPlayer.seekTo((int) pos); updateMediaSessionAndNotif(); } catch (Throwable ignored) {} } else MainActivity.sendMediaCommand("seek", pos); }
        });
        mediaSession.setActive(true);

        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.createNotificationChannel(new NotificationChannel(CH_ID, "NextMusic Odtwarzanie", NotificationManager.IMPORTANCE_LOW));
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK); else startForeground(1, n);
    }

    private void openViperSession(int sid) {
        if (sid <= 0) return;
        if (sessionOpened && audioSessionId == sid) return;
        closeViperSession();
        audioSessionId = sid;
        sessionOpened = true;
        Intent i = new Intent(AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION);
        i.putExtra(AudioEffect.EXTRA_AUDIO_SESSION, sid);
        i.putExtra(AudioEffect.EXTRA_PACKAGE_NAME, getPackageName());
        i.putExtra(AudioEffect.EXTRA_CONTENT_TYPE, AudioEffect.CONTENT_TYPE_MUSIC);
        sendBroadcast(i);
        LogBus.add("VIPER", "Otwarto natywna sesje audio (id=" + sid + ")");
    }

    private void closeViperSession() {
        if (!sessionOpened || audioSessionId <= 0) return;
        sessionOpened = false;
        Intent i = new Intent(AudioEffect.ACTION_CLOSE_AUDIO_EFFECT_CONTROL_SESSION);
        i.putExtra(AudioEffect.EXTRA_AUDIO_SESSION, audioSessionId);
        i.putExtra(AudioEffect.EXTRA_PACKAGE_NAME, getPackageName());
        i.putExtra(AudioEffect.EXTRA_CONTENT_TYPE, AudioEffect.CONTENT_TYPE_MUSIC);
        sendBroadcast(i);
    }

    private void attachVisualizerIfPermitted(int sid) {
        releaseVisualizer();
        if (sid <= 0 || checkSelfPermission("android.permission.RECORD_AUDIO") != PackageManager.PERMISSION_GRANTED) {
            hasHardwareVis = false;
            return;
        }
        try {
            Visualizer v = new Visualizer(sid);
            int[] range = Visualizer.getCaptureSizeRange();
            int size = Math.min(512, range[1]);
            v.setCaptureSize(size);
            v.setDataCaptureListener(new Visualizer.OnDataCaptureListener() {
                @Override public void onWaveFormDataCapture(Visualizer vis, byte[] wf, int sr) {}
                @Override public void onFftDataCapture(Visualizer vis, byte[] fft, int sr) {
                    if (fft == null || fft.length < 32) return;
                    int bins = fft.length / 2;
                    int[] bands = new int[16];
                    int bassSum = 0;
                    for (int b = 0; b < 16; b++) {
                        int lo = Math.max(1, (int) Math.pow(bins, b / 16.0));
                        int hi = Math.max(lo + 1, Math.min(bins - 1, (int) Math.pow(bins, (b + 1) / 16.0)));
                        double maxM = 0;
                        for (int k = lo; k <= hi && (2 * k + 1) < fft.length; k++) {
                            double re = fft[2 * k], im = fft[2 * k + 1];
                            double mag = Math.hypot(re, im);
                            if (mag > maxM) maxM = mag;
                        }
                        int val = (int) Math.max(0, Math.min(255, maxM * 3.2));
                        bands[b] = val;
                        if (b <= 2) bassSum += val;
                    }
                    liveFft16 = bands;
                    liveBass = bassSum / 3;
                }
            }, Visualizer.getMaxCaptureRate() / 2, false, true);
            v.setEnabled(true);
            visualizer = v;
            hasHardwareVis = true;
        } catch (Throwable ignored) {
            hasHardwareVis = false;
        }
    }

    private void releaseVisualizer() {
        hasHardwareVis = false;
        if (visualizer != null) {
            try { visualizer.setEnabled(false); visualizer.release(); } catch (Throwable ignored) {}
            visualizer = null;
        }
    }

    /** Re-bind Visualizer po przyznaniu RECORD_AUDIO (wywolywane z MainActivity.onRequestPermissionsResult). */
    public static void tryReattachVisualizer() {
        MediaKeepAliveService svc = instance;
        if (svc == null) return;
        if (!nativeMode || !nativePrepared) return;
        try {
            MediaPlayer mp = svc.mediaPlayer;
            if (mp != null) svc.attachVisualizerIfPermitted(mp.getAudioSessionId());
        } catch (Throwable ignored) {}
    }

    private void releaseMediaPlayer() {
        nativePrepared = false;
        nativePlaying = false;
        releaseVisualizer();
        if (mediaPlayer != null) {
            try { mediaPlayer.reset(); } catch (Throwable ignored) {}
            try { mediaPlayer.release(); } catch (Throwable ignored) {}
            mediaPlayer = null;
        }
    }

    private void playNativeUrl(final String vid, final String url, final String title, final String artist, final String thumb) {
        final long mySeq = ++playSeq;
        nativeMode = true;
        nativePrepared = false;
        nativePlaying = false;
        activeVid = vid != null ? vid : "";
        lastError = "";
        curTitle = (title != null && !title.isEmpty()) ? title : "NextMusic";
        curArtist = artist != null ? artist : "";
        curPlaying = true;
        if (silentAnchor != null) try { if (silentAnchor.getPlayState() == AudioTrack.PLAYSTATE_PLAYING) silentAnchor.pause(); } catch (Throwable ignored) {}

        fetchThumbAsync(thumb);
        releaseMediaPlayer();

        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(MediaNotificationService.NOTIF_ID);
        } catch (Throwable ignored) {}

        try {
            MediaPlayer mp = new MediaPlayer();
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .setAllowedCapturePolicy(AudioAttributes.ALLOW_CAPTURE_BY_ALL)
                .build();
            mp.setAudioAttributes(attrs);
            mp.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            int mpSid = mp.getAudioSessionId();
            openViperSession(mpSid);

            mp.setOnPreparedListener(m -> {
                if (mySeq != playSeq) { try { m.release(); } catch (Throwable ignored) {} return; }
                nativePrepared = true;
                nativePlaying = true;
                curPlaying = true;
                try { m.setVolume(curVol, curVol); m.start(); } catch (Throwable ignored) {}
                int sid = m.getAudioSessionId();
                openViperSession(sid);
                attachVisualizerIfPermitted(sid);
                updateMediaSessionAndNotif();
            });
            mp.setOnCompletionListener(m -> {
                if (mySeq != playSeq) return;
                nativePlaying = false;
                curPlaying = false;
                updateMediaSessionAndNotif();
                MainActivity.dispatchJs("__onNativePlayerEnded");
            });
            mp.setOnErrorListener((m, what, extra) -> {
                if (mySeq != playSeq) return true;
                nativePrepared = false;
                nativePlaying = false;
                nativeMode = false;
                lastError = "MediaPlayer err " + what + "/" + extra;
                LogBus.add("ERR", lastError + " -> fallback IFrame");
                MainActivity.dispatchJs("__onNativePlayerError");
                return true;
            });

            mediaPlayer = mp;
            mp.setDataSource(url);
            mp.prepareAsync();
            updateMediaSessionAndNotif();
        } catch (Throwable e) {
            nativeMode = false;
            lastError = e.getMessage() != null ? e.getMessage() : "init_err";
            MainActivity.dispatchJs("__onNativePlayerError");
        }
    }

    private void pauseNative() {
        if (mediaPlayer != null && nativePrepared) {
            try { if (mediaPlayer.isPlaying()) mediaPlayer.pause(); } catch (Throwable ignored) {}
        }
        nativePlaying = false;
        curPlaying = false;
        updateMediaSessionAndNotif();
    }

    private void resumeNative() {
        if (mediaPlayer != null && nativePrepared) {
            try { mediaPlayer.start(); nativePlaying = true; curPlaying = true; } catch (Throwable ignored) {}
            updateMediaSessionAndNotif();
        }
    }

    private void fetchThumbAsync(final String url) {
        if (url == null || url.isEmpty() || url.equals(curThumb)) return;
        curThumb = url;
        new Thread(() -> {
            try {
                String target = url.startsWith("/") ? ("http://127.0.0.1:8000" + url) : url;
                HttpURLConnection c = (HttpURLConnection) new URL(target).openConnection();
                c.setConnectTimeout(4000); c.setReadTimeout(4000);
                try (InputStream is = c.getInputStream()) {
                    Bitmap bmp = BitmapFactory.decodeStream(is);
                    if (bmp != null && url.equals(curThumb)) {
                        cachedThumb = bmp;
                        updateMediaSessionAndNotif();
                    }
                }
            } catch (Throwable ignored) {}
        }).start();
    }

    private void updateMediaSessionAndNotif() {
        if (mediaSession == null) return;
        long dur = 0, pos = 0;
        if (nativeMode && mediaPlayer != null && nativePrepared) {
            try { dur = Math.max(0, mediaPlayer.getDuration()); pos = Math.max(0, mediaPlayer.getCurrentPosition()); } catch (Throwable ignored) {}
        }
        MediaMetadata.Builder mb = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, curTitle)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, curArtist);
        if (dur > 0) mb.putLong(MediaMetadata.METADATA_KEY_DURATION, dur);
        if (cachedThumb != null) mb.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cachedThumb);
        mediaSession.setMetadata(mb.build());

        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO;
        mediaSession.setPlaybackState(new PlaybackState.Builder()
            .setActions(actions)
            .setState(curPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                nativeMode ? pos : PlaybackState.PLAYBACK_POSITION_UNKNOWN, curPlaying ? 1.0f : 0.0f)
            .build());
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(1, buildNotification());
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String act = intent.getAction();
            if (ACTION_PLAY_NATIVE.equals(act)) {
                playNativeUrl(intent.getStringExtra("vid"), intent.getStringExtra("url"), intent.getStringExtra("title"), intent.getStringExtra("artist"), intent.getStringExtra("thumb"));
            } else if (ACTION_CTRL_NATIVE.equals(act)) {
                String cmd = intent.getStringExtra("cmd");
                if ("pause".equals(cmd)) pauseNative();
                else if ("resume".equals(cmd)) resumeNative();
                else if ("toggle".equals(cmd)) { if (nativePlaying) pauseNative(); else resumeNative(); }
                else if ("seek".equals(cmd) && mediaPlayer != null && nativePrepared) {
                    try { mediaPlayer.seekTo((int) Math.max(0, intent.getLongExtra("seek_ms", 0L))); updateMediaSessionAndNotif(); } catch (Throwable ignored) {}
                } else if ("volume".equals(cmd)) {
                    curVol = Math.max(0.05f, Math.min(1.0f, intent.getFloatExtra("volume", 0.85f)));
                    if (mediaPlayer != null && nativePrepared) try { mediaPlayer.setVolume(curVol, curVol); } catch (Throwable ignored) {}
                } else if ("stop".equals(cmd)) {
                    nativeMode = false;
                    releaseMediaPlayer();
                }
            } else if (ACTION_CMD.equals(act)) {
                String cmd = intent.getStringExtra("cmd");
                if (nativeMode && "togglePlay".equals(cmd)) { if (nativePlaying) pauseNative(); else resumeNative(); }
                else if (cmd != null) MainActivity.dispatchJs(cmd);
            } else if (ACTION_UPDATE.equals(act) && !nativeMode) {
                curTitle = intent.getStringExtra("title"); curArtist = intent.getStringExtra("artist"); curPlaying = intent.getBooleanExtra("playing", false);
                if (curTitle == null) curTitle = "NextMusic"; if (curArtist == null) curArtist = "";
                if (audioSessionId > 0) openViperSession(audioSessionId);
                if (silentAnchor != null) try { if (curPlaying && silentAnchor.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) silentAnchor.play(); else if (!curPlaying && silentAnchor.getPlayState() == AudioTrack.PLAYSTATE_PLAYING) silentAnchor.pause(); } catch (Throwable ignored) {}
                updateMediaSessionAndNotif();
            }
        }
        return START_STICKY;
    }

    private PendingIntent cmdIntent(String cmd, int code) {
        return PendingIntent.getService(this, code, new Intent(this, MediaKeepAliveService.class).setAction(ACTION_CMD).putExtra("cmd", cmd), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification buildNotification() {
        PendingIntent piOpen = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder nb = new Notification.Builder(this, CH_ID)
            .setContentTitle(curTitle)
            .setContentText(curArtist)
            .setSmallIcon(android.R.drawable.stat_sys_headset)
            .setContentIntent(piOpen)
            .setOngoing(curPlaying)
            .setOnlyAlertOnce(true)
            .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, "Prev", cmdIntent("prevTrack", 1)).build())
            .addAction(new Notification.Action.Builder(curPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play, curPlaying ? "Pause" : "Play", cmdIntent("togglePlay", 2)).build())
            .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next, "Next", cmdIntent("nextTrack", 3)).build())
            .setStyle(new Notification.MediaStyle().setMediaSession(mediaSession.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        if (cachedThumb != null) nb.setLargeIcon(cachedThumb);
        return nb.build();
    }

    @Override
    public void onDestroy() {
        instance = null;
        releaseMediaPlayer();
        closeViperSession();
        if (silentAnchor != null) try { silentAnchor.release(); } catch (Throwable ignored) {}
        if (mediaSession != null) try { mediaSession.release(); } catch (Throwable ignored) {}
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
