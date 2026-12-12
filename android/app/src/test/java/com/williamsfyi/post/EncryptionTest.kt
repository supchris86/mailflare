package com.williamsfyi.post

import android.app.Application
import android.util.Log
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import com.github.takahirom.roborazzi.captureRoboImage
import com.williamsfyi.post.compose.ComposeArgs
import com.williamsfyi.post.compose.ComposeScreen
import com.williamsfyi.post.data.Encryption
import com.williamsfyi.post.data.await
import com.williamsfyi.post.settings.EncryptionScreen
import com.williamsfyi.post.ui.PostTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockWebServer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import rs.ltt.android.MuaPool
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.repository.MainRepository
import rs.ltt.android.ui.ComposeAction
import rs.ltt.autocrypt.jmap.AutocryptPlugin
import rs.ltt.jmap.client.JmapClient
import rs.ltt.jmap.client.http.BasicAuthHttpAuthentication
import rs.ltt.jmap.client.http.HttpAuthentication
import rs.ltt.jmap.common.entity.capability.MailAccountCapability
import rs.ltt.jmap.mock.server.JmapDispatcher

/** End-to-end encryption (Autocrypt) against the mock JMAP server: the key backup, and what each screen shows. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h640dp-xxhdpi")
class EncryptionTest {
    @get:Rule val compose = createComposeRule()

    private lateinit var app: Application
    private lateinit var server: MockWebServer
    private lateinit var demo: DemoMailServer
    private var accountId = 0L
    // Work runs off the main thread here, as on a phone (it uses the database); stopped after each test.
    private val work = java.util.concurrent.Executors.newSingleThreadExecutor()

    @Before fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setMinimumLoggingLevel(Log.WARN).setExecutor(work).build())
        demo = DemoMailServer()
        server = MockWebServer().apply { dispatcher = demo; start() }
        accountId = runBlocking(Dispatchers.IO) {
            // Only this test's account: a new message offers every account's identities, and
            // another account (other tests share this JVM) hasn't learned the key used here.
            AppDatabase.getInstance(app).accountDao().accounts.await().forEach { MainRepository(app).removeAccountAsync(it.id).await() }
            val resource = server.url(JmapDispatcher.WELL_KNOWN_PATH)
            val session = JmapClient(BasicAuthHttpAuthentication(demo.username, JmapDispatcher.PASSWORD), resource).session.await()
            MainRepository(app).insertAccountDiscoverSetupMessage(
                HttpAuthentication.Scheme.BASIC, demo.username, JmapDispatcher.PASSWORD, resource,
                session.getPrimaryAccount(MailAccountCapability::class.java), session.getAccounts(MailAccountCapability::class.java),
            ).await().id
        }
    }

    @After fun tearDown() {
        // Leave nothing running for the tests that follow in this JVM.
        runCatching { androidx.work.WorkManager.getInstance(app).cancelAllWork().result.get() }
        work.shutdownNow()
        Encryption.setSupportForTest(accountId, null)
        runBlocking(Dispatchers.IO) { MainRepository(app).removeAccountAsync(accountId).await() }
        server.shutdown()
    }

    private suspend fun plugin(): AutocryptPlugin {
        val account = AppDatabase.getInstance(app).accountDao().getAccountFuture(accountId).await()
        return MuaPool.getInstance(app, account).getPlugin(AutocryptPlugin::class.java)
    }

    @Test fun setupCodesAreShownInFoursAndReadBackFromAnyTyping() {
        val code = "123456789012345678901234567890123456"
        assertEquals("1234-5678-9012-3456-7890-1234-5678-9012-3456", Encryption.formatSetupCode(code))
        assertEquals(code, Encryption.parseSetupCode("1234-5678-9012-3456-7890-1234-5678-9012-3456"))
        assertEquals(code, Encryption.parseSetupCode(" 1234 5678 9012\n3456 7890 1234 5678 9012 3456 "))
        assertNull(Encryption.parseSetupCode("1234-5678"))
    }

    @Test fun aKeyBackedUpToTheMailboxRestoresWithItsCodeOnly() {
        runBlocking(Dispatchers.IO) {
            val encryption = Encryption(app, accountId)
            val before = plugin().autocryptClient.autocryptHeader.await().toHeaderValue()
            val code = encryption.backUp()
            assertEquals(36, code.length)
            val message = encryption.findBackup()
            assertNotNull("the backup is in the mailbox", message)
            // A wrong code must not unlock it.
            val wrong = (code.substring(0, 35) + if (code.last() == '0') '1' else '0')
            assertTrue("a wrong code is refused", runCatching { encryption.restore(message!!, wrong) }.isFailure)
            // The right one brings back the same key.
            encryption.restore(message!!, code)
            val after = plugin().autocryptClient.autocryptHeader.await().toHeaderValue()
            assertEquals("the restored key is the one that was backed up", before, after)
        }
    }

    @Test fun mailflareAccountsExplainWhyEncryptionIsOff() {
        Encryption.setSupportForTest(accountId, Encryption.Support.MAILFLARE)
        compose.setContent { PostTheme(dynamicColor = false) { EncryptionScreen(accountId) {} } }
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("Not available on Mailflare yet")).fetchSemanticsNodes().isNotEmpty() }
        compose.onRoot().captureRoboImage("build/store-screenshots/12-encryption-mailflare.png")
    }

    @Test fun encryptionSettingsOfferTheSwitchesAndKeyBackup() {
        Encryption.setSupportForTest(accountId, Encryption.Support.SUPPORTED)
        compose.setContent { PostTheme(dynamicColor = false) { EncryptionScreen(accountId) {} } }
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("End-to-end encryption")).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("Back up key")).fetchSemanticsNodes().isNotEmpty() }
        compose.onRoot().captureRoboImage("build/store-screenshots/11-encryption.png")
    }

    @Test fun mailEncryptedInComposeIsStoredEncryptedAndReadsBackDecrypted() {
        val me = demo.me.email
        // Learn our own key the way Post learns anyone's: from an Autocrypt header on their mail.
        runBlocking(Dispatchers.IO) {
            val client = plugin().autocryptClient
            client.processAutocryptHeader(me, java.time.Instant.now(), client.autocryptHeader.await().toHeaderValue()).await()
        }
        Encryption.setSupportForTest(accountId, Encryption.Support.SUPPORTED)
        val before = demo.emailIds()
        // One composition for both screens: Compose first, then the conversation it saved.
        var thread by androidx.compose.runtime.mutableStateOf<String?>(null)
        compose.setContent {
            PostTheme(dynamicColor = false) {
                val t = thread
                if (t == null) ComposeScreen(ComposeArgs(ComposeAction.NEW, null, null, mailto = "mailto:$me?subject=Locker%20code&body=The%20code%20is%204711"), accountId, 0) {}
                else com.williamsfyi.post.thread.ThreadScreen(accountId, t, null, com.williamsfyi.post.data.Settings(dynamicColor = false), {}, { _, _ -> })
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasContentDescription("Not encrypted. Turn encryption on")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText("The code is 4711") and androidx.compose.ui.test.hasSetTextAction()).performTextReplacement("The code is 4711. See you Friday.")
        compose.onNode(hasContentDescription("Not encrypted. Turn encryption on")).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("End-to-end encrypted. The subject line is not.")).fetchSemanticsNodes().isNotEmpty() }
        compose.onRoot().captureRoboImage("build/store-screenshots/13-compose-encrypted.png")
        // Saved as a draft, the message goes through the same encryption as when it is sent
        // (the mock server has no EmailSubmission, the step that would then send it).
        compose.onNode(hasContentDescription("Close and save draft")).performClick()

        // Saving waits for a network; let it run, then find the new message on the server.
        val wm = androidx.work.WorkManager.getInstance(app)
        val driver = WorkManagerTestInitHelper.getTestDriver(app)!!
        // Jobs waiting for a network run now, off the main thread (they use the database).
        fun releaseWork() = runBlocking(Dispatchers.IO) {
            wm.getWorkInfos(androidx.work.WorkQuery.fromStates(androidx.work.WorkInfo.State.ENQUEUED)).get().forEach { driver.setAllConstraintsMet(it.id) }
        }
        val deadline = System.currentTimeMillis() + 60_000
        var sent: String? = null
        while (sent == null && System.currentTimeMillis() < deadline) {
            releaseWork()
            sent = (demo.emailIds() - before).firstOrNull()
            if (sent == null) Thread.sleep(200)
        }
        if (sent == null) runBlocking(Dispatchers.IO) {
            AppDatabase.getInstance(app).accountDao().accounts.await().forEach { System.err.println("DIAG account ${it.id} ${it.credentials.sessionResource} (test account $accountId)") }
            wm.getWorkInfos(androidx.work.WorkQuery.fromStates(*androidx.work.WorkInfo.State.values())).get().forEach { System.err.println("DIAG work ${it.tags} ${it.state}") }
        }
        assertNotNull("the message reached the server", sent)
        assertTrue("the server holds it encrypted, not readable", demo.isEncrypted(sent!!))
        assertTrue("the plain text is not on the server", !demo.rawText(sent).contains("4711"))

        // Opened in the conversation, it is decrypted on the phone.
        runBlocking(Dispatchers.IO) {
            val account = AppDatabase.getInstance(app).accountDao().getAccountFuture(accountId).await()
            val mua = MuaPool.getInstance(app, account)
            mua.refresh().await()
            mua.query(rs.ltt.jmap.common.entity.query.EmailQuery.unfiltered(true)).await()
        }
        thread = demo.threadIdOf(sent)
        val readDeadline = System.currentTimeMillis() + 60_000
        while (compose.onAllNodes(hasText("The code is 4711", substring = true)).fetchSemanticsNodes().isEmpty() && System.currentTimeMillis() < readDeadline) {
            releaseWork()
            compose.waitForIdle(); Thread.sleep(200)
        }
        compose.onNode(hasText("The code is 4711", substring = true)).assertExists()
        compose.onNode(hasText("End-to-end encrypted")).assertExists()
        compose.onRoot().captureRoboImage("build/store-screenshots/14-thread-decrypted.png")
    }
}
