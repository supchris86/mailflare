package com.williamsfyi.post.later

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Follow-up reminders (Sterna, Gmail's nudges): "remind me if no reply in N days" when sending. At that time Post asks
 * the server whether any recipient has written back on that subject since; if not, a notification, and the reminder
 * waits under Follow-ups until it's dismissed. Kept on the phone, so they work with any server.
 */
object FollowUps {
    private const val PREFS = "post_followups"
    private const val CHANNEL = "followups"
    private val gson = Gson()

    data class FollowUp(
        val id: String, val accountId: Long, val subject: String, val to: List<String>,
        val sentAt: Long, val dueAt: Long, val due: Boolean = false,
    )

    private val _all = MutableStateFlow<List<FollowUp>>(emptyList())
    private var loaded = false

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun load(c: Context): List<FollowUp> {
        if (!loaded) {
            _all.value = runCatching { gson.fromJson<List<FollowUp>>(prefs(c).getString("list", null), object : TypeToken<List<FollowUp>>() {}.type) }.getOrNull().orEmpty()
            loaded = true
        }
        return _all.value
    }
    private fun save(c: Context, list: List<FollowUp>) {
        prefs(c).edit().putString("list", gson.toJson(list)).apply()
        _all.value = list
    }

    fun flow(c: Context): StateFlow<List<FollowUp>> { load(c); return _all }

    /** After sending: check back in [days] days. */
    fun schedule(c: Context, accountId: Long, subject: String, to: List<String>, days: Int) {
        if (to.isEmpty() || days <= 0) return
        val now = System.currentTimeMillis()
        val f = FollowUp(UUID.randomUUID().toString(), accountId, subject, to.map { it.lowercase() }, now, now + days * 86_400_000L)
        synchronized(this) { save(c, load(c) + f) }
        val req = OneTimeWorkRequest.Builder(CheckWorker::class.java)
            .setInitialDelay(f.dueAt - now, TimeUnit.MILLISECONDS)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setInputData(Data.Builder().putString("id", f.id).build())
            .build()
        WorkManager.getInstance(c).enqueueUniqueWork("post-followup-${f.id}", ExistingWorkPolicy.REPLACE, req)
    }

    fun dismiss(c: Context, id: String) {
        WorkManager.getInstance(c).cancelUniqueWork("post-followup-$id")
        synchronized(this) { save(c, load(c).filter { it.id != id }) }
    }

    /** "Re: Fwd: Hello" → "hello", for matching replies. */
    fun baseSubject(s: String): String = s.replace(Regex("""^\s*((re|fwd?|aw|sv|antw)\s*(\[\d+])?\s*:\s*)+""", RegexOption.IGNORE_CASE), "").trim()

    class CheckWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
        override suspend fun doWork(): Result {
            val id = inputData.getString("id") ?: return Result.success()
            val app = applicationContext as Application
            val f = load(app).firstOrNull { it.id == id } ?: return Result.success()
            val replied = runCatching {
                com.williamsfyi.post.data.JmapExtras(app, f.accountId).hasReplyFrom(f.to, baseSubject(f.subject), java.time.Instant.ofEpochMilli(f.sentAt))
            }.getOrElse { return if (runAttemptCount < 5) Result.retry() else Result.success() }
            if (replied) {
                dismiss(app, id)
            } else {
                synchronized(FollowUps) { save(app, load(app).map { if (it.id == id) it.copy(due = true) else it }) }
                notify(app, f)
            }
            return Result.success()
        }
    }

    private fun notify(c: Context, f: FollowUp) {
        val nm = c.getSystemService(NotificationManager::class.java) ?: return
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Follow-up reminders", NotificationManager.IMPORTANCE_DEFAULT))
        }
        val open = c.packageManager.getLaunchIntentForPackage(c.packageName)?.putExtra("post.followups", true)?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pi = open?.let { PendingIntent.getActivity(c, f.id.hashCode(), it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
        val who = f.to.firstOrNull().orEmpty() + if (f.to.size > 1) " and ${f.to.size - 1} more" else ""
        val n = NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(rs.ltt.android.R.drawable.ic_mf_logo)
            .setContentTitle("No reply yet from $who")
            .setContentText(f.subject.ifBlank { "(no subject)" })
            .setAutoCancel(true)
            .apply { if (pi != null) setContentIntent(pi) }
            .build()
        runCatching { nm.notify(f.id.hashCode(), n) }
    }
}
