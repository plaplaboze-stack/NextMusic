package com.pulsemusic.host;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

public class MediaNotificationService extends Service {
    public static final String CHANNEL_ID = "pulse_playback";
    public static final int NOTIF_ID = 7001;

    public static final String ACTION_UPDATE = "com.pulsemusic.host.MEDIA_UPDATE";
    public static final String ACTION_PLAY = "com.pulsemusic.host.MEDIA_PLAY";
    public static final String ACTION_PAUSE = "com.pulsemusic.host.MEDIA_PAUSE";
    public static final String ACTION_NEXT = "com.pulsemusic.host.MEDIA_NEXT";
    public static final String ACTION_PREV = "com.pulsemusic.host.MEDIA_PREV";
    public static final String ACTION_STOP = "com.pulsemusic.host.MEDIA_STOP";

    private MediaSession mediaSession;
    private String lastTitle = "NextMusic";
    private String lastArtist = "Gotowy do odtwarzania";
    private String lastThumbUrl = "";
    private Bitmap cachedBitmap = null;
    private boolean lastPlaying = false;
    private long lastDurationMs = 0L;
    private long lastPositionMs = 0L;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        mediaSession = new MediaSession(this, "NextMusicSession");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { MainActivity.sendMediaCommand("play", 0); }
            @Override public void onPause() { MainActivity.sendMediaCommand("pause", 0); }
            @Override public void onSkipToNext() { MainActivity.sendMediaCommand("next", 0); }
            @Override public void onSkipToPrevious() { MainActivity.sendMediaCommand("prev", 0); }
            @Override public void onSeekTo(long pos) { MainActivity.sendMediaCommand("seek", pos); }
        });
        mediaSession.setActive(true);
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Odtwarzanie muzyki", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String act = intent.getAction();
        if (ACTION_PLAY.equals(act)) { MainActivity.sendMediaCommand("play", 0); return START_STICKY; }
        if (ACTION_PAUSE.equals(act)) { MainActivity.sendMediaCommand("pause", 0); return START_STICKY; }
        if (ACTION_NEXT.equals(act)) { MainActivity.sendMediaCommand("next", 0); return START_STICKY; }
        if (ACTION_PREV.equals(act)) { MainActivity.sendMediaCommand("prev", 0); return START_STICKY; }
        if (ACTION_STOP.equals(act)) {
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE.equals(act)) {
            String t = intent.getStringExtra("title");
            String a = intent.getStringExtra("artist");
            String u = intent.getStringExtra("thumb");
            if (t != null && !t.isEmpty()) lastTitle = t;
            if (a != null && !a.isEmpty()) lastArtist = a;
            lastPlaying = intent.getBooleanExtra("playing", false);
            lastDurationMs = Math.max(0L, intent.getLongExtra("duration", 0L));
            lastPositionMs = Math.max(0L, intent.getLongExtra("position", 0L));

            if (u != null && !u.isEmpty() && !u.equals(lastThumbUrl)) {
                lastThumbUrl = u;
                final String fetchUrl = u;
                new Thread(() -> {
                    Bitmap bmp = downloadBitmap(fetchUrl);
                    if (bmp != null && fetchUrl.equals(lastThumbUrl)) {
                        cachedBitmap = bmp;
                        publishNotification();
                    }
                }).start();
            }
            publishNotification();
        }
        return START_STICKY;
    }

    private Bitmap downloadBitmap(String rawUrl) {
        try {
            String target = rawUrl.startsWith("/") ? ("http://127.0.0.1:8000" + rawUrl) : rawUrl;
            HttpURLConnection c = (HttpURLConnection) new URL(target).openConnection();
            c.setConnectTimeout(4000);
            c.setReadTimeout(4000);
            c.setInstanceFollowRedirects(true);
            try (InputStream is = c.getInputStream()) {
                return BitmapFactory.decodeStream(is);
            }
        } catch (Exception ignored) {
            return null;
        }
    }

    private PendingIntent actionPi(String action, int req) {
        Intent i = new Intent(this, MediaNotificationService.class);
        i.setAction(action);
        int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getService(this, req, i, fl);
    }

    private void publishNotification() {
        if (mediaSession == null) return;

        MediaMetadata.Builder mb = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, lastTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, lastArtist);
        if (lastDurationMs > 0) mb.putLong(MediaMetadata.METADATA_KEY_DURATION, lastDurationMs);
        if (cachedBitmap != null) mb.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cachedBitmap);
        mediaSession.setMetadata(mb.build());

        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO;
        PlaybackState ps = new PlaybackState.Builder()
                .setActions(actions)
                .setState(lastPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        lastPositionMs, lastPlaying ? 1.0f : 0.0f)
                .build();
        mediaSession.setPlaybackState(ps);

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent contentPi = PendingIntent.getActivity(this, 10, openIntent, piFlags);

        Notification.Builder nb = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        nb.setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(lastTitle)
                .setContentText(lastArtist)
                .setContentIntent(contentPi)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOngoing(lastPlaying)
                .setOnlyAlertOnce(true)
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, "Poprzedni", actionPi(ACTION_PREV, 1)).build())
                .addAction(new Notification.Action.Builder(
                        lastPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                        lastPlaying ? "Pauza" : "Odtwórz",
                        actionPi(lastPlaying ? ACTION_PAUSE : ACTION_PLAY, 2)).build())
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next, "Następny", actionPi(ACTION_NEXT, 3)).build())
                .setStyle(new Notification.MediaStyle()
                        .setMediaSession(mediaSession.getSessionToken())
                        .setShowActionsInCompactView(0, 1, 2));

        if (cachedBitmap != null) nb.setLargeIcon(cachedBitmap);
        Notification n = nb.build();

        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Exception e) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, n);
        }
    }

    @Override
    public void onDestroy() {
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
