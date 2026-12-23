package com.mobileaistudio.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.os.Build
import android.os.IBinder

/** What the media notification shows: the browser's playing video or song, with previous / play-pause / next. */
object MediaNotif {
    const val CH = "browser_media"
    const val ID = 7711
    const val ACT = "com.mobileaistudio.app.MEDIA"
    var title = ""
    var artist = ""
    var art: Bitmap? = null
    var playing = false
    var active = false
    var dur = 0L      // milliseconds, 0 when unknown (live)
    var pos = 0L
    var rate = 1f
    var onCmd: ((Int, Long) -> Unit)? = null
    private var session: android.media.session.MediaSession? = null

    /** The system media session: this is what makes the phone draw its proper music card (cover, seek bar, lock screen, top island). */
    private fun sess(c: Context): android.media.session.MediaSession {
        session?.let { return it }
        val s = android.media.session.MediaSession(c.applicationContext, "MobileAIStudio")
        s.setCallback(object : android.media.session.MediaSession.Callback() {
            override fun onPlay() { onCmd?.invoke(4, 0) }
            override fun onPause() { onCmd?.invoke(5, 0) }
            override fun onSkipToNext() { onCmd?.invoke(3, 0) }
            override fun onSkipToPrevious() { onCmd?.invoke(1, 0) }
            override fun onSeekTo(p: Long) { onCmd?.invoke(6, p) }
        })
        s.isActive = true
        session = s
        return s
    }
    private fun sync(c: Context): android.media.session.MediaSession {
        val s = sess(c)
        val md = android.media.MediaMetadata.Builder().putString(android.media.MediaMetadata.METADATA_KEY_TITLE, if (title.isBlank()) "Browser" else title)
            .putString(android.media.MediaMetadata.METADATA_KEY_ARTIST, artist)
            .putLong(android.media.MediaMetadata.METADATA_KEY_DURATION, if (dur > 0) dur else -1L)
        art?.let { md.putBitmap(android.media.MediaMetadata.METADATA_KEY_ALBUM_ART, it); md.putBitmap(android.media.MediaMetadata.METADATA_KEY_ART, it) }
        s.setMetadata(md.build())
        val acts = android.media.session.PlaybackState.ACTION_PLAY or android.media.session.PlaybackState.ACTION_PAUSE or android.media.session.PlaybackState.ACTION_PLAY_PAUSE or
            android.media.session.PlaybackState.ACTION_SKIP_TO_NEXT or android.media.session.PlaybackState.ACTION_SKIP_TO_PREVIOUS or android.media.session.PlaybackState.ACTION_SEEK_TO
        s.setPlaybackState(android.media.session.PlaybackState.Builder().setActions(acts)
            .setState(if (playing) android.media.session.PlaybackState.STATE_PLAYING else android.media.session.PlaybackState.STATE_PAUSED, if (dur > 0) pos else android.media.session.PlaybackState.PLAYBACK_POSITION_UNKNOWN, if (playing) rate else 0f).build())
        return s
    }

    private fun act(c: Context, code: Int, icon: Int, label: String): Notification.Action {
        val pi = PendingIntent.getBroadcast(c, 100 + code, Intent(ACT).setPackage(c.packageName).putExtra("c", code), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(c, icon), label, pi).build()
    }

    fun build(c: Context): Notification {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null)
            nm.createNotificationChannel(NotificationChannel(CH, "Browser media", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(c, 7, Intent(c, BrowserActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(c, CH) else Notification.Builder(c)
        b.setSmallIcon(if (playing) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause)
            .setContentTitle(if (title.isBlank()) "Browser" else title)
            .setContentText(artist)
            .setContentIntent(open).setOngoing(playing).setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(act(c, 1, android.R.drawable.ic_media_previous, "Previous"))
            .addAction(if (playing) act(c, 2, android.R.drawable.ic_media_pause, "Pause") else act(c, 2, android.R.drawable.ic_media_play, "Play"))
            .addAction(act(c, 3, android.R.drawable.ic_media_next, "Next"))
            .setStyle(Notification.MediaStyle().setMediaSession(sync(c).sessionToken).setShowActionsInCompactView(0, 1, 2))
        art?.let { b.setLargeIcon(it) }
        return b.build()
    }

    fun post(c: Context) {
        if (!active) return
        try { (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(ID, build(c)) } catch (_: Throwable) {}
    }

    fun start(c: Context) {
        active = true
        try { if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(Intent(c, MediaNotifService::class.java)) else c.startService(Intent(c, MediaNotifService::class.java)) } catch (_: Throwable) { post(c) }
    }

    fun stop(c: Context) {
        active = false; playing = false; art = null; title = ""; artist = ""; dur = 0; pos = 0
        try { session?.release() } catch (_: Throwable) {}; session = null
        try { c.stopService(Intent(c, MediaNotifService::class.java)) } catch (_: Throwable) {}
        try { (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(ID) } catch (_: Throwable) {}
    }
}

/** Keeps the browser alive while music plays in the background, and owns the media notification. */
class MediaNotifService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            val n = MediaNotif.build(this)
            if (Build.VERSION.SDK_INT >= 29) startForeground(MediaNotif.ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK) else startForeground(MediaNotif.ID, n)
        } catch (e: Throwable) { stopSelf() }
        return START_NOT_STICKY
    }
}
