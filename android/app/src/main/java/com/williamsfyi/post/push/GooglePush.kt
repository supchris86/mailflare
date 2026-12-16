package com.williamsfyi.post.push

import android.content.Context
import androidx.annotation.VisibleForTesting
import com.williamsfyi.post.data.AppPrefs
import com.williamsfyi.post.data.await
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.entity.AccountWithCredentials
import rs.ltt.android.push.FirebasePushService
import rs.ltt.android.push.WebPushMessageEncryption

/**
 * Battery-friendly new-mail delivery through Google Play services (FCM), for Mailflare accounts
 * behind Post's Worker. Post registers with Google using the Worker's VAPID key and gives the
 * Worker the endpoint and the keys to encrypt for. When mail arrives (or is read, archived or
 * deleted elsewhere) the Worker sends an encrypted JMAP StateChange and nothing else; Post then
 * syncs and notifies as usual. Nothing about the email passes through Google.
 *
 * The registration is kept like a confirmed JMAP push subscription, so the existing receiver
 * decrypts and routes it, and InstantMailService doesn't keep a connection open for the account.
 */
object GooglePush {
    private const val PATH = "/__post-push"
    private val RENEW_AFTER: Duration = Duration.ofDays(7)

    private val http = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()
    private val json = "application/json".toMediaType()

    /** Asks Google Play services for a Web Push endpoint signed for [vapidKey]. Replaced in tests. */
    @VisibleForTesting
    var registrar: suspend (Context, ByteArray, UUID) -> HttpUrl? = { context, vapidKey, device ->
        FirebasePushService(context).register(vapidKey, device).await().url.orElse(null)
    }

    /** The Worker for this account, or null when it isn't a Mailflare account signed in with a device key. */
    private suspend fun relay(context: Context, account: AccountWithCredentials): HttpUrl? {
        if (account.credentials.authenticationScheme != rs.ltt.jmap.client.http.HttpAuthentication.Scheme.BEARER) return null
        return AppPrefs.get(context).mailflareOrigin(account.id)?.toHttpUrlOrNull()
    }

    private fun request(account: AccountWithCredentials, url: HttpUrl) =
        Request.Builder().url(url).header("Authorization", "Bearer " + account.credentials.password)

    /**
     * Makes sure this phone gets Google push for [account], registering or renewing as needed.
     * False when it can't (not a Mailflare account, no Google Play services, the Worker has no
     * push, or the network failed): the caller falls back to keeping a connection open.
     */
    suspend fun ensure(context: Context, account: AccountWithCredentials): Boolean = withContext(Dispatchers.IO) {
        val origin = relay(context, account) ?: return@withContext false
        val dao = AppDatabase.getInstance(context).pushSubscriptionDao()
        val credentials = account.credentials
        val renewAt = dao.getRelayRenewAt(credentials.id)
        if (renewAt != null && renewAt.isAfter(Instant.now())) return@withContext true
        runCatching {
            val key = http.newCall(request(account, origin.resolve("$PATH/key")!!).get().build()).execute().use { r ->
                if (!r.isSuccessful) return@withContext false
                JSONObject(r.body?.string().orEmpty()).optString("publicKey")
            }
            if (key.isBlank()) return@withContext false
            val vapid = com.google.common.io.BaseEncoding.base64Url().decode(key.trimEnd('='))
            val device = UUID.randomUUID()
            val endpoint = registrar(context, vapid, device) ?: return@withContext false
            val keys = WebPushMessageEncryption.generateKeyMaterial()
            val body = JSONObject()
                .put("endpoint", endpoint.toString())
                .put("deviceClientId", device.toString())
                .put("keys", JSONObject().put("p256dh", keys.encodedPublicKey()).put("auth", keys.encodedAuthenticationSecret()))
            val ok = http.newCall(request(account, origin.resolve(PATH)!!).post(body.toString().toRequestBody(json)).build())
                .execute().use { it.isSuccessful }
            if (!ok) return@withContext false
            // The phone's previous registration (before a renewal) stops getting pushes.
            dao.getRelayDevice(credentials.id)?.let { old -> unregisterAtRelay(account, origin, old) }
            dao.putRelayRegistration(credentials, device, FirebasePushService.PACKAGE_NAME_GMS, endpoint, keys, Instant.now().plus(RENEW_AFTER))
            true
        }.getOrDefault(false)
    }

    /** Stops Google push for [account] on this phone (another delivery was chosen, or notifications are off). */
    suspend fun remove(context: Context, account: AccountWithCredentials) = withContext(Dispatchers.IO) {
        val dao = AppDatabase.getInstance(context).pushSubscriptionDao()
        val device = dao.getRelayDevice(account.credentials.id) ?: return@withContext
        relay(context, account)?.let { origin -> unregisterAtRelay(account, origin, device) }
        dao.deleteRelayRegistrations(account.credentials.id)
    }

    private fun unregisterAtRelay(account: AccountWithCredentials, origin: HttpUrl, device: UUID) {
        val body = JSONObject().put("deviceClientId", device.toString()).toString().toRequestBody(json)
        runCatching { http.newCall(request(account, origin.resolve(PATH)!!).delete(body).build()).execute().close() }
    }
}
