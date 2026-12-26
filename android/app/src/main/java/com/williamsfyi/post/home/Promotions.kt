package com.williamsfyi.post.home

import android.content.Context
import com.williamsfyi.post.data.await
import com.williamsfyi.post.signin.MailflareSso
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import rs.ltt.android.database.LttrsDatabase

/**
 * Moving mail between Focused and Other, like Post for Windows and the web app: Mailflare's Promotions decides,
 * and this tells it otherwise (/api/messages/{id}/category, with Post's Sign in with Mailflare session).
 * "Always" remembers the choice for the sender, and their other recent mail follows.
 */
object Promotions {
    class NoSession : Exception("Moving between Focused and Other needs Sign in with Mailflare (Settings → Accounts).")

    private val http = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()
    private val JSON = "application/json".toMediaType()

    /** Moves the conversations' mail to Other ([toOther]) or Focused. Returns how many messages changed. */
    suspend fun move(context: Context, accountId: Long, threadIds: List<String>, toOther: Boolean, alwaysForSender: Boolean = false): Int = withContext(Dispatchers.IO) {
        val (origin, session) = MailflareSso.session(context) ?: throw NoSession()
        val ids = LttrsDatabase.getInstance(context, accountId).threadAndEmailDao().getEmailIds(threadIds).await()
        var changed = 0
        // With "Always", one message is enough: Mailflare moves the sender's other recent mail itself.
        for (id in if (alwaysForSender) ids.take(1) else ids) {
            val body = JSONObject().put("category", if (toOther) "promotions" else "inbox").apply { if (alwaysForSender) put("applyToSender", true) }
            val req = Request.Builder().url(origin.resolve("/api/messages/" + android.net.Uri.encode(id) + "/category")!!)
                .header("Authorization", "Bearer $session").patch(body.toString().toRequestBody(JSON)).build()
            http.newCall(req).execute().use { r ->
                if (r.code == 401) { MailflareSso.dropSession(context); throw NoSession() }
                // Sent mail (in a conversation) can't be moved: skipped.
                if (r.isSuccessful) changed += runCatching { JSONObject(r.body?.string().orEmpty()).optInt("changed", 1) }.getOrDefault(1)
            }
        }
        // Mailflare changed the $promotion tags: sync so the tabs show it.
        runCatching { com.williamsfyi.post.push.InstantMailService.refresh(context, accountId) }
        changed
    }
}
