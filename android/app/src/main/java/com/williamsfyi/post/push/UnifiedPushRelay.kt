package com.williamsfyi.post.push

import android.content.Context
import android.util.Log
import com.williamsfyi.post.data.AppPrefs
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import com.williamsfyi.post.data.await
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.entity.AccountWithCredentials
import rs.ltt.android.push.UnifiedPushService
import rs.ltt.android.push.WebPushMessageEncryption

/**
 * Push without Google, through UnifiedPush (ntfy or another distributor on the phone): Post registers with the
 * distributor, hands its endpoint to the Mailflare Worker (/__post-push, the same place Firebase registers), and the
 * Worker sends each wake-up there as an encrypted Web Push. The pushes are decrypted and handled exactly like JMAP push.
 */
object UnifiedPushRelay {
    private const val TAG = "UnifiedPush"
    private const val PATH = "/__post-push"
    private val RENEW_AFTER: Duration = Duration.ofDays(7)
    /** Stands in for the endpoint while the distributor hasn't sent it yet. */
    private val PENDING = "https://unifiedpush.invalid/pending".toHttpUrl()
    private val json = "application/json".toMediaType()
    private val http = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val problems = androidx.compose.runtime.mutableStateMapOf<Long, String>()

    private suspend fun origin(context: Context, account: AccountWithCredentials): HttpUrl? {
        if (account.credentials.authenticationScheme != rs.ltt.jmap.client.http.HttpAuthentication.Scheme.BEARER) return null
        return AppPrefs.get(context).mailflareOrigin(account.id)?.toHttpUrlOrNull()
    }

    private fun request(account: AccountWithCredentials, url: HttpUrl) =
        Request.Builder().url(url).header("Authorization", "Bearer " + account.credentials.password)

    /** Makes sure [account] gets UnifiedPush on this phone. False while it can't (no distributor, endpoint not here yet, Worker refused). */
    suspend fun ensure(context: Context, account: AccountWithCredentials): Boolean = withContext(Dispatchers.IO) {
        fun fail(why: String): Boolean { problems[account.id] = why; Log.w(TAG, "Account ${account.id}: $why"); return false }
        origin(context, account) ?: return@withContext fail("this account isn't signed in to Mailflare with a device key")
        val service = UnifiedPushService(context)
        if (!service.isAvailable) return@withContext fail("no UnifiedPush app (like ntfy) is installed")
        val dao = AppDatabase.getInstance(context).pushSubscriptionDao()
        val id = account.credentials.id
        val distributor = dao.getRelayDistributor(id)
        val url = dao.getRelayUrl(id)
        val renewAt = dao.getRelayRenewAt(id)
        val ours = distributor != null && distributor != rs.ltt.android.push.FirebasePushService.PACKAGE_NAME_GMS
        if (ours && url != null && url != PENDING && renewAt != null && renewAt.isAfter(Instant.now())) { problems.remove(account.id); return@withContext true }
        // A fresh registration: new keys and device id, kept until the endpoint arrives.
        val keys = WebPushMessageEncryption.generateKeyMaterial()
        val device = UUID.randomUUID()
        val endpoint = try {
            withTimeoutOrNull(35_000) { service.register(null, device).await() }
        } catch (e: Exception) {
            return@withContext fail("the UnifiedPush app refused: ${e.message ?: e.javaClass.simpleName}")
        } ?: return@withContext fail("the UnifiedPush app didn't answer")
        dao.putRelayRegistration(account.credentials, device, endpoint.distributor, PENDING, keys, Instant.now())
        val now = endpoint.url.orElse(null) ?: return@withContext fail("waiting for the UnifiedPush app to send its address")
        register(context, account, device, now)
    }

    /** The distributor's endpoint for [device] (now, or later through the receiver): hands it to the Worker. */
    @JvmStatic
    fun onEndpoint(context: Context, device: UUID, url: HttpUrl) {
        scope.launch {
            val app = context.applicationContext
            val db = AppDatabase.getInstance(app)
            val sub = runCatching { db.pushSubscriptionDao().getPushSubscription(device, null).await() }.getOrNull() ?: return@launch
            val account = runCatching { db.accountDao().getAnyAccountFuture(sub.credentialsId).await() }.getOrNull() ?: return@launch
            if (register(app, account, device, url)) InstantMailService.start(app)
        }
    }

    private suspend fun register(context: Context, account: AccountWithCredentials, device: UUID, url: HttpUrl): Boolean = withContext(Dispatchers.IO) {
        val dao = AppDatabase.getInstance(context).pushSubscriptionDao()
        val sub = runCatching { dao.getPushSubscription(device, null).await() }.getOrNull()
            ?: return@withContext false
        val keys = runCatching { dao.getOptionalKeyMaterial(sub.id).await().orElse(null) }.getOrNull() ?: return@withContext false
        val origin = origin(context, account) ?: return@withContext false
        val body = JSONObject()
            .put("endpoint", url.toString())
            .put("deviceClientId", device.toString())
            .put("keys", JSONObject().put("p256dh", keys.encodedPublicKey()).put("auth", keys.encodedAuthenticationSecret()))
        try {
            val (code, answer) = http.newCall(request(account, origin.resolve(PATH)!!).post(body.toString().toRequestBody(json)).build())
                .execute().use { it.code to it.body?.string().orEmpty() }
            if (code !in 200..299) {
                val why = runCatching { JSONObject(answer).optString("error") }.getOrNull()?.ifBlank { null }
                problems[account.id] = if (code == 400) "the mail server only takes UnifiedPush through your own ntfy server or ntfy.sh"
                    else "the mail server didn't take the registration ($code${why?.let { ": $it" } ?: ""})"
                return@withContext false
            }
            dao.putRelayRegistration(account.credentials, device, sub.distributor, url, keys, Instant.now().plus(RENEW_AFTER))
            problems.remove(account.id)
            true
        } catch (e: java.io.IOException) {
            problems[account.id] = "no connection to the mail server"
            false
        }
    }

    /** Stops UnifiedPush for [account] on this phone. */
    suspend fun remove(context: Context, account: AccountWithCredentials) = withContext(Dispatchers.IO) {
        val dao = AppDatabase.getInstance(context).pushSubscriptionDao()
        val id = account.credentials.id
        val distributor = dao.getRelayDistributor(id) ?: return@withContext
        if (distributor == rs.ltt.android.push.FirebasePushService.PACKAGE_NAME_GMS) return@withContext
        val device = dao.getRelayDevice(id)
        if (device != null) {
            origin(context, account)?.let { o ->
                val body = JSONObject().put("deviceClientId", device.toString()).toString().toRequestBody(json)
                runCatching { http.newCall(request(account, o.resolve(PATH)!!).delete(body).build()).execute().close() }
            }
            runCatching { UnifiedPushService.unregister(context, distributor, device) }
        }
        dao.deleteRelayRegistrations(id)
        problems.remove(account.id)
    }
}
