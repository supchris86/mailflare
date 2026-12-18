package com.williamsfyi.davsync

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Signing in with the Mailflare account's email and password, so nobody has to make an app password by hand.
 * Mailflare's calendar and contacts sync only takes app passwords, so the app signs in (the same API the web app
 * uses), proves the password once more for "create an app password", makes one with only "Calendar and contacts",
 * and signs out again. The app password then shows in Mailflare under Settings → App passwords, named after the app
 * and the phone, and can be revoked there.
 *
 * With a second factor on, Mailflare asks for an authenticator (or recovery) code at sign-in and again for the
 * app password, and never takes the same code twice: the second one is the authenticator's next code.
 */
object MailflareSignIn {
    sealed interface Step {
        /** Signed in: the session token for the next steps. */
        data class Session(val token: String) : Step
        /** A code from the authenticator is needed to finish signing in. */
        data class NeedsCode(val challengeToken: String) : Step
        /** The app password: done. [session] is the signed-in session when it was kept (else it was signed out). */
        data class AppPassword(val key: String, val session: String? = null) : Step
        /** The app password needs a (fresh) code: the session is kept for the retry. */
        data class NeedsFreshCode(val token: String) : Step
        data class Failed(val message: String) : Step
    }

    private val json = "application/json; charset=utf-8".toMediaType()
    private val http = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()

    private data class Answer(val code: Int, val body: JSONObject)

    private fun post(url: HttpUrl, body: JSONObject, bearer: String? = null): Answer {
        val req = Request.Builder().url(url).post(body.toString().toRequestBody(json)).header("Accept", "application/json")
        bearer?.let { req.header("Authorization", "Bearer $it") }
        http.newCall(req.build()).execute().use { r ->
            val text = r.body?.string().orEmpty()
            return Answer(r.code, runCatching { JSONObject(text) }.getOrDefault(JSONObject()))
        }
    }

    private fun Answer.code() = body.optString("code").ifEmpty { null }
    private fun Answer.message() = body.optString("error").ifEmpty { null }

    /** A sign-in or step-up error, in words. */
    private fun explain(a: Answer, what: String): String = when (a.code()) {
        "invalid_credentials", "password_incorrect" -> "That email and password didn't match."
        "code_mismatch" -> "That code didn't match. Wait for the next one and try again."
        "rate_limited" -> "Too many tries. Wait a minute and try again."
        "account_disabled" -> "This Mailflare account is turned off."
        "verification_failed" -> "This server asks for a browser check at sign-in, which the app can't do. Use an app password instead."
        "verification_required" -> "This account signs in with a passkey, which the app can't use. Use an app password instead."
        "passkey_expired", "session_expired" -> "The sign-in took too long. Start again."
        else -> a.message()?.let { "Mailflare: $it" } ?: "Couldn't $what (HTTP ${a.code})."
    }

    /** Step 1: email and password. */
    suspend fun signIn(origin: HttpUrl, email: String, password: String): Step = withContext(Dispatchers.IO) {
        runCatching {
            val a = post(origin.resolve("/api/auth/login")!!, JSONObject().put("email", email.trim()).put("password", password))
            when {
                a.code == 200 && a.body.optBoolean("mfaRequired") -> {
                    val methods = a.body.optJSONArray("methods") ?: JSONArray()
                    val canCode = (0 until methods.length()).any { methods.optString(it) in setOf("totp", "recovery") }
                    if (!canCode) Step.Failed("This account signs in with a passkey, which the app can't use. Use an app password instead.")
                    else Step.NeedsCode(a.body.getString("challengeToken"))
                }
                a.code == 200 && a.body.optString("token").isNotEmpty() -> Step.Session(a.body.getString("token"))
                a.code == 404 -> Step.Failed("No Mailflare found at ${origin.host}. Check the server.")
                else -> Step.Failed(explain(a, "sign in"))
            }
        }.getOrElse { Step.Failed("Couldn't reach ${origin.host}: ${it.message}") }
    }

    /** Step 1b: the authenticator code, when asked. */
    suspend fun verify(origin: HttpUrl, challengeToken: String, code: String): Step = withContext(Dispatchers.IO) {
        runCatching {
            val a = post(origin.resolve("/api/auth/mfa/verify")!!, JSONObject().put("challengeToken", challengeToken).put("code", code.trim().replace(" ", "")))
            if (a.code == 200 && a.body.optString("token").isNotEmpty()) Step.Session(a.body.getString("token")) else Step.Failed(explain(a, "check the code"))
        }.getOrElse { Step.Failed("Couldn't reach ${origin.host}: ${it.message}") }
    }

    /**
     * Step 2: makes the app password ([name], "Calendar and contacts" only), then signs the session out.
     * [code] is needed when the account has a second factor (it must be a code not used yet).
     */
    suspend fun createAppPassword(origin: HttpUrl, token: String, password: String, code: String?, name: String, keepSession: Boolean = false): Step = withContext(Dispatchers.IO) {
        runCatching {
            val stepUpBody = JSONObject().put("action", "app_password.create").put("password", password)
            code?.trim()?.replace(" ", "")?.takeIf { it.isNotEmpty() }?.let { stepUpBody.put("code", it) }
            val up = post(origin.resolve("/api/auth/step-up")!!, stepUpBody, bearer = token)
            val grant = up.body.optString("stepUpToken")
            if (up.code != 200 || grant.isEmpty()) {
                return@runCatching if (up.code() == "verification_required" && up.code == 401 || up.code() == "code_mismatch") Step.NeedsFreshCode(token)
                else { signOut(origin, token); Step.Failed(explain(up, "confirm the password")) }
            }
            val made = post(origin.resolve("/api/app-passwords")!!, JSONObject()
                .put("name", name.take(100)).put("protocols", JSONArray().put("dav")).put("mailboxIds", JSONArray()).put("stepUpToken", grant), bearer = token)
            val key = made.body.optString("key")
            val keep = keepSession && made.code == 200 && key.isNotEmpty()
            if (!keep) signOut(origin, token)
            when {
                made.code == 200 && key.isNotEmpty() -> Step.AppPassword(key, if (keep) token else null)
                made.code == 400 && made.code() == "invalid_request" -> Step.Failed("Calendar and contacts sync is off on this Mailflare. An administrator turns it on in Admin → General.")
                else -> Step.Failed(explain(made, "make an app password"))
            }
        }.getOrElse { Step.Failed("Couldn't reach ${origin.host}: ${it.message}") }
    }

    /** Ends the short session the sign-in made (the app keeps only the app password). */
    fun signOut(origin: HttpUrl, token: String) {
        runCatching { post(origin.resolve("/api/auth/logout")!!, JSONObject(), bearer = token) }
    }
}
