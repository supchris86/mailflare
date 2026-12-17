package com.williamsfyi.post.push

import android.content.Context
import androidx.annotation.VisibleForTesting
import com.google.common.io.BaseEncoding
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import com.williamsfyi.post.data.AppPrefs
import rs.ltt.android.BuildConfig
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.entity.AccountWithCredentials
import rs.ltt.android.push.FirebasePushService
import rs.ltt.android.push.PushManager
import rs.ltt.android.push.WebPushMessageEncryption

/**
 * Battery-friendly new-mail delivery through Firebase Cloud Messaging, the way Gmail gets mail, for
 * Mailflare accounts behind Post's Worker. Post gets an FCM token from Google's Firebase SDK and
 * gives the Worker the token, a random id for this phone, and keys to encrypt for. When mail
 * arrives (or is read, archived or deleted elsewhere) the Worker sends a Firebase data message
 * holding only an encrypted JMAP StateChange; Post decrypts it, syncs from the mail server and
 * notifies as usual. Nothing about the email passes through Google.
 *
 * The registration is kept like a confirmed JMAP push subscription, so InstantMailService doesn't
 * keep a connection open for the account.
 */
object GooglePush {
    private const val PATH = "/__post-push"
    private val RENEW_AFTER: Duration = Duration.ofDays(7)
    /** Stands in for the push address of a Firebase registration (the token is kept separately). */
    private val FCM_URL = "https://fcm.googleapis.com/v1/post-relay".toHttpUrl()

    private val http = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()
    private val json = "application/json".toMediaType()

    /** Why Firebase couldn't be set up, per account, for Settings → Notifications. */
    val problems = androidx.compose.runtime.mutableStateMapOf<Long, String>()

    /** Whether this copy of Post was built with the Firebase project and Firebase started. */
    fun configured(context: Context): Boolean =
        BuildConfig.FIREBASE && runCatching { FirebaseApp.getApps(context).isNotEmpty() }.getOrDefault(false)

    /** This phone's FCM token, from Google's Firebase SDK. Replaced in tests. */
    @VisibleForTesting
    var tokenSource: suspend (Context) -> String? = { context ->
        if (!configured(context)) null
        else suspendCancellableCoroutine { cont ->
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                if (task.isSuccessful) cont.resume(task.result)
                else cont.resumeWithException(task.exception ?: IllegalStateException("no token"))
            }
        }
    }

    private fun tokens(context: Context) = context.getSharedPreferences("post_fcm", Context.MODE_PRIVATE)

    /** The Worker for this account, or null when it isn't a Mailflare account signed in with a device key. */
    private suspend fun relay(context: Context, account: AccountWithCredentials): HttpUrl? {
        if (account.credentials.authenticationScheme != rs.ltt.jmap.client.http.HttpAuthentication.Scheme.BEARER) return null
        return AppPrefs.get(context).mailflareOrigin(account.id)?.toHttpUrlOrNull()
    }

    private fun request(account: AccountWithCredentials, url: HttpUrl) =
        Request.Builder().url(url).header("Authorization", "Bearer " + account.credentials.password)

    /**
     * Makes sure this phone gets Firebase push for [account], registering or renewing as needed
     * (weekly, or when Firebase hands out a new token). False when it can't (not a Mailflare
     * account, Firebase unavailable, the Worker refused, or the network failed): the caller falls
     * back to keeping a connection open.
     */
    suspend fun ensure(context: Context, account: AccountWithCredentials): Boolean = withContext(Dispatchers.IO) {
        fun fail(why: String): Boolean { problems[account.id] = why; android.util.Log.w("GooglePush", "Account ${account.id}: $why"); return false }
        val origin = relay(context, account)
            ?: return@withContext fail("this account isn't signed in to Mailflare with a device key")
        val token = try {
            kotlinx.coroutines.withTimeout(30_000) { tokenSource(context) }
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            return@withContext fail("Google Play services didn't answer")
        } catch (e: Exception) {
            return@withContext fail("Firebase refused: ${(e.cause ?: e).message ?: e.javaClass.simpleName}")
        } ?: return@withContext fail("this copy of Post was built without Firebase")
        val dao = AppDatabase.getInstance(context).pushSubscriptionDao()
        val credentials = account.credentials
        val renewAt = dao.getRelayRenewAt(credentials.id)
        val sameToken = tokens(context).getString("token_${account.id}", null) == token
        if (sameToken && renewAt != null && renewAt.isAfter(Instant.now())) { problems.remove(account.id); return@withContext true }
        try {
            val keys = WebPushMessageEncryption.generateKeyMaterial()
            val device = UUID.randomUUID()
            val body = JSONObject()
                .put("fcmToken", token)
                .put("deviceClientId", device.toString())
                .put("keys", JSONObject().put("p256dh", keys.encodedPublicKey()).put("auth", keys.encodedAuthenticationSecret()))
            val (code, answer) = http.newCall(request(account, origin.resolve(PATH)!!).post(body.toString().toRequestBody(json)).build())
                .execute().use { it.code to it.body?.string().orEmpty() }
            if (code !in 200..299) {
                val why = runCatching { JSONObject(answer).optString("error") }.getOrNull()?.ifBlank { null }
                return@withContext fail("the mail server didn't take the registration ($code${why?.let { ": $it" } ?: ""})")
            }
            // The phone's previous registration (before a renewal or a new token) stops getting pushes.
            dao.getRelayDevice(credentials.id)?.let { old -> unregisterAtRelay(account, origin, old) }
            dao.putRelayRegistration(credentials, device, FirebasePushService.PACKAGE_NAME_GMS, FCM_URL, keys, Instant.now().plus(RENEW_AFTER))
            tokens(context).edit().putString("token_${account.id}", token).apply()
            problems.remove(account.id)
            true
        } catch (e: java.io.IOException) {
            fail("no connection to the mail server (${e.message ?: e.javaClass.simpleName})")
        } catch (e: Exception) {
            fail(e.message ?: e.javaClass.simpleName)
        }
    }

    /** Stops Firebase push for [account] on this phone (another delivery was chosen, or notifications are off). */
    suspend fun remove(context: Context, account: AccountWithCredentials) = withContext(Dispatchers.IO) {
        val dao = AppDatabase.getInstance(context).pushSubscriptionDao()
        tokens(context).edit().remove("token_${account.id}").apply()
        val device = dao.getRelayDevice(account.credentials.id) ?: return@withContext
        relay(context, account)?.let { origin -> unregisterAtRelay(account, origin, device) }
        dao.deleteRelayRegistrations(account.credentials.id)
    }

    private fun unregisterAtRelay(account: AccountWithCredentials, origin: HttpUrl, device: UUID) {
        val body = JSONObject().put("deviceClientId", device.toString()).toString().toRequestBody(json)
        runCatching { http.newCall(request(account, origin.resolve(PATH)!!).delete(body).build()).execute().close() }
    }

    /**
     * A Firebase data message from the Worker: `d` is this phone's id for the account, `p` the
     * encrypted StateChange (base64url). Decrypts it and starts the sync, like a JMAP push.
     * Runs on Firebase's background thread. False when the message isn't one of ours.
     */
    fun deliver(context: Context, data: Map<String, String>): Boolean {
        val device = data["d"]?.let { runCatching { UUID.fromString(it) }.getOrNull() } ?: return false
        val sealed = data["p"]?.let { runCatching { BaseEncoding.base64Url().decode(it.trimEnd('=')) }.getOrNull() } ?: return false
        val dao = AppDatabase.getInstance(context).pushSubscriptionDao()
        val subscription = dao.getPushSubscription(device, FirebasePushService.PACKAGE_NAME_GMS).get() ?: return false
        val keys = dao.getOptionalKeyMaterial(subscription.id).get().orElse(null) ?: return false
        val plain = runCatching { WebPushMessageEncryption.decrypt(sealed, keys) }.getOrNull() ?: return false
        // The calendar or contacts changed in Mailflare: sync them now (Settings → Calendar and contacts).
        davChange(plain)?.let { (calendar, contacts) ->
            com.williamsfyi.post.dav.DavAccounts.onServerChange(context, calendar, contacts)
            return true
        }
        val message = runCatching { PushManager.deserialize(plain) }.getOrNull() ?: return false
        PushManager(context).onMessageReceived(subscription, message)
        // New mail may be an invitation that put an event on the calendar.
        runCatching { com.williamsfyi.post.dav.DavAccounts.onMail(context) }
        return true
    }

    /**
     * The Worker's calendar and contacts wake-up: `{"@type":"PostDavChange","calendar":true,"contacts":false}`,
     * encrypted like a mail push. Returns (calendar, contacts), or null for any other message.
     */
    @VisibleForTesting
    fun davChange(plain: ByteArray): Pair<Boolean, Boolean>? = runCatching {
        val o = JSONObject(String(plain, Charsets.UTF_8))
        if (o.optString("@type") != "PostDavChange") return null
        o.optBoolean("calendar") to o.optBoolean("contacts")
    }.getOrNull()
}
