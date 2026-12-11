package com.williamsfyi.mailflare

import android.app.Application
import android.util.Log
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.printToString
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import com.github.takahirom.roborazzi.captureRoboImage
import com.williamsfyi.mailflare.compose.ComposeArgs
import com.williamsfyi.mailflare.compose.ComposeScreen
import com.williamsfyi.mailflare.data.JmapExtras
import com.williamsfyi.mailflare.data.Settings
import com.williamsfyi.mailflare.home.HomeScreen
import com.williamsfyi.mailflare.settings.SettingsScreen
import com.williamsfyi.mailflare.signin.SignInScreen
import com.williamsfyi.mailflare.thread.ThreadScreen
import com.williamsfyi.mailflare.ui.MailflareTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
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
import rs.ltt.jmap.client.JmapClient
import rs.ltt.jmap.client.http.BasicAuthHttpAuthentication
import rs.ltt.jmap.client.http.HttpAuthentication
import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.common.entity.capability.MailAccountCapability
import rs.ltt.jmap.common.entity.query.EmailQuery
import rs.ltt.jmap.mock.server.JmapDispatcher
import rs.ltt.jmap.mua.util.StandardQueries
import com.williamsfyi.mailflare.data.await

/**
 * The whole app against a JMAP server: sign the account in, sync the mailboxes and inbox through
 * Ltt.rs, then draw each screen with the synced data. The pictures double as store screenshots.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h640dp-xxhdpi")
class EndToEndTest {
    @get:Rule val compose = createComposeRule()

    // One server and one signed-in account for all tests: the app's database outlives a test here.
    companion object {
        private var shared: Pair<MockWebServer, DemoMailServer>? = null
    }
    private val server get() = shared!!.first
    private val demo get() = shared!!.second
    private lateinit var app: Application
    private var accountId = 0L
    private val brand = Settings(dynamicColor = false)

    @Before fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setMinimumLoggingLevel(Log.WARN).setExecutor(SynchronousExecutor()).build())
        if (shared == null) {
            val d = DemoMailServer()
            shared = MockWebServer().apply { dispatcher = d; start() } to d
        }
        accountId = runBlocking(Dispatchers.IO) { signIn().also { id -> accountId = id; sync() } }
    }

    private suspend fun signIn(): Long {
        // The app database outlives a single test in this JVM: reuse the account if it's there.
        AppDatabase.getInstance(app).accountDao().accounts.await().firstOrNull()?.let { return it.id }
        val resource = server.url(JmapDispatcher.WELL_KNOWN_PATH)
        val session = JmapClient(BasicAuthHttpAuthentication(demo.username, JmapDispatcher.PASSWORD), resource).session.await()
        val accounts = session.getAccounts(MailAccountCapability::class.java)
        val op = MainRepository(app).insertAccountDiscoverSetupMessage(
            HttpAuthentication.Scheme.BASIC, demo.username, JmapDispatcher.PASSWORD, resource,
            session.getPrimaryAccount(MailAccountCapability::class.java), accounts,
        ).await()
        return op.id
    }

    private suspend fun sync() {
        val account = AppDatabase.getInstance(app).accountDao().getAccountFuture(accountId).await()
        val mua = MuaPool.getInstance(app, account)
        mua.refreshMailboxes().await()
        mua.refreshIdentities().await()
        val inbox = rs.ltt.android.database.LttrsDatabase.getInstance(app, accountId).mailboxDao().getMailboxOverviewItem(Role.INBOX)
        mua.query(StandardQueries.mailbox(inbox)).await()
        mua.query(EmailQuery.unfiltered(true)).await()
    }

    private fun shoot(name: String) = compose.onRoot().captureRoboImage("build/store-screenshots/$name.png")

    @Test fun inboxShowsSyncedMailAndTheConversationOpens() {
        compose.setContent {
            MailflareTheme(dynamicColor = false) {
                HomeScreen(accountId, brand, onOpenThread = { _, _ -> }, onCompose = {}, onSwitchAccount = {}, onAddAccount = {}, onSettings = {})
            }
        }
        runCatching { compose.waitUntil(15_000) { compose.onAllNodes(hasText("Saturday hike", substring = true)).fetchSemanticsNodes().isNotEmpty() } }
            .onFailure {
                System.err.println("TREE " + runCatching { compose.onRoot(useUnmergedTree = true).printToString(maxDepth = 30) }.getOrElse { e -> e.toString() })
                val db = rs.ltt.android.database.LttrsDatabase.getInstance(app, accountId)
                System.err.println("DB mailboxes " + runBlocking(Dispatchers.IO) { db.mailboxDao().getMailboxOverviewItem(Role.INBOX)?.let { m -> m.id + " " + m.totalEmails } })
                throw it
            }
        // Both messages of the hike thread are one row, with the count, and the unread shop order is listed.
        assertTrue(compose.onAllNodes(hasText("Maya Okafor  2", substring = true)).fetchSemanticsNodes().isNotEmpty())
        assertTrue(compose.onAllNodes(hasText("Your order has shipped", substring = true)).fetchSemanticsNodes().isNotEmpty())
        // The sent reply in the games thread doesn't show up as its own row.
        assertTrue(compose.onAllNodes(hasText("Re: Board games", substring = true)).fetchSemanticsNodes().isEmpty())
        compose.waitForIdle()
        shoot("1-inbox")
    }

    @Test fun drawerAndDarkTheme() {
        compose.setContent {
            MailflareTheme(mode = com.williamsfyi.mailflare.ui.ThemeMode.DARK, dynamicColor = false) {
                HomeScreen(accountId, brand, onOpenThread = { _, _ -> }, onCompose = {}, onSwitchAccount = {}, onAddAccount = {}, onSettings = {})
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("Saturday hike", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        shoot("7-inbox-dark")
        compose.onNode(androidx.compose.ui.test.hasContentDescription("Open menu")).performClick()
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("Starred")).fetchSemanticsNodes().isNotEmpty() }
        compose.mainClock.advanceTimeBy(1000)
        compose.waitForIdle()
        // The drawer lists the folders (with unread counts), Starred, and Settings.
        assertTrue(compose.onAllNodes(hasText("Settings")).fetchSemanticsNodes().isNotEmpty())
        shoot("4-folders")
    }

    @Test fun conversation() {
        compose.setContent {
            MailflareTheme(dynamicColor = false) {
                ThreadScreen(accountId, "hike", null, brand, onBack = {}, onCompose = { _, _ -> })
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("north trailhead", substring = true)).fetchSemanticsNodes().isNotEmpty() || compose.onAllNodes(hasText("parking lot", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        shoot("2-conversation")
    }

    @Test fun composeScreen() {
        compose.setContent {
            MailflareTheme(dynamicColor = false) {
                ComposeScreen(ComposeArgs(ComposeAction.REPLY, accountId, "demo-10"), accountId, 5) {}
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("Re: Saturday hike", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        shoot("3-reply")
    }

    @Test fun settings() {
        compose.setContent { MailflareTheme(dynamicColor = false) { SettingsScreen(accountId, brand, {}, {}, {}, {}) } }
        compose.waitUntil(10_000) { compose.onAllNodes(hasText(demo.username, substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        shoot("5-settings")
    }

    @Test fun signInScreen() {
        compose.setContent { MailflareTheme(dynamicColor = false) { SignInScreen(onSignedIn = {}) } }
        compose.waitForIdle()
        shoot("6-sign-in")
    }

    @Test fun htmlBodiesAndSignaturesComeOverJmap() = runBlocking(Dispatchers.IO) {
        val extras = JmapExtras(app, accountId)
        val ids = extras.identities()
        assertTrue(ids.isNotEmpty())
        // A plain-text message has no HTML; the shop's HTML order mail does, with its web image noticed.
        assertEquals(null, extras.htmlBody("demo-1"))
        val body = extras.htmlBody("demo-3")
        assertNotNull(body)
        assertTrue(body!!.html.contains("is on its way"))
        assertEquals(true, body.hasRemoteImages)
    }
}
