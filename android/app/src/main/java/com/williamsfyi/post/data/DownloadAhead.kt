package com.williamsfyi.post.data

import android.app.Application
import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.database.LttrsDatabase
import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.mua.util.StandardQueries

/**
 * Sterna's "Download messages in advance": on Wi-Fi (and not on low battery), the newest inbox mail's full text is
 * fetched and kept on the phone, so it opens instantly and reads offline. Ltt.rs already keeps the plain text; this
 * adds the HTML that Post shows.
 */
object DownloadAhead {
    private const val WORK = "post-download-ahead"
    private const val NEWEST = 40

    fun schedule(context: Context, on: Boolean) {
        val wm = WorkManager.getInstance(context)
        if (!on) { wm.cancelUniqueWork(WORK); return }
        val req = PeriodicWorkRequestBuilder<Worker>(2, TimeUnit.HOURS)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).setRequiresBatteryNotLow(true).build())
            .build()
        wm.enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.UPDATE, req)
    }

    class Worker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
        override suspend fun doWork(): Result {
            val app = applicationContext as Application
            if (!AppPrefs.get(app).current().downloadAhead) return Result.success()
            val accounts = runCatching { AppDatabase.getInstance(app).accountDao().getAccounts().await() }.getOrNull().orEmpty()
            for (a in accounts) {
                val db = LttrsDatabase.getInstance(app, a.id)
                val inbox = db.mailboxDao().getMailboxOverviewItem(Role.INBOX) ?: continue
                val items = db.queryDao().getThreadOverviewItemsNow(StandardQueries.mailbox(inbox).asHash(), NEWEST)
                val extras = JmapExtras(app, a.id)
                for (id in items.flatMap { t -> t.emails.orEmpty().map { it.id } }) {
                    if (isStopped) return Result.success()
                    if (extras.hasHtml(id)) continue
                    runCatching { extras.htmlBody(id) }
                }
            }
            return Result.success()
        }
    }
}
