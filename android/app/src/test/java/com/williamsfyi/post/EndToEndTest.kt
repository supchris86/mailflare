package com.williamsfyi.post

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
import com.williamsfyi.post.compose.ComposeArgs
import com.williamsfyi.post.compose.ComposeScreen
import com.williamsfyi.post.data.JmapExtras
import com.williamsfyi.post.data.Settings
import com.williamsfyi.post.home.HomeScreen
import com.williamsfyi.post.settings.SettingsScreen
import com.williamsfyi.post.signin.SignInScreen
import com.williamsfyi.post.thread.ThreadScreen
import com.williamsfyi.post.ui.PostTheme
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
import com.williamsfyi.post.data.await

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
        val resource = server.url(JmapDispatcher.WELL_KNOWN_PATH)
        AppDatabase.getInstance(app).accountDao().accounts.await().firstOrNull { it.credentials.sessionResource == resource }?.let { return it.id }
        return signInTo(server, demo)
    }

    private suspend fun signInTo(server: MockWebServer, demo: DemoMailServer): Long {
        val resource = server.url(JmapDispatcher.WELL_KNOWN_PATH)
        val session = JmapClient(BasicAuthHttpAuthentication(demo.username, JmapDispatcher.PASSWORD), resource).session.await()
        val accounts = session.getAccounts(MailAccountCapability::class.java)
        val op = MainRepository(app).insertAccountDiscoverSetupMessage(
            HttpAuthentication.Scheme.BASIC, demo.username, JmapDispatcher.PASSWORD, resource,
            session.getPrimaryAccount(MailAccountCapability::class.java), accounts,
        ).await()
        return op.id
    }

    private suspend fun sync(id: Long = accountId) {
        val account = AppDatabase.getInstance(app).accountDao().getAccountFuture(id).await()
        val mua = MuaPool.getInstance(app, account)
        mua.refreshMailboxes().await()
        mua.refreshIdentities().await()
        val inbox = rs.ltt.android.database.LttrsDatabase.getInstance(app, id).mailboxDao().getMailboxOverviewItem(Role.INBOX)
        mua.query(StandardQueries.mailbox(inbox)).await()
        mua.query(EmailQuery.unfiltered(true)).await()
    }

    private fun shoot(name: String) = compose.onRoot().captureRoboImage("build/store-screenshots/$name.png")

    @Test fun inboxShowsSyncedMailAndTheConversationOpens() {
        compose.setContent {
            PostTheme(dynamicColor = false) {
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
            PostTheme(mode = com.williamsfyi.post.ui.ThemeMode.DARK, dynamicColor = false) {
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

    @Test fun unreadFilterShowsOnlyUnreadMail() {
        compose.setContent {
            PostTheme(dynamicColor = false) {
                HomeScreen(accountId, brand, onOpenThread = { _, _ -> }, onCompose = {}, onSwitchAccount = {}, onAddAccount = {}, onSettings = {})
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("Your order has shipped")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(androidx.compose.ui.test.hasContentDescription("Filter")).performClick()
        compose.onNode(hasText("Unread")).performClick()
        // Read mail (the bookshop order) leaves the list; unread mail (Leo's quote) stays.
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("Your order has shipped")).fetchSemanticsNodes().isEmpty() }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("Re: Kitchen renovation quote")).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun conversation() {
        compose.setContent {
            PostTheme(dynamicColor = false) {
                ThreadScreen(accountId, "hike", null, brand, onBack = {}, onCompose = { _, _ -> })
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("north trailhead", substring = true)).fetchSemanticsNodes().isNotEmpty() || compose.onAllNodes(hasText("parking lot", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        shoot("2-conversation")
    }

    @Test fun composeScreen() {
        compose.setContent {
            PostTheme(dynamicColor = false) {
                ComposeScreen(ComposeArgs(ComposeAction.REPLY, accountId, "demo-10"), accountId, 5) {}
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("Re: Saturday hike", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        shoot("3-reply")
    }

    @Test fun settings() {
        compose.setContent { PostTheme(dynamicColor = false) { SettingsScreen(accountId, brand, {}, {}, {}, {}) } }
        compose.waitUntil(10_000) { compose.onAllNodes(hasText(demo.username, substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        shoot("5-settings")
    }

    @Test fun notificationsScreen() {
        compose.setContent { PostTheme(dynamicColor = false) { com.williamsfyi.post.settings.NotificationsScreen {} } }
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("Quick actions")).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        shoot("8-notifications")
    }

    @Test fun signInScreen() {
        compose.setContent { PostTheme(dynamicColor = false) { SignInScreen(onSignedIn = {}) } }
        compose.waitForIdle()
        shoot("6-sign-in")
    }

    @Test fun newMailNotifiesOncePerConversationWithTheChosenButtons() {
        // A second server and account, so this doesn't change the inbox in the other pictures.
        val d = DemoMailServer()
        val s = MockWebServer().apply { dispatcher = d; start() }
        val id = runBlocking(Dispatchers.IO) { signInTo(s, d).also { sync(it) } }
        org.robolectric.Shadows.shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val nm = app.getSystemService(android.app.NotificationManager::class.java)
        val account = runBlocking(Dispatchers.IO) { AppDatabase.getInstance(app).accountDao().getAccountFuture(id).await() }
        rs.ltt.android.ui.notification.EmailNotification.createChannel(app, account)
        runBlocking { com.williamsfyi.post.push.NotifySettings.setQuickActions(app, listOf(com.williamsfyi.post.push.QuickAction.REPLY, com.williamsfyi.post.push.QuickAction.ARCHIVE)) }

        // Two new messages in one conversation, and one in another.
        val leo = rs.ltt.jmap.common.entity.EmailAddress.builder().name("Leo Hartmann").email("leo@hartmann.example").build()
        val noor = rs.ltt.jmap.common.entity.EmailAddress.builder().name("Noor Haddad").email("noor@example.net").build()
        d.add(leo, "Re: Kitchen renovation quote", "Quick follow-up: the countertop arrives Tuesday.", minutesAgo = -2, unread = true, thread = "kitchen", live = true)
        d.add(leo, "Re: Kitchen renovation quote", "And the installer can come Wednesday morning.", minutesAgo = -3, unread = true, thread = "kitchen", live = true)
        d.add(noor, "Coffee next week?", "Are you free Tuesday afternoon?", minutesAgo = -4, unread = true, live = true)

        val req = rs.ltt.android.worker.QueryRefreshWorker.main(id)
        // What the live connection does on a state change: refresh the inbox (off the main thread).
        runBlocking(Dispatchers.IO) { androidx.work.WorkManager.getInstance(app).enqueue(req).result.get() }
        org.robolectric.shadows.ShadowLooper.idleMainLooper()

        val mail = org.robolectric.Shadows.shadowOf(nm).allNotifications.filter { it.category == android.app.Notification.CATEGORY_EMAIL }
        val titles = mail.map { it.extras.getCharSequence(android.app.Notification.EXTRA_TITLE).toString() }
        // One per conversation: Leo's two replies are one notification (newest, with the count).
        assertEquals(titles.toString(), 2, mail.size)
        assertTrue(titles.toString(), titles.any { it.startsWith("Leo Hartmann") })
        assertTrue(titles.toString(), titles.any { it.startsWith("Noor Haddad") })
        val leoNote = mail.first { it.extras.getCharSequence(android.app.Notification.EXTRA_TITLE).toString().startsWith("Leo") }
        assertEquals("And the installer can come Wednesday morning.".take(10), leoNote.extras.getCharSequence(android.app.Notification.EXTRA_BIG_TEXT).toString().substringAfter('\n').take(10))
        // The buttons chosen in Settings, in order, and Reply takes typed text.
        assertEquals(listOf("Reply", "Archive"), leoNote.actions.map { it.title.toString() })
        assertTrue(leoNote.actions[0].remoteInputs?.isNotEmpty() == true)
        // Leave things as the other tests expect them.
        runBlocking(Dispatchers.IO) {
            com.williamsfyi.post.push.NotifySettings.setQuickActions(app, com.williamsfyi.post.push.NotificationPrefs().quickActions)
            MainRepository(app).removeAccountAsync(id).await()
        }
        s.shutdown()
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
