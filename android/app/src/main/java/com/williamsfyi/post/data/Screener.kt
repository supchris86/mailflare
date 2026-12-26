package com.williamsfyi.post.data

import android.app.Application
import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * The Screener (HEY, Sterna): mail from someone new waits in the Screener, without a notification, until you allow
 * them. Turning it on allows everyone who has already written; people you write to are allowed as you send.
 * "Screen out" blocks the sender (their mail goes to Spam).
 */
object Screener {
    private fun sp(c: Context) = c.getSharedPreferences("post_screener", Context.MODE_PRIVATE)
    private fun allowedKey(a: Long) = "allowed_$a"
    /** Bumped when anything changes, so screens refresh. */
    val changes = MutableStateFlow(0)

    fun enabled(c: Context, accountId: Long) = sp(c).getBoolean("on_$accountId", false)
    fun allowed(c: Context, accountId: Long): Set<String> = sp(c).getStringSet(allowedKey(accountId), emptySet()).orEmpty()

    fun isPending(c: Context, accountId: Long, address: String): Boolean {
        val a = address.lowercase().trim()
        if (!enabled(c, accountId) || a.isEmpty()) return false
        return a !in allowed(c, accountId) && !Quiet.isBlocked(c, accountId, a)
    }

    /** Turns it on, allowing everyone already in the mail on this phone. */
    fun enable(app: Application, accountId: Long, on: Boolean) {
        if (on) {
            val known = runCatching { Senders.all(app, accountId, 5000).map { it.email } }.getOrDefault(emptyList())
            val mine = runCatching {
                rs.ltt.android.database.LttrsDatabase.getInstance(app, accountId).identityDao().getIdentities(accountId).mapNotNull { it.email }
            }.getOrDefault(emptyList())
            allow(app, accountId, known + mine)
        }
        sp(app).edit().putBoolean("on_$accountId", on).apply()
        changes.value++
    }

    fun allow(c: Context, accountId: Long, addresses: Collection<String>) {
        if (addresses.isEmpty()) return
        val s = allowed(c, accountId) + addresses.map { it.lowercase().trim() }.filter { it.isNotEmpty() }
        sp(c).edit().putStringSet(allowedKey(accountId), s).apply()
        changes.value++
    }

    fun screenOut(app: Application, accountId: Long, address: String) {
        Quiet.setBlocked(app, accountId, address, true)
        val threads = runCatching { Senders.threads(app, accountId, address) }.getOrDefault(emptyList())
        if (threads.isNotEmpty()) Quiet.toSpam(app, accountId, threads)
        changes.value++
    }

    /** People waiting: senders in the mail on this phone who aren't allowed (blocking). */
    fun pending(app: Application, accountId: Long): List<Senders.Sender> {
        if (!enabled(app, accountId)) return emptyList()
        val ok = allowed(app, accountId)
        val blocked = Quiet.blocked(app, accountId)
        return Senders.all(app, accountId, 2000).filter { it.email !in ok && it.email !in blocked }.sortedByDescending { it.newest }
    }
}
