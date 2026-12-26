package com.williamsfyi.post.data

import android.app.Application
import androidx.sqlite.db.SimpleSQLiteQuery
import rs.ltt.android.database.LttrsDatabase

/** Who your mail comes from, from the mail on this phone: for the Screener and Clean up. */
object Senders {
    data class Sender(val email: String, val name: String?, val threads: Int, val messages: Int, val newest: Long, val subject: String?)

    private fun db(app: Application, accountId: Long) = LttrsDatabase.getInstance(app, accountId).openHelper.readableDatabase

    /** Everyone who has written, the busiest first (blocking: call off the main thread). */
    fun all(app: Application, accountId: Long, limit: Int = 400): List<Sender> {
        val q = SimpleSQLiteQuery(
            """SELECT lower(a.email) AS addr, MAX(a.name), COUNT(DISTINCT e.threadId), COUNT(*), MAX(e.receivedAt),
                      (SELECT e2.subject FROM email e2 JOIN email_email_address a2 ON a2.emailId = e2.id
                        WHERE a2.type = 'FROM' AND lower(a2.email) = lower(a.email) ORDER BY e2.receivedAt DESC LIMIT 1)
               FROM email_email_address a JOIN email e ON e.id = a.emailId
               WHERE a.type = 'FROM' AND a.email IS NOT NULL AND a.email != ''
               GROUP BY addr ORDER BY COUNT(*) DESC LIMIT $limit""",
        )
        return db(app, accountId).query(q).use { c ->
            buildList {
                while (c.moveToNext()) add(Sender(c.getString(0), c.getString(1)?.ifBlank { null }, c.getInt(2), c.getInt(3), c.getLong(4), c.getString(5)))
            }
        }
    }

    /** The conversations a sender wrote in. */
    fun threads(app: Application, accountId: Long, email: String): List<String> =
        db(app, accountId).query(
            SimpleSQLiteQuery(
                "SELECT DISTINCT e.threadId FROM email e JOIN email_email_address a ON a.emailId = e.id WHERE a.type = 'FROM' AND lower(a.email) = ?",
                arrayOf(email.lowercase()),
            ),
        ).use { c -> buildList { while (c.moveToNext()) c.getString(0)?.let(::add) } }

    /** A sender's newest messages, newest first. */
    fun newestEmails(app: Application, accountId: Long, email: String, n: Int = 3): List<String> =
        db(app, accountId).query(
            SimpleSQLiteQuery(
                "SELECT e.id FROM email e JOIN email_email_address a ON a.emailId = e.id WHERE a.type = 'FROM' AND lower(a.email) = ? ORDER BY e.receivedAt DESC LIMIT $n",
                arrayOf(email.lowercase()),
            ),
        ).use { c -> buildList { while (c.moveToNext()) c.getString(0)?.let(::add) } }

    /** Bulk mail: a company sender with several messages, or an address that looks automated. */
    private val BULK = Regex("""(no-?reply|newsletter|news@|marketing|mailer|updates?@|info@|offers?@|deals?@|promo|hello@|team@|digest)""", RegexOption.IGNORE_CASE)
    fun looksLikeSubscription(s: Sender) = BULK.containsMatchIn(s.email) || (com.williamsfyi.post.ui.SenderLogo.domain(s.email) != null && s.messages >= 3)
}
