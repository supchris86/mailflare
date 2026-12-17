package com.williamsfyi.davsync

import android.accounts.Account
import android.accounts.AccountManager
import android.content.Context
import android.util.Base64
import androidx.annotation.VisibleForTesting
import com.google.android.gms.tasks.Tasks
import com.google.crypto.tink.apps.webpush.WebPushHybridDecrypt
import com.google.crypto.tink.subtle.EllipticCurves
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.security.SecureRandom
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.util.UUID
import java.util.concurrent.TimeUnit
import okhttp3.Credentials
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

/**
 * Instant sync: when the calendar or contacts change in Mailflare (the web app, the assistant), the
 * Worker sends this phone a Firebase data message, encrypted for it (RFC 8291 keys made here), that
 * says only what changed; the app then asks Android to sync. The phone registers with the Worker
 * (mail.williamsfyi.com/__post-calendar-push or /__post-contacts-push) with the same app password as sync.
 */
object DavPush {
    private val PATH get() = DavApp.config.pushPath
    private const val RENEW_MS = 7L * 24 * 3600 * 1000

    private val http = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()
    private val json = "application/json".toMediaType()

    /** Off in tests (screenshots), where there's no Worker to register with. */
    @VisibleForTesting
    var enabled = true

    private fun prefs(context: Context) = context.getSharedPreferences("dav_push", Context.MODE_PRIVATE)

    fun configured(context: Context): Boolean =
        DavApp.config.firebase && runCatching { FirebaseApp.getApps(context).isNotEmpty() }.getOrDefault(false)

    /**
     * Registers this phone with the Worker if it isn't (or the registration is a week old, or
     * Firebase changed the token). Blocking: call it off the main thread. Returns why it couldn't,
     * or null when it's registered.
     */
    fun ensure(context: Context, account: Account): String? {
        if (!enabled) return null
        if (!configured(context)) return "This copy of ${DavApp.config.appName} was built without Firebase"
        val origin = DavAccounts.origin(context, account) ?: return "Not connected"
        val password = AccountManager.get(context).getPassword(account) ?: return "Not connected"
        val token = runCatching { Tasks.await(com.google.firebase.messaging.FirebaseMessaging.getInstance().token, 30, TimeUnit.SECONDS) }
            .getOrElse { return "Google Play services didn't give a push token" }
        val p = prefs(context)
        if (p.getString("token", null) == token && p.getString("account", null) == account.name &&
            System.currentTimeMillis() - p.getLong("at", 0) < RENEW_MS) return null

        val keys = EllipticCurves.generateKeyPair(EllipticCurves.CurveType.NIST_P256)
        val publicKey = EllipticCurves.pointEncode(EllipticCurves.CurveType.NIST_P256, EllipticCurves.PointFormatType.UNCOMPRESSED, (keys.public as ECPublicKey).w)
        val privateKey = (keys.private as ECPrivateKey).s.toByteArray().let { b -> ByteArray(32).also { out -> val n = minOf(32, b.size); System.arraycopy(b, b.size - n, out, 32 - n, n) } }
        val auth = ByteArray(16).also { SecureRandom().nextBytes(it) }
        val device = UUID.randomUUID().toString()
        val body = JSONObject()
            .put("fcmToken", token)
            .put("deviceClientId", device)
            .put("keys", JSONObject().put("p256dh", b64(publicKey)).put("auth", b64(auth)))
        val req = Request.Builder().url(origin.resolve(PATH)!!)
            .header("Authorization", Credentials.basic(account.name, password.filterNot { it.isWhitespace() }, Charsets.UTF_8))
            .post(body.toString().toRequestBody(json)).build()
        val code = try { http.newCall(req).execute().use { it.code } } catch (e: Exception) { return "No connection to the server" }
        if (code !in 200..299) return if (code == 404) "The server doesn't send ${DavApp.config.noun} wake-ups" else "The server didn't take the registration ($code)"
        // The previous registration on this phone stops getting wake-ups.
        p.getString("device", null)?.let { old -> unregister(origin.resolve(PATH)!!, account.name, password, old) }
        p.edit()
            .putString("token", token).putString("account", account.name).putLong("at", System.currentTimeMillis())
            .putString("device", device).putString("pub", b64(publicKey)).putString("priv", b64(privateKey)).putString("auth", b64(auth))
            .apply()
        return null
    }

    /** Stops the wake-ups for this phone (disconnecting). Blocking. */
    fun remove(context: Context, account: Account) {
        val p = prefs(context)
        val device = p.getString("device", null)
        val origin = DavAccounts.origin(context, account)
        val password = AccountManager.get(context).getPassword(account)
        if (device != null && origin != null && password != null) unregister(origin.resolve(PATH)!!, account.name, password, device)
        p.edit().clear().apply()
    }

    private fun unregister(url: okhttp3.HttpUrl, user: String, password: String, device: String) {
        runCatching {
            http.newCall(Request.Builder().url(url)
                .header("Authorization", Credentials.basic(user, password.filterNot { it.isWhitespace() }, Charsets.UTF_8))
                .delete(JSONObject().put("deviceClientId", device).toString().toRequestBody(json)).build()).execute().close()
        }
    }

    /** A Firebase data message from the Worker: `d` this phone's id, `p` the encrypted change. False if it isn't ours. */
    fun deliver(context: Context, data: Map<String, String>): Boolean {
        val p = prefs(context)
        val device = p.getString("device", null) ?: return false
        if (data["d"] != device) return false
        val sealed = data["p"]?.let { runCatching { Base64.decode(it, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING) }.getOrNull() } ?: return false
        val plain = runCatching {
            WebPushHybridDecrypt.Builder()
                .withAuthSecret(unb64(p.getString("auth", null)!!))
                .withRecipientPublicKey(unb64(p.getString("pub", null)!!))
                .withRecipientPrivateKey(unb64(p.getString("priv", null)!!))
                .build().decrypt(sealed, null)
        }.getOrNull() ?: return false
        val (calendar, contacts) = davChange(plain) ?: return false
        val mine = if (DavApp.config.kind == DavClient.Kind.CALENDAR) calendar else contacts
        if (mine) DavAccounts.onServerChange(context)
        return true
    }

    /** `{"@type":"PostDavChange","calendar":true,"contacts":false}` → (calendar, contacts), or null for anything else. */
    @VisibleForTesting
    fun davChange(plain: ByteArray): Pair<Boolean, Boolean>? = runCatching {
        val o = JSONObject(String(plain, Charsets.UTF_8))
        if (o.optString("@type") != "PostDavChange") return null
        o.optBoolean("calendar") to o.optBoolean("contacts")
    }.getOrNull()

    private fun b64(b: ByteArray) = Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    private fun unb64(s: String) = Base64.decode(s, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
}

/** Firebase Cloud Messaging: the Worker's wake-ups, and token changes. */
class DavMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        DavPush.deliver(applicationContext, message.data)
    }

    /** A new token: register again (on Firebase's background thread). */
    override fun onNewToken(token: String) {
        DavAccounts.current(applicationContext)?.let { runCatching { DavPush.ensure(applicationContext, it) } }
    }
}
