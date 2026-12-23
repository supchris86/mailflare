package com.williamsfyi.post

import android.app.Application
import android.util.Log
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.WorkManagerTestInitHelper
import com.google.common.io.BaseEncoding
import com.google.crypto.tink.apps.webpush.WebPushHybridEncrypt
import com.williamsfyi.post.data.AppPrefs
import com.williamsfyi.post.data.await
import com.williamsfyi.post.push.Delivery
import com.williamsfyi.post.push.GooglePush
import com.williamsfyi.post.push.NotifySettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.push.PushManager
import rs.ltt.android.push.WebPushMessageEncryption
import rs.ltt.android.repository.MainRepository
import rs.ltt.android.worker.QueryRefreshWorker
import rs.ltt.jmap.client.http.HttpAuthentication
import rs.ltt.jmap.common.entity.StateChange

/** Google push (FCM) through the Worker: keys, registration, and a push waking the inbox. */
@RunWith(RobolectricTestRunner::class)
class GooglePushTest {
    private lateinit var app: Application
    private lateinit var worker: MockWebServer
    private val requests = mutableListOf<RecordedRequest>()
    private val deviceKey = "mfdk_test_device_key_0123456789"
    private var accountId = 0L
    private var token = "fcm-token-1"
    private val work = java.util.concurrent.Executors.newSingleThreadExecutor()

    @Before fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setMinimumLoggingLevel(Log.WARN).setExecutor(work).build())
        // A stand-in for the Worker's /__post-push routes.
        worker = MockWebServer().apply {
            dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    requests += request
                    if (request.getHeader("Authorization") != "Bearer $deviceKey") return MockResponse().setResponseCode(401)
                    return when (request.path) {
                        "/__post-push" -> MockResponse().setBody("""{"ok":true}""")
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            start()
        }
        GooglePush.tokenSource = { token }
        accountId = runBlocking(Dispatchers.IO) {
            AppDatabase.getInstance(app).accountDao().accounts.await().forEach { MainRepository(app).removeAccountAsync(it.id).await() }
            AppDatabase.getInstance(app).accountDao().insert(
                HttpAuthentication.Scheme.BEARER, "sam@example.com", deviceKey, worker.url("/jmap/session"),
                mapOf("acct-1" to rs.ltt.jmap.common.entity.Account.builder().name("sam@example.com").build()),
            ).first().id
        }
        runBlocking { AppPrefs.get(app).setMailflare(accountId, worker.url("/").toString().trimEnd('/'), null) }
    }

    @After fun tearDown() {
        runCatching { WorkManager.getInstance(app).cancelAllWork().result.get() }
        work.shutdownNow()
        worker.shutdown()
    }

    private fun account() = runBlocking(Dispatchers.IO) { AppDatabase.getInstance(app).accountDao().getAccountFuture(accountId).await() }

    @Test fun keysAreTheFormsWebPushSendsAndTinkReads() {
        val keys = WebPushMessageEncryption.generateKeyMaterial()
        assertEquals("p256dh is the raw point", 65, keys.publicKey.size)
        assertEquals("the private key is the raw scalar", 32, keys.privateKey.size)
        assertEquals("the auth secret is 16 bytes", 16, keys.authenticationSecret.size)
        assertFalse("sent without padding", keys.encodedPublicKey().contains('='))
        val sealed = WebPushHybridEncrypt.Builder().withAuthSecret(keys.authenticationSecret).withRecipientPublicKey(keys.publicKey).build()
            .encrypt("hello".toByteArray(), null)
        assertEquals("hello", String(WebPushMessageEncryption.decrypt(sealed, keys)))
    }

    @Test fun aPushEncryptedByTheWorkerDecryptsToAStateChange() {
        val f = JSONObject(javaClass.getResource("/worker-push.json")!!.readText())
        val b64 = BaseEncoding.base64Url().omitPadding()
        val plain = WebPushMessageEncryption.decrypt(
            b64.decode(f.getString("ciphertext")), b64.decode(f.getString("publicKey")),
            b64.decode(f.getString("privateKey")), b64.decode(f.getString("auth")),
        )
        val message = PushManager.deserialize(plain)
        assertTrue("the Worker sends a JMAP StateChange", message is StateChange)
        assertEquals(setOf("acct-1"), (message as StateChange).changed.keys)
    }

    @Test fun registeringGivesTheWorkerTheTokenAndKeysAndCountsAsPush() {
        val account = account()
        assertTrue(runBlocking { GooglePush.ensure(app, account) })
        val post = requests.first { it.method == "POST" }
        val body = JSONObject(post.body.readUtf8())
        assertEquals("fcm-token-1", body.getString("fcmToken"))
        assertEquals(65, BaseEncoding.base64Url().omitPadding().decode(body.getJSONObject("keys").getString("p256dh")).size)
        assertEquals(16, BaseEncoding.base64Url().omitPadding().decode(body.getJSONObject("keys").getString("auth")).size)
        val dao = AppDatabase.getInstance(app).pushSubscriptionDao()
        assertTrue("the account no longer needs a connection kept open", runBlocking(Dispatchers.IO) { dao.hasVerifiedPush(account.credentials.id) })
        // Within a week it doesn't register again.
        val before = requests.size
        assertTrue(runBlocking { GooglePush.ensure(app, account) })
        assertEquals(before, requests.size)
        // Choosing another delivery takes it back at the Worker and on the phone.
        runBlocking { GooglePush.remove(app, account) }
        assertEquals("DELETE", requests.last().method)
        assertNull(runBlocking(Dispatchers.IO) { dao.getRelayDevice(account.credentials.id) })
        assertFalse(runBlocking(Dispatchers.IO) { dao.hasVerifiedPush(account.credentials.id) })
    }

    @Test fun aPushFromGoogleRefreshesTheInbox() {
        val account = account()
        assertTrue(runBlocking { GooglePush.ensure(app, account) })
        val post = JSONObject(requests.first { it.method == "POST" }.body.readUtf8())
        val device = post.getString("deviceClientId")
        val keys = post.getJSONObject("keys")
        val b64 = BaseEncoding.base64Url().omitPadding()
        // What the Worker sends, encrypted for the phone's keys, as Firebase hands it over.
        val sealed = WebPushHybridEncrypt.Builder()
            .withAuthSecret(b64.decode(keys.getString("auth"))).withRecipientPublicKey(b64.decode(keys.getString("p256dh"))).build()
            .encrypt("""{"@type":"StateChange","changed":{"acct-1":{"Email":"1"}}}""".toByteArray(), null)
        assertFalse("someone else's message is ignored", GooglePush.deliver(app, mapOf("d" to java.util.UUID.randomUUID().toString(), "p" to b64.encode(sealed))))
        assertTrue(GooglePush.deliver(app, mapOf("d" to device, "p" to b64.encode(sealed))))
        val wm = WorkManager.getInstance(app)
        val deadline = System.currentTimeMillis() + 10_000
        var infos: List<WorkInfo> = emptyList()
        while (infos.isEmpty() && System.currentTimeMillis() < deadline) {
            infos = wm.getWorkInfosForUniqueWork(QueryRefreshWorker.uniqueName(accountId)).get(); Thread.sleep(100)
        }
        assertNotNull(infos.firstOrNull())
    }

    @Test fun googlePushIsTheDefaultOnlyWherePlayServicesAre() {
        // Robolectric has no Google Play services: such phones stay connected, as before.
        assertFalse(NotifySettings.hasGooglePush(app))
        assertEquals(Delivery.INSTANT, NotifySettings.delivery(app, accountId))
    }

    @Test fun aFailedSetupSaysWhy() {
        val account = account()
        GooglePush.tokenSource = { throw java.io.IOException("SERVICE_NOT_AVAILABLE") }
        assertFalse(runBlocking { GooglePush.ensure(app, account) })
        assertEquals("Firebase refused: SERVICE_NOT_AVAILABLE", GooglePush.problems[accountId])
        GooglePush.tokenSource = { token }
        assertTrue(runBlocking { GooglePush.ensure(app, account) })
        assertNull("a working setup clears the reason", GooglePush.problems[accountId])
    }

    @Test fun aNewFirebaseTokenRegistersAgain() {
        val account = account()
        assertTrue(runBlocking { GooglePush.ensure(app, account) })
        val first = JSONObject(requests.first { it.method == "POST" }.body.readUtf8()).getString("deviceClientId")
        token = "fcm-token-2"
        assertTrue(runBlocking { GooglePush.ensure(app, account) })
        val posts = requests.filter { it.method == "POST" }
        assertEquals(2, posts.size)
        assertEquals("fcm-token-2", JSONObject(posts.last().body.readUtf8()).getString("fcmToken"))
        val delete = requests.last { it.method == "DELETE" }
        assertEquals("the old registration is taken back", first, JSONObject(delete.body.readUtf8()).getString("deviceClientId"))
    }
}
