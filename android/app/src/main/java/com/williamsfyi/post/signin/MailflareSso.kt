package com.williamsfyi.post.signin

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Base64
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit

/**
 * "Sign in with Mailflare": Mailflare's approval page in the browser (one Continue when already signed in to the
 * Post web app there), PKCE, and back to `com.post.email:/sso`. The answer is a JMAP device key for mail and a
 * session of Post's own, kept here so Post Calendar, Post Contacts and Post Drive can sign in through Post
 * ([SsoProvider]) without the browser. Needs the Mailflare server patch in vps/patches/sso.
 */
object MailflareSso {
    const val CLIENT_ID = "post-android"
    const val REDIRECT = "com.post.email:/sso"
    private const val PREFS = "post_sso"

    /** Return links from the browser, handed over by MainActivity to whoever is signing in. */
    val incoming = MutableStateFlow<Uri?>(null)

    private val http = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()
    private val JSON = "application/json".toMediaType()

    private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    private fun random(n: Int) = b64(ByteArray(n).also { SecureRandom().nextBytes(it) })
    fun challengeOf(verifier: String) = b64(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun deviceName(): String = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL} (Post)".take(100)

    /** Opens the approval page. The verifier waits in preferences in case Android stops Post meanwhile. */
    fun begin(ctx: Context, origin: HttpUrl) {
        val verifier = random(48)
        val state = random(16)
        prefs(ctx).edit().putString("verifier", verifier).putString("state", state).putString("origin", origin.toString()).apply()
        val url = origin.newBuilder().encodedPath("/api/auth/sso/approve")
            .addQueryParameter("client_id", CLIENT_ID)
            .addQueryParameter("redirect_uri", REDIRECT)
            .addQueryParameter("state", state)
            .addQueryParameter("code_challenge", challengeOf(verifier))
            .addQueryParameter("code_challenge_method", "S256")
            .addQueryParameter("device_name", deviceName())
            .build()
        ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url.toString())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** Finishes a return link from the browser. */
    suspend fun finish(ctx: Context, uri: Uri): MailflareAuth.Result {
        val p = prefs(ctx)
        val state = p.getString("state", null)
        val verifier = p.getString("verifier", null)
        val origin = p.getString("origin", null)?.toHttpUrlOrNull()
        if (uri.getQueryParameter("error") != null) return MailflareAuth.Result.Failed("Sign-in was cancelled.")
        if (state == null || verifier == null || origin == null || uri.getQueryParameter("state") != state) {
            return MailflareAuth.Result.Failed("That sign-in link has expired. Try again.")
        }
        val code = uri.getQueryParameter("code") ?: return MailflareAuth.Result.Failed("Mailflare didn't send a sign-in.")
        p.edit().remove("state").remove("verifier").apply()
        return exchange(ctx, origin, code, verifier, REDIRECT, CLIENT_ID)
    }

    /** Trades a one-time code for a device key and a session; keeps the session for the other Post apps. */
    suspend fun exchange(ctx: Context, origin: HttpUrl, code: String, verifier: String, redirect: String, clientId: String): MailflareAuth.Result =
        withContext(Dispatchers.IO) {
            val body = JsonObject().apply {
                addProperty("code", code); addProperty("codeVerifier", verifier)
                addProperty("clientId", clientId); addProperty("redirectUri", redirect)
            }.toString().toRequestBody(JSON)
            try {
                http.newCall(Request.Builder().url(origin.resolve("/api/auth/sso/token")!!).post(body).build()).execute().use { r ->
                    val j = runCatching { JsonParser.parseString(r.body?.string().orEmpty()).asJsonObject }.getOrNull()
                    fun s(k: String) = j?.get(k)?.takeIf { !it.isJsonNull }?.asString
                    val key = s("key")
                    if (r.code == 404) return@withContext MailflareAuth.Result.Failed("This Mailflare doesn't have Sign in with Mailflare yet. Use your password.")
                    if (!r.isSuccessful || key == null) return@withContext MailflareAuth.Result.Failed(s("error") ?: "Mailflare didn't sign you in (${r.code}).")
                    s("session")?.let { prefs(ctx).edit().putString("session", it).putString("session_origin", origin.toString()).putString("email", s("email")).apply() }
                    MailflareAuth.Result.SignedIn(key, s("keyId"), s("email").orEmpty(), origin)
                }
            } catch (e: Exception) {
                MailflareAuth.Result.Failed("Couldn't reach ${origin.host}.")
            }
        }

    /** For [SsoProvider]: a one-time code for another Post app, made with Post's own session. */
    fun grantFor(ctx: Context, clientId: String, redirect: String, codeChallenge: String, deviceName: String): Map<String, String>? {
        val p = prefs(ctx)
        val session = p.getString("session", null) ?: return null
        val origin = p.getString("session_origin", null)?.toHttpUrlOrNull() ?: return null
        val body = JsonObject().apply {
            addProperty("clientId", clientId); addProperty("redirectUri", redirect)
            addProperty("codeChallenge", codeChallenge); addProperty("deviceName", deviceName)
        }.toString().toRequestBody(JSON)
        return try {
            http.newCall(
                Request.Builder().url(origin.resolve("/api/auth/sso/grant")!!).header("Authorization", "Bearer $session").post(body).build()
            ).execute().use { r ->
                if (r.code == 401) { p.edit().remove("session").apply(); return null }
                val code = runCatching { JsonParser.parseString(r.body?.string().orEmpty()).asJsonObject.get("code").asString }.getOrNull() ?: return null
                mapOf("code" to code, "origin" to origin.toString(), "email" to p.getString("email", "").orEmpty())
            }
        } catch (e: Exception) {
            null
        }
    }

    /** Post's own Mailflare session (from Sign in with Mailflare), for the account screens that need one. */
    fun session(ctx: Context): Pair<HttpUrl, String>? {
        val p = prefs(ctx)
        val session = p.getString("session", null) ?: return null
        val origin = p.getString("session_origin", null)?.toHttpUrlOrNull() ?: return null
        return origin to session
    }

    fun dropSession(ctx: Context) { prefs(ctx).edit().remove("session").apply() }

    /** Signing out of Post: the shared session goes too. */
    fun forget(ctx: Context) {
        val p = prefs(ctx)
        val session = p.getString("session", null)
        val origin = p.getString("session_origin", null)?.toHttpUrlOrNull()
        p.edit().clear().apply()
        if (session != null && origin != null) Thread {
            runCatching {
                http.newCall(Request.Builder().url(origin.resolve("/api/auth/logout")!!).header("Authorization", "Bearer $session")
                    .post("{}".toRequestBody(JSON)).build()).execute().close()
            }
        }.start()
    }
}
