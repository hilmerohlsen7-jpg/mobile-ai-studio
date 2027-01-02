package com.mobileaistudio.app

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/** Looks for a newer build on the GitHub Releases page and installs it. */
object Updater {
    private const val API = "https://api.github.com/repos/hilmerohlsen7-jpg/mobile-ai-studio/releases/tags/latest"

    fun localCode(ctx: Context): Long = try {
        @Suppress("DEPRECATION") ctx.packageManager.getPackageInfo(ctx.packageName, 0).longVersionCode
    } catch (e: Throwable) { 0L }

    /** {ok, available, local, remote, size, url, error} */
    fun check(ctx: Context): JSONObject {
        val out = JSONObject().put("ok", false)
        try {
            val c = URL(API).openConnection() as HttpURLConnection
            c.connectTimeout = 8000; c.readTimeout = 8000
            c.setRequestProperty("Accept", "application/vnd.github+json")
            val body = c.inputStream.bufferedReader().use { it.readText() }
            val j = JSONObject(body)
            val remote = Regex("versioncode=(\\d+)").find(j.optString("body"))?.groupValues?.get(1)?.toLongOrNull() ?: 0L
            val assets = j.optJSONArray("assets")
            var url = ""; var size = 0L
            if (assets != null) for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                if (a.optString("name") == "MobileAIStudio.apk") { url = a.optString("browser_download_url"); size = a.optLong("size") }
            }
            val local = localCode(ctx)
            out.put("ok", true).put("local", local).put("remote", remote).put("url", url).put("size", size)
                .put("available", remote > local && url.isNotEmpty())
        } catch (e: Throwable) { out.put("error", e.message ?: "no connection") }
        return out
    }

    fun download(ctx: Context, url: String, total: Long, progress: (Int) -> Unit): File? = try {
        val f = File(ctx.cacheDir, "update.apk")
        var c = URL(url).openConnection() as HttpURLConnection
        c.instanceFollowRedirects = true; c.connectTimeout = 15000; c.readTimeout = 30000
        val len = if (c.contentLengthLong > 0) c.contentLengthLong else total
        c.inputStream.use { ins -> f.outputStream().use { o ->
            val buf = ByteArray(64 * 1024); var n: Int; var done = 0L; var last = -1
            while (ins.read(buf).also { n = it } > 0) { o.write(buf, 0, n); done += n; if (len > 0) { val p = (done * 100 / len).toInt(); if (p != last) { last = p; progress(p) } } }
        } }
        f
    } catch (e: Throwable) { null }

    fun install(ctx: Context, apk: File) {
        val pi = ctx.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        val id = pi.createSession(params)
        pi.openSession(id).use { s ->
            apk.inputStream().use { i -> s.openWrite("app", 0, apk.length()).use { o -> i.copyTo(o); s.fsync(o) } }
            val intent = Intent(ctx, UpdateReceiver::class.java).setPackage(ctx.packageName)
            val pend = PendingIntent.getBroadcast(ctx, id, intent, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            s.commit(pend.intentSender)
        }
    }
}

/** Gets the answer from the installer and shows Android's "Update this app?" screen. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, i: Intent) {
        val st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, -1)
        if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            @Suppress("DEPRECATION") val confirm = i.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
            confirm?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try { ctx.startActivity(confirm) } catch (_: Throwable) {}
        }
    }
}
