package com.williamsfyi.mailflare.signin

import android.os.Build
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Mailflare's mobile sign-in (POST /api/auth/device): email and password, then the 2-factor code
 * when the account has one. It answers with a JMAP device key the person can see and revoke under
 * Settings → Devices in Mailflare. The password only ever goes to the server being signed in to.
 */
object MailflareAuth {

    sealed interface Result {
        data class SignedIn(val key: String, val keyId: String?, val email: String, val origin: HttpUrl) : Result
        data class NeedsCode(val challengeToken: String) : Result
        data class Failed(val message: String) : Result
    }

    private val JSON = "application/json; charset=utf-8".toMediaType()

    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()

    val deviceName: String
        get() = listOfNotNull(Build.MANUFACTURER?.replaceFirstChar { it.uppercase() }, Build.MODEL)
            .joinToString(" ").ifBlank { "Android" }.take(100) + " (Mailflare app)"

    /** The https origin for what the person typed as a server ("mail.example.com", a URL, …), or null. */
    fun origin(input: String): HttpUrl? {
        val t = input.trim().trimEnd('/')
        if (t.isEmpty()) return null
        val url = (if (t.startsWith("http://") || t.startsWith("https://")) t else "https://$t").toHttpUrlOrNull() ?: return null
        if (url.scheme != "https") return null
        return url.newBuilder().encodedPath("/").query(null).fragment(null).build()
    }

    /** Where to look for a server when only an email address was given. */
    fun guesses(email: String): List<HttpUrl> {
        val domain = email.substringAfterLast('@', "").trim().lowercase()
        if (domain.isEmpty() || !domain.contains('.')) return emptyList()
        return listOf("mail.$domain", domain, "webmail.$domain").mapNotNull(::origin)
    }

    /**
     * True when the server answers Mailflare's device sign-in. The probe carries no credentials:
     * an empty request, which Mailflare turns down as "Invalid sign-in request".
     */
    suspend fun isMailflare(origin: HttpUrl): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder().url(origin.resolve("/api/auth/device")!!)
                .post("{}".toRequestBody(JSON)).build()
            http.newCall(req).execute().use { res ->
                if (res.code != 400) return@use false
                val body = res.body?.string().orEmpty()
                body.contains("Invalid sign-in request")
            }
        }.getOrDefault(false)
    }

    suspend fun signIn(origin: HttpUrl, email: String, password: String): Result =
        post(origin, JsonObject().apply {
            addProperty("email", email.trim().lowercase())
            addProperty("password", password)
            addProperty("deviceName", deviceName)
        })

    suspend fun verifyCode(origin: HttpUrl, challengeToken: String, code: String): Result =
        post(origin, JsonObject().apply {
            addProperty("challengeToken", challengeToken)
            addProperty("code", code.filterNot { it.isWhitespace() })
            addProperty("deviceName", deviceName)
        })

    /** Signing out revokes the device key on the server (and its push registration). Best effort. */
    suspend fun revoke(origin: HttpUrl, key: String) = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder().url(origin.resolve("/api/auth/device")!!)
                .header("Authorization", "Bearer $key").delete().build()
            http.newCall(req).execute().close()
        }
    }

    private suspend fun post(origin: HttpUrl, body: JsonObject): Result = withContext(Dispatchers.IO) {
        try {
            val req = Request.Builder().url(origin.resolve("/api/auth/device")!!)
                .header("Accept", "application/json")
                .post(body.toString().toRequestBody(JSON)).build()
            http.newCall(req).execute().use { res ->
                val text = res.body?.string().orEmpty()
                val json = runCatching { JsonParser.parseString(text).asJsonObject }.getOrNull()
                fun str(k: String) = json?.get(k)?.takeIf { !it.isJsonNull }?.asString
                when {
                    res.isSuccessful && json?.get("mfaRequired")?.asBoolean == true && str("challengeToken") != null ->
                        Result.NeedsCode(str("challengeToken")!!)
                    res.isSuccessful && str("key") != null ->
                        Result.SignedIn(str("key")!!, str("keyId"), str("email") ?: "", origin)
                    res.code == 401 && body.has("code") -> Result.Failed(str("error") ?: "That code didn't work. Try the newest one.")
                    res.code == 401 -> Result.Failed("Wrong email or password.")
                    res.code == 429 -> Result.Failed(str("error") ?: "Too many attempts. Wait a minute and try again.")
                    else -> Result.Failed(str("error") ?: "Mailflare didn't sign you in (${res.code}).")
                }
            }
        } catch (e: Exception) {
            Result.Failed("Couldn't reach ${origin.host}. Check the connection and try again.")
        }
    }
}
