package com.williamsfyi.post.gateway

import android.content.Context
import java.io.File
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject

/**
 * Other email accounts in Post for Android (iCloud, Yahoo, Fastmail, work IMAP…), like Post for Windows: the czlmail
 * gateway runs inside Post on the phone (127.0.0.1:47823) and serves those mailboxes over JMAP, so Post signs in to it
 * like to any JMAP server and every feature works. The phone talks to the mail providers directly.
 *
 * First use creates the gateway's owner (a random address and password) and an app password for Post, all kept
 * encrypted with Android's keystore; mailboxes are added, tested and removed through the gateway's admin API.
 */
object Gateway {
    const val BASE = "http://localhost:47823"
    private const val MASTER = "master"
    private const val OWNER = "owner"
    private val JSON = "application/json".toMediaType()
    private val lock = Mutex()
    @Volatile private var started = false

    data class Owner(val email: String, val password: String, val appPassword: String)

    class Failure(message: String) : Exception(message)

    private val http = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(90, TimeUnit.SECONDS).build()

    /** True once the native gateway library is in this build. */
    val available: Boolean by lazy { runCatching { System.loadLibrary("postgateway"); true }.getOrDefault(false) }

    @JvmStatic private external fun nativeStart(dataDir: String, masterKey: String): String
    @JvmStatic private external fun nativeTicket(cookie: String, url: String): String
    @JvmStatic private external fun nativeMicrosoftStart(clientId: String, tenant: String): String
    @JvmStatic private external fun nativeMicrosoftPoll(flow: String): String

    /** POP3 and SMTP with Microsoft's sign-in (device code): the code to show. */
    data class MicrosoftCode(val flow: String, val userCode: String, val uri: String, val interval: Long, val expiresIn: Long)

    suspend fun microsoftStart(c: Context, typedClientId: String): MicrosoftCode = withContext(Dispatchers.IO) {
        ensure(c)
        val appCfg = runCatching { oauthApp(c, "microsoft") }.getOrNull()
        val id = typedClientId.trim().ifEmpty { appCfg?.optString("clientId").orEmpty() }
        val j = JSONObject(nativeMicrosoftStart(id, appCfg?.optString("tenant").orEmpty()))
        j.optString("error").ifBlank { null }?.let { throw Failure(it) }
        MicrosoftCode(j.getString("flow"), j.getString("userCode"), j.optString("verificationUri", "https://microsoft.com/devicelogin"),
            j.optLong("interval", 5), j.optLong("expiresIn", 900))
    }

    /** null while waiting; (password for the gateway, address) once signed in. */
    suspend fun microsoftPoll(flow: String): Pair<String, String?>? = withContext(Dispatchers.IO) {
        val j = JSONObject(nativeMicrosoftPoll(flow))
        j.optString("error").ifBlank { null }?.let { throw Failure(it) }
        if (!j.optBoolean("done")) null else j.getString("password") to j.optString("email").ifBlank { null }
    }

    /** Whether other accounts were ever set up here (so the gateway should start with Post). */
    fun inUse(c: Context) = SecretStore.has(c, OWNER)

    fun isGatewayHost(url: String?) = url?.lowercase()?.contains("localhost:47823") == true || url?.contains("127.0.0.1:47823") == true

    /** Starts the gateway (once per process) and returns its owner, creating it on first use. */
    suspend fun ensure(c: Context): Owner = withContext(Dispatchers.IO) {
        lock.withLock {
            if (!available) throw Failure("This build of Post doesn't include other accounts yet.")
            val app = c.applicationContext
            val dir = File(app.noBackupFilesDir, "gateway")
            val fresh = !dir.exists() || dir.list().isNullOrEmpty()
            val master = SecretStore.get(app, MASTER) ?: run {
                if (!fresh) throw Failure("The other accounts' key is missing. Remove them in Settings and add them again.")
                random(32, base64 = true).also { SecretStore.put(app, MASTER, it) }
            }
            // The gateway checks providers' certificates against the phone's own trusted authorities.
            runCatching { android.system.Os.setenv("SSL_CERT_DIR", "/system/etc/security/cacerts", true) }
            val token = nativeStart(dir.path, master)
            if (token.startsWith("error:")) throw Failure("Couldn't start other accounts (" + token.removePrefix("error:").trim() + ")")
            started = true
            SecretStore.get(app, OWNER)?.let { o -> JSONObject(o).let { return@withLock Owner(it.getString("email"), it.getString("password"), it.getString("appPassword")) } }
            if (token.isEmpty()) throw Failure("The other accounts' sign-in is missing. Remove them in Settings and add them again.")
            // First use: the owner, then Post's app password.
            val owner = "post-" + random(10).lowercase() + "@post.localhost"
            val pass = random(40)
            val setup = post("/api/admin/setup", JSONObject().put("token", token).put("email", owner).put("name", "Post").put("password", pass), null)
            val session = Session.from(setup)
            envelope(setup)
            val ap = session.call("POST", "/api/admin/app-passwords", JSONObject().put("name", "Post for Android"))
            val appPassword = find(ap, "password") ?: throw Failure("The accounts service gave no app password")
            val o = Owner(owner, pass, appPassword)
            SecretStore.put(app, OWNER, JSONObject().put("email", o.email).put("password", o.password).put("appPassword", o.appPassword).toString())
            o
        }
    }

    /** Starts the gateway in the background when Post opens, if other accounts are set up. */
    fun startIfUsed(c: Context) {
        if (!inUse(c) || started) return
        Thread { runCatching { kotlinx.coroutines.runBlocking { ensure(c) } } }.apply { name = "post-gateway-start" }.start()
    }

    // ----- admin API -----

    private class Session(val cookie: String, val csrf: String) {
        fun call(method: String, path: String, body: JSONObject?): Any? {
            val b = Request.Builder().url(BASE + path).header("Cookie", cookie).header("X-CSRF-Token", csrf)
            val req = when {
                body != null -> b.method(method, body.toString().toRequestBody(JSON))
                method == "GET" -> b.get()
                else -> b.method(method, "{}".toRequestBody(JSON))
            }.build()
            return http.newCall(req).execute().use { envelope(it) }
        }

        companion object {
            fun from(res: Response): Session {
                val pairs = res.headers("Set-Cookie").map { it.substringBefore(';').trim() }.filter { it.isNotEmpty() }
                val csrf = pairs.firstOrNull { it.startsWith("csrf_token=") }?.removePrefix("csrf_token=") ?: ""
                return Session(pairs.joinToString("; "), csrf)
            }
        }
    }

    private fun post(path: String, body: JSONObject, cookie: String?): Response {
        val b = Request.Builder().url(BASE + path).post(body.toString().toRequestBody(JSON))
        if (cookie != null) b.header("Cookie", cookie)
        return http.newCall(b.build()).execute()
    }

    /** The gateway's answer: { code, msg, data }. Returns data, or throws with its message. */
    private fun envelope(res: Response): Any? {
        val text = res.body?.string().orEmpty()
        val j = runCatching { JSONObject(text) }.getOrNull()
        val code = j?.optInt("code", if (res.isSuccessful) 0 else res.code) ?: res.code
        if (!res.isSuccessful || !(code == 0 || code in 200..299)) {
            val msg = j?.optString("msg")?.ifBlank { null } ?: "request failed"
            val detail = j?.optJSONObject("data")?.optString("detail")?.ifBlank { null }
            throw Failure(if (detail == null) "$msg ($code)" else "$msg: $detail")
        }
        return j?.opt("data")
    }

    private suspend fun admin(c: Context): Session {
        val o = ensure(c)
        val res = post("/api/admin/login", JSONObject().put("email", o.email).put("password", o.password), null)
        val s = Session.from(res)
        envelope(res)
        return s
    }

    suspend fun call(c: Context, method: String, path: String, body: JSONObject? = null): Any? = withContext(Dispatchers.IO) { admin(c).call(method, path, body) }

    /** The mailboxes the gateway serves: id, email, name, status. */
    suspend fun mailboxes(c: Context): List<JSONObject> {
        if (!inUse(c)) return emptyList()
        val data = call(c, "GET", "/api/admin/upstreams")
        val arr = (data as? JSONArray) ?: (data as? JSONObject)?.let { it.optJSONArray("items") ?: it.optJSONArray("upstreams") } ?: JSONArray()
        return (0 until arr.length()).map { arr.getJSONObject(it) }
    }

    /** POP3 mailboxes are served by Post on this phone (127.0.0.1): the gateway may connect there. */
    suspend fun allowLocal(c: Context) { call(c, "PATCH", "/api/admin/settings", JSONObject().put("security.allow_private_networks", true)) }

    suspend fun test(c: Context, body: JSONObject) { call(c, "POST", "/api/admin/upstreams/test", body) }
    suspend fun add(c: Context, body: JSONObject): Any? = call(c, "POST", "/api/admin/upstreams", body)
    suspend fun remove(c: Context, id: String) {
        require(id.isNotEmpty() && id.all { it.isLetterOrDigit() || it == '-' || it == '_' })
        call(c, "DELETE", "/api/admin/upstreams/$id")
    }

    // ----- Gmail and Outlook sign-in (OAuth through the gateway, as on Windows) -----

    /** The sign-in app registered for [provider] ("google" or "microsoft"): configured, clientId, redirectUri… */
    suspend fun oauthApp(c: Context, provider: String): JSONObject? {
        val data = call(c, "GET", "/api/admin/oauth-apps")
        val arr = (data as? JSONArray) ?: (data as? JSONObject)?.optJSONArray("items") ?: JSONArray()
        return (0 until arr.length()).map { arr.getJSONObject(it) }.firstOrNull { it.optString("provider") == provider }
    }

    suspend fun setOAuthApp(c: Context, provider: String, clientId: String, secret: String) {
        require(provider == "google" || provider == "microsoft")
        call(c, "PUT", "/api/admin/oauth-apps/$provider", JSONObject().put("clientId", clientId).put("clientSecret", secret))
    }

    /**
     * Starts a sign-in: returns the address to open in the browser. It hands the browser this gateway session (once,
     * within two minutes), then goes on to Google's or Microsoft's page; they send the browser back to the gateway here.
     */
    suspend fun oauthStart(c: Context, provider: String, email: String): String = withContext(Dispatchers.IO) {
        require(provider == "google" || provider == "microsoft")
        val s = admin(c)
        val body = JSONObject().apply { if (email.isNotBlank()) put("email", email.trim()) }
        val data = s.call("POST", "/api/admin/upstreams/oauth/$provider/start", body)
        val url = find(data, "url") ?: throw Failure("The accounts service didn't give a sign-in address")
        if (!(url.startsWith("https://accounts.google.com/") || url.startsWith("https://login.microsoftonline.com/"))) {
            throw Failure("The accounts service gave an unexpected sign-in address")
        }
        val session = s.cookie.split(';').map { it.trim() }.firstOrNull { it.startsWith("gw_session=") }?.removePrefix("gw_session=")
            ?: throw Failure("No sign-in session from the accounts service")
        "$BASE/post/oauth?t=" + nativeTicket(session, url)
    }

    private fun find(v: Any?, key: String): String? = when (v) {
        is JSONObject -> v.optString(key).ifBlank { null } ?: v.keys().asSequence().firstNotNullOfOrNull { find(v.opt(it), key) }
        is JSONArray -> (0 until v.length()).firstNotNullOfOrNull { find(v.opt(it), key) }
        else -> null
    }

    private fun random(n: Int, base64: Boolean = false): String {
        val r = SecureRandom()
        if (base64) return android.util.Base64.encodeToString(ByteArray(n).also { r.nextBytes(it) }, android.util.Base64.NO_WRAP)
        val chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
        return (1..n).map { chars[r.nextInt(chars.length)] }.joinToString("")
    }
}
