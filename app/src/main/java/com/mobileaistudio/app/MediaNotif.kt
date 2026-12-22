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
            .setStyle(Notification.MediaStyle().setShowActionsInCompactView(0, 1, 2))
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
        active = false; playing = false; art = null; title = ""; artist = ""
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
