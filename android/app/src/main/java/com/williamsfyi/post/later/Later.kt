package com.williamsfyi.post.later

import android.app.Application
import android.content.Context
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import java.util.Calendar
import java.util.UUID
import java.util.concurrent.TimeUnit
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.android.ui.model.ComposeViewModel
import rs.ltt.android.worker.SubmitEmailWorker

/**
 * Sterna's "later" features, kept on the phone so they work with any JMAP server:
 *  - Snooze: the conversation is archived now and comes back to the Inbox (unread) at the time you pick.
 *  - Scheduled send: the message is saved as a draft now and sent at the time you pick (it stays in Drafts until
 *    then, and cancelling leaves it there).
 * Both are WorkManager jobs, so they survive Post closing and the phone restarting; they run when the phone is
 * online at or after their time.
 */
object Later {
    private const val PREFS = "post_later"
    private val gson = Gson()

    data class Snoozed(val id: String, val accountId: Long, val threadIds: List<String>, val until: Long, val subject: String)
    data class Scheduled(val id: String, val accountId: Long, val identityId: String, val saveWork: String, val emailId: String?, val sendAt: Long, val subject: String, val to: String)

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private inline fun <reified T> read(ctx: Context, key: String): MutableList<T> =
        runCatching { gson.fromJson<MutableList<T>>(prefs(ctx).getString(key, null), object : TypeToken<MutableList<T>>() {}.type) }.getOrNull() ?: mutableListOf()
    private fun <T> write(ctx: Context, key: String, list: List<T>) { prefs(ctx).edit().putString(key, gson.toJson(list)).apply() }

    private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    // ----- snooze -----

    fun snoozed(ctx: Context, accountId: Long): List<Snoozed> = read<Snoozed>(ctx, "snoozed").filter { it.accountId == accountId }.sortedBy { it.until }

    /** Returns the snooze's id (for Undo). */
    fun snooze(app: Application, accountId: Long, threadIds: List<String>, until: Long): String? {
        if (threadIds.isEmpty()) return null
        LttrsRepository(app, accountId).archive(threadIds)
        val id = UUID.randomUUID().toString()
        Thread {
            val subject = runCatching<String?> { rs.ltt.android.database.LttrsDatabase.getInstance(app, accountId).threadAndEmailDao().getThreadSubject(threadIds.first()) }.getOrNull().orEmpty()
            val label = (subject.ifBlank { "(no subject)" }) + if (threadIds.size > 1) " and ${threadIds.size - 1} more" else ""
            synchronized(this) { write(app, "snoozed", read<Snoozed>(app, "snoozed").apply { add(Snoozed(id, accountId, threadIds, until, label)) }) }
        }.start()
        val req = OneTimeWorkRequest.Builder(WakeWorker::class.java)
            .setInitialDelay((until - System.currentTimeMillis()).coerceAtLeast(0), TimeUnit.MILLISECONDS)
            .setInputData(Data.Builder().putString("id", id).build())
            .build()
        WorkManager.getInstance(app).enqueueUniqueWork("post-snooze-$id", ExistingWorkPolicy.REPLACE, req)
        return id
    }

    /** Back to the Inbox now (from the Snoozed list, or when its time comes). */
    fun unsnooze(app: Context, id: String) {
        val all = read<Snoozed>(app, "snoozed")
        val s = all.firstOrNull { it.id == id } ?: return
        write(app, "snoozed", all.filter { it.id != id })
        WorkManager.getInstance(app).cancelUniqueWork("post-snooze-$id")
        val repo = LttrsRepository(app.applicationContext as Application, s.accountId)
        repo.moveToInbox(s.threadIds)
        repo.markUnRead(s.threadIds)
    }

    class WakeWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
        override fun doWork(): Result {
            inputData.getString("id")?.let { unsnooze(applicationContext, it) }
            return Result.success()
        }
    }

    // ----- scheduled send -----

    fun scheduled(ctx: Context, accountId: Long): List<Scheduled> = read<Scheduled>(ctx, "scheduled").filter { it.accountId == accountId }.sortedBy { it.sendAt }

    /** Saves the draft and sends it at [sendAt]. False when there's nothing to send (no sender or empty draft). */
    fun scheduleSend(ctx: Context, vm: ComposeViewModel, sendAt: Long, subject: String, to: String): Boolean {
        val identity = vm.currentIdentity() ?: return false
        val save = vm.saveDraft() ?: return false
        val id = UUID.randomUUID().toString()
        synchronized(this) {
            write(ctx, "scheduled", read<Scheduled>(ctx, "scheduled").apply {
                add(Scheduled(id, identity.accountId, identity.getId(), save.toString(), null, sendAt, subject.ifBlank { "(no subject)" }, to))
            })
        }
        val req = OneTimeWorkRequest.Builder(SendWorker::class.java)
            .setInitialDelay((sendAt - System.currentTimeMillis()).coerceAtLeast(0), TimeUnit.MILLISECONDS)
            .setInputData(Data.Builder().putString("id", id).build())
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("post-send-$id", ExistingWorkPolicy.REPLACE, req)
        // Note the draft's id as soon as it's saved (WorkManager forgets finished work after a while).
        Thread {
            val info = runCatching { WorkManager.getInstance(ctx).getWorkInfoById(save).get(60, TimeUnit.SECONDS) }.getOrNull()
            var emailId = info?.outputData?.getString("emailId")
            var tries = 0
            while (emailId == null && tries++ < 30) {
                Thread.sleep(2000)
                emailId = runCatching { WorkManager.getInstance(ctx).getWorkInfoById(save).get()?.outputData?.getString("emailId") }.getOrNull()
            }
            if (emailId != null) synchronized(this) {
                write(ctx, "scheduled", read<Scheduled>(ctx, "scheduled").map { if (it.id == id) it.copy(emailId = emailId) else it })
            }
        }.start()
        return true
    }

    /** Stops a scheduled send; the message stays in Drafts. */
    fun cancelSend(ctx: Context, id: String) {
        write(ctx, "scheduled", read<Scheduled>(ctx, "scheduled").filter { it.id != id })
        WorkManager.getInstance(ctx).cancelUniqueWork("post-send-$id")
    }

    class SendWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
        override fun doWork(): Result {
            val id = inputData.getString("id") ?: return Result.success()
            val s = read<Scheduled>(applicationContext, "scheduled").firstOrNull { it.id == id } ?: return Result.success()
            val emailId = s.emailId ?: runCatching {
                WorkManager.getInstance(applicationContext).getWorkInfoById(UUID.fromString(s.saveWork)).get()?.outputData?.getString("emailId")
            }.getOrNull()
            if (emailId == null) return if (runAttemptCount < 5) Result.retry() else Result.failure()
            val submit = OneTimeWorkRequest.Builder(SubmitEmailWorker::class.java)
                .setConstraints(online)
                .setInputData(SubmitEmailWorker.data(s.accountId, s.identityId, emailId))
                .build()
            WorkManager.getInstance(applicationContext).enqueue(submit)
            synchronized(Later) { write(applicationContext, "scheduled", read<Scheduled>(applicationContext, "scheduled").filter { it.id != id }) }
            return Result.success()
        }
    }

    // ----- picking a time -----

    data class Choice(val label: String, val detail: String, val at: Long)

    /** Later today (6 PM, or in 3 hours after 3 PM), tomorrow 8 AM, this weekend (Saturday 8 AM), next week (Monday 8 AM). */
    fun choices(now: Calendar = Calendar.getInstance()): List<Choice> {
        val fmt = java.text.SimpleDateFormat("EEE h:mm a", java.util.Locale.getDefault())
        fun at(days: Int, hour: Int) = (now.clone() as Calendar).apply { add(Calendar.DAY_OF_YEAR, days); set(Calendar.HOUR_OF_DAY, hour); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }
        val out = mutableListOf<Choice>()
        val today = if (now.get(Calendar.HOUR_OF_DAY) < 15) at(0, 18) else (now.clone() as Calendar).apply { add(Calendar.HOUR_OF_DAY, 3); set(Calendar.MINUTE, 0) }
        if (today.get(Calendar.DAY_OF_YEAR) == now.get(Calendar.DAY_OF_YEAR)) out += Choice("Later today", fmt.format(today.time), today.timeInMillis)
        val tomorrow = at(1, 8); out += Choice("Tomorrow", fmt.format(tomorrow.time), tomorrow.timeInMillis)
        val dow = now.get(Calendar.DAY_OF_WEEK)
        if (dow != Calendar.SATURDAY && dow != Calendar.SUNDAY) {
            val sat = at((Calendar.SATURDAY - dow + 7) % 7, 8); out += Choice("This weekend", fmt.format(sat.time), sat.timeInMillis)
        }
        val mon = at(((Calendar.MONDAY - dow + 7) % 7).let { if (it == 0) 7 else it }, 8); out += Choice("Next week", fmt.format(mon.time), mon.timeInMillis)
        return out
    }
}
