package com.williamsfyi.post.thread

import android.content.Context
import android.content.Intent
import android.net.Uri
import com.williamsfyi.post.data.JmapExtras
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/** What happened when unsubscribing. */
enum class UnsubscribeResult { DONE, OPENED_PAGE, FAILED }

object Unsubscriber {
    private val http by lazy { OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).followRedirects(true).build() }

    /** One-click POST when the sender supports it, else an email to the list's address, else their web page. */
    suspend fun run(context: Context, extras: JmapExtras, u: JmapExtras.Unsubscribe): UnsubscribeResult {
        u.oneClick?.let { url ->
            val ok = withContext(Dispatchers.IO) {
                runCatching {
                    val req = Request.Builder().url(url).header("User-Agent", "Post/1 (Android)")
                        .post("List-Unsubscribe=One-Click".toRequestBody("application/x-www-form-urlencoded".toMediaType())).build()
                    http.newCall(req).execute().use { it.code in 200..399 }
                }.getOrDefault(false)
            }
            if (ok) return UnsubscribeResult.DONE
        }
        u.mailto?.let { m ->
            val sent = runCatching {
                val uri = Uri.parse(m)
                val to = m.removePrefix("mailto:").removePrefix("MAILTO:").substringBefore('?')
                val q = m.substringAfter('?', "")
                fun param(k: String) = q.split('&').firstOrNull { it.substringBefore('=').equals(k, true) }?.substringAfter('=', "")?.let(Uri::decode)
                val me = extras.identities().firstOrNull() ?: error("no identity")
                extras.sendPlain(Uri.decode(to), param("subject")?.ifBlank { null } ?: "unsubscribe", param("body") ?: "unsubscribe", me)
                uri
            }.isSuccess
            if (sent) return UnsubscribeResult.DONE
        }
        u.link?.let { l ->
            val opened = runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(l)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
            if (opened) return UnsubscribeResult.OPENED_PAGE
        }
        return UnsubscribeResult.FAILED
    }
}
