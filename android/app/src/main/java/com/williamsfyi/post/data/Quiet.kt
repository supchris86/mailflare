package com.williamsfyi.post.data

import android.app.Application
import android.content.Context
import rs.ltt.android.database.LttrsDatabase
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.android.repository.MailboxRepository
import rs.ltt.jmap.common.entity.Role

/**
 * Muted conversations (new replies skip the inbox and don't notify, like Gmail's Mute) and blocked
 * senders (their mail goes to Spam), per account, kept on the phone. Applied each time new mail arrives.
 */
object Quiet {
    private fun sp(c: Context) = c.getSharedPreferences("post_quiet", Context.MODE_PRIVATE)
    private fun mutedKey(a: Long) = "muted_$a"
    private fun blockedKey(a: Long) = "blocked_$a"

    fun muted(c: Context, accountId: Long): Set<String> = sp(c).getStringSet(mutedKey(accountId), emptySet()).orEmpty()
    fun isMuted(c: Context, accountId: Long, threadId: String) = threadId in muted(c, accountId)
    fun setMuted(c: Context, accountId: Long, threadId: String, on: Boolean) {
        val s = muted(c, accountId).toMutableSet().apply { if (on) add(threadId) else remove(threadId) }
        sp(c).edit().putStringSet(mutedKey(accountId), s).apply()
    }

    fun blocked(c: Context, accountId: Long): Set<String> = sp(c).getStringSet(blockedKey(accountId), emptySet()).orEmpty()
    fun isBlocked(c: Context, accountId: Long, address: String) = address.lowercase() in blocked(c, accountId)
    fun setBlocked(c: Context, accountId: Long, address: String, on: Boolean) {
        val s = blocked(c, accountId).toMutableSet().apply { if (on) add(address.lowercase()) else remove(address.lowercase()) }
        sp(c).edit().putStringSet(blockedKey(accountId), s).apply()
    }

    /** Moves conversations to Spam, out of every other mailbox but Sent and Drafts. */
    fun toSpam(app: Application, accountId: Long, threadIds: Collection<String>) {
        if (threadIds.isEmpty()) return
        val db = LttrsDatabase.getInstance(app, accountId)
        val all = db.mailboxDao().mailboxesNow
        val junk = all.firstOrNull { it.role == Role.JUNK } ?: return
        val others = all.filter { it.role != Role.JUNK && it.role != Role.SENT && it.role != Role.DRAFTS }
        MailboxRepository(app, accountId).modifyLabels(threadIds, listOf(junk), others)
    }

    /**
     * Called with the emails that just arrived in the inbox: archives muted conversations, sends blocked senders to
     * Spam, and returns the ones still worth a notification.
     */
    @JvmStatic
    fun filterArrivals(context: Context, accountId: Long, emailIds: List<String>): List<String> {
        if (emailIds.isEmpty()) return emailIds
        val muted = muted(context, accountId)
        val blocked = blocked(context, accountId)
        val screening = Screener.enabled(context, accountId)
        if (muted.isEmpty() && blocked.isEmpty() && !screening) return emailIds
        val app = context.applicationContext as Application
        val heads = runCatching {
            kotlinx.coroutines.runBlocking { kotlinx.coroutines.withTimeout(15_000) { JmapExtras(app, accountId).heads(emailIds) } }
        }.getOrNull() ?: return emailIds
        val toArchive = heads.filter { it.threadId in muted }.map { it.threadId }.toSet()
        val toSpam = heads.filter { h -> h.from?.lowercase()?.let { it in blocked } == true }.map { it.threadId }.toSet()
        if (toSpam.isNotEmpty()) toSpam(app, accountId, toSpam)
        (toArchive - toSpam).takeIf { it.isNotEmpty() }?.let { LttrsRepository(app, accountId).archive(it) }
        // The Screener: a new sender's mail waits, unannounced, until they're allowed.
        val screened = if (screening) heads.filter { h -> h.from?.let { Screener.isPending(context, accountId, it) } == true }.map { it.id }.toSet() else emptySet()
        val quiet = heads.filter { it.threadId in toArchive || it.threadId in toSpam }.map { it.id }.toSet() + screened
        return emailIds.filter { it !in quiet }
    }
}
