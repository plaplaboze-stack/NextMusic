package com.pulsemusic.host;

import android.app.*;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.*;
import android.media.audiofx.AudioEffect;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;

public class MediaKeepAliveService extends Service {
    public static final String ACTION_UPDATE = "com.pulsemusic.host.UPDATE";
    public static final String ACTION_CMD = "com.pulsemusic.host.CMD";
    private static final String CH_ID = "pulsemusic_media_ch";
    private MediaSession mediaSession; private AudioManager audioManager; private AudioTrack silentAnchor;
    private int audioSessionId = 0; private boolean sessionOpened = false;
    private String curTitle = "NextMusic", curArtist = "Gotowy"; private boolean curPlaying = false;

    @Override
    public void onCreate() {
        super.onCreate();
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
            @Override public void onPlay() { MainActivity.dispatchJs("togglePlay"); }
            @Override public void onPause() { MainActivity.dispatchJs("togglePlay"); }
            @Override public void onSkipToNext() { MainActivity.dispatchJs("nextTrack"); }
            @Override public void onSkipToPrevious() { MainActivity.dispatchJs("prevTrack"); }
        });
        mediaSession.setActive(true);
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.createNotificationChannel(new NotificationChannel(CH_ID, "NextMusic Odtwarzanie", NotificationManager.IMPORTANCE_LOW));
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK); else startForeground(1, n);
    }

    private void setViperSessionOpen(boolean open) {
        if (audioSessionId == 0 || open == sessionOpened) return; sessionOpened = open;
        Intent i = new Intent(open ? AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION : AudioEffect.ACTION_CLOSE_AUDIO_EFFECT_CONTROL_SESSION);
        i.putExtra(AudioEffect.EXTRA_AUDIO_SESSION, audioSessionId).putExtra(AudioEffect.EXTRA_PACKAGE_NAME, getPackageName()).putExtra(AudioEffect.EXTRA_CONTENT_TYPE, AudioEffect.CONTENT_TYPE_MUSIC);
        sendBroadcast(i);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            if (ACTION_CMD.equals(intent.getAction())) { String cmd = intent.getStringExtra("cmd"); if (cmd != null) MainActivity.dispatchJs(cmd); }
            else if (ACTION_UPDATE.equals(intent.getAction())) {
                curTitle = intent.getStringExtra("title"); curArtist = intent.getStringExtra("artist"); curPlaying = intent.getBooleanExtra("playing", false);
                if (curTitle == null) curTitle = "NextMusic"; if (curArtist == null) curArtist = "";
                setViperSessionOpen(curPlaying);
                if (silentAnchor != null) try { if (curPlaying && silentAnchor.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) silentAnchor.play(); else if (!curPlaying && silentAnchor.getPlayState() == AudioTrack.PLAYSTATE_PLAYING) silentAnchor.pause(); } catch (Throwable ignored) {}
                mediaSession.setMetadata(new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, curTitle).putString(MediaMetadata.METADATA_KEY_ARTIST, curArtist).build());
                mediaSession.setPlaybackState(new PlaybackState.Builder().setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS).setState(curPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1.0f).build());
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE); if (nm != null) nm.notify(1, buildNotification());
            }
        }
        return START_STICKY;
    }

    private PendingIntent cmdIntent(String cmd, int code) {
        return PendingIntent.getService(this, code, new Intent(this, MediaKeepAliveService.class).setAction(ACTION_CMD).putExtra("cmd", cmd), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification buildNotification() {
        PendingIntent piOpen = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CH_ID).setContentTitle(curTitle).setContentText(curArtist).setSmallIcon(android.R.drawable.stat_sys_headset).setContentIntent(piOpen).setOngoing(curPlaying)
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, "Prev", cmdIntent("prevTrack", 1)).build())
                .addAction(new Notification.Action.Builder(curPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play, curPlaying ? "Pause" : "Play", cmdIntent("togglePlay", 2)).build())
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next, "Next", cmdIntent("nextTrack", 3)).build())
                .setStyle(new Notification.MediaStyle().setMediaSession(mediaSession.getSessionToken()).setShowActionsInCompactView(0, 1, 2)).build();
    }

    @Override public void onDestroy() { setViperSessionOpen(false); if (silentAnchor != null) try { silentAnchor.release(); } catch (Throwable ignored) {} if (mediaSession != null) try { mediaSession.release(); } catch (Throwable ignored) {} super.onDestroy(); }
    @Override public IBinder onBind(Intent intent) { return null; }
}
