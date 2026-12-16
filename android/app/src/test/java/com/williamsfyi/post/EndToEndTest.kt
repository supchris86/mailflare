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
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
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

    private fun waitForServer(what: String, timeoutMs: Long = 20_000, check: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (!check()) {
            if (System.currentTimeMillis() > end) throw AssertionError("Timed out waiting for: $what")
            Thread.sleep(100)
        }
    }

    private fun mailboxIdsOf(emailId: String): Set<String> = demo.mailboxIdsOf(emailId)

    /** The label work waits for a network; the test WorkManager has to be told it is there. */
    private fun runWork(ids: List<java.util.UUID>) {
        val wm = androidx.work.WorkManager.getInstance(app)
        val driver = WorkManagerTestInitHelper.getTestDriver(app)!!
        ids.forEach { id ->
            waitForServer("work $id enqueued", 10_000) { wm.getWorkInfoById(id).get() != null }
            driver.setAllConstraintsMet(id)
        }
    }

    @Test fun labelsShowOnRowsAndInTheDrawer() {
        compose.setContent {
            PostTheme(dynamicColor = false) {
                HomeScreen(accountId, brand, onOpenThread = { _, _ -> }, onCompose = {}, onSwitchAccount = {}, onAddAccount = {}, onSettings = {})
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("Photos from Lisbon", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        // Ana's conversation carries the Family label: a tag on its row.
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("Family"), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(androidx.compose.ui.test.hasContentDescription("Open menu")).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("Receipts")).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(compose.onAllNodes(hasText("Labels")).fetchSemanticsNodes().isNotEmpty())
        assertTrue(compose.onAllNodes(hasText("New label")).fetchSemanticsNodes().isNotEmpty())
        compose.waitForIdle()
        shoot("9-drawer-labels")
    }

    @Test fun labellingKeepsTheConversationInTheInbox() = runBlocking(Dispatchers.IO) {
        com.williamsfyi.post.data.JmapExtras.setLabelModeForTest(accountId, true)
        val db = rs.ltt.android.database.LttrsDatabase.getInstance(app, accountId)
        val repo = rs.ltt.android.repository.MailboxRepository(app, accountId)
        val receipts = db.mailboxDao().getMailbox(demo.receipts)!!
        val inbox = demo.mailboxId(Role.INBOX)
        runWork(repo.modifyLabels(listOf("kitchen"), listOf(receipts), emptyList()))
        waitForServer("Leo's quote labelled Receipts and still in the Inbox") { mailboxIdsOf("demo-2") == setOf(inbox, demo.receipts) }
        sync()
        runWork(repo.modifyLabels(listOf("kitchen"), emptyList(), listOf(receipts)))
        waitForServer("the label taken off again") { mailboxIdsOf("demo-2") == setOf(inbox) }
        sync()
        com.williamsfyi.post.data.JmapExtras.setLabelModeForTest(accountId, null)
    }

    @Test fun oneLabelServersFileTheConversationButLeaveSentMail() = runBlocking(Dispatchers.IO) {
        val db = rs.ltt.android.database.LttrsDatabase.getInstance(app, accountId)
        val repo = rs.ltt.android.repository.MailboxRepository(app, accountId)
        val family = db.mailboxDao().getMailbox(demo.family)!!
        val inbox = db.mailboxDao().getMailboxOverviewItem(Role.INBOX)!!
        val sent = setOf(demo.mailboxId(Role.SENT))
        // Like Mailflare (one mailbox per email): the label replaces the Inbox, and the sent reply isn't touched.
        runWork(repo.modifyLabels(listOf("games"), listOf(family), listOf(inbox), true))
        waitForServer("Sam's message filed under Family") { mailboxIdsOf("demo-8") == setOf(demo.family) }
        assertEquals(sent, mailboxIdsOf("demo-9"))
        sync()
        runWork(repo.modifyLabels(listOf("games"), listOf(inbox), listOf(family), true))
        waitForServer("back in the Inbox") { mailboxIdsOf("demo-8") == setOf(inbox.id) }
        assertEquals(sent, mailboxIdsOf("demo-9"))
        sync()
    }

    @Test fun labelSheetOffersCheckboxesOrOneChoice() {
        com.williamsfyi.post.data.JmapExtras.setLabelModeForTest(accountId, true)
        var several by androidx.compose.runtime.mutableStateOf(true)
        compose.setContent {
            PostTheme(dynamicColor = false) {
                val mbs by androidx.compose.runtime.remember { rs.ltt.android.repository.LttrsRepository(app, accountId).mailboxes }
                    .observeAsState(emptyList())
                if (mbs.isNotEmpty()) androidx.compose.runtime.key(several) {
                    com.williamsfyi.post.home.LabelSheet(accountId, listOf("thread-4"), mbs, onDismiss = {}, onDone = {})
                }
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("Receipts")).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(compose.onAllNodes(hasText("New label")).fetchSemanticsNodes().isNotEmpty())
        assertTrue(compose.onAllNodes(hasText("No label")).fetchSemanticsNodes().isEmpty())
        compose.waitForIdle()
        com.github.takahirom.roborazzi.captureScreenRoboImage("build/store-screenshots/10-labels.png")
        // A one-label server (Mailflare): one choice, with "No label" and a note.
        com.williamsfyi.post.data.JmapExtras.setLabelModeForTest(accountId, false)
        several = false
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("No label")).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(compose.onAllNodes(hasText("one label per conversation", substring = true)).fetchSemanticsNodes().isNotEmpty())
        com.williamsfyi.post.data.JmapExtras.setLabelModeForTest(accountId, null)
    }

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

    @Test fun unreadFilterAsksTheServerForUnreadMail() {
        // The mock server filters by mailbox only (it ignores keyword filters), so this checks what
        // Post asks for when Unread is chosen: the Inbox without mail marked seen, sent as soon as the
        // filtered list opens. The server does the filtering.
        val d = DemoMailServer()
        val bodies = java.util.concurrent.CopyOnWriteArrayList<String>()
        val s = MockWebServer().apply {
            dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): okhttp3.mockwebserver.MockResponse {
                    bodies += request.body.clone().readUtf8()
                    return d.dispatch(request)
                }
            }
            start()
        }
        val id = runBlocking(Dispatchers.IO) { signInTo(s, d).also { sync(it) } }
        try {
            bodies.clear()
            val store = androidx.lifecycle.ViewModelStore()
            val vm = androidx.lifecycle.ViewModelProvider(
                store,
                rs.ltt.android.ui.model.FilteredQueryViewModel.Factory(app, id, null, true, false, false, null),
            )[rs.ltt.android.ui.model.FilteredQueryViewModel::class.java]
            val observer = androidx.lifecycle.Observer<Any?> { }
            vm.threadOverviewItems.observeForever(observer)
            fun asksForUnreadInbox(body: String) = "\"Email/query\"" in body && "\"notKeyword\":\"\$seen\"" in body && "\"inMailbox\"" in body
            val deadline = System.currentTimeMillis() + 15_000
            while (bodies.none(::asksForUnreadInbox) && System.currentTimeMillis() < deadline) {
                org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle(); Thread.sleep(50)
            }
            vm.threadOverviewItems.removeObserver(observer)
            store.clear()
            assertTrue("Choosing Unread asks for the Inbox without seen mail. Sent: ${bodies.map { it.take(300) }}", bodies.any(::asksForUnreadInbox))
        } finally {
            // The account stays (this class runs in its own JVM): removing it closes its database
            // while the list's last work may still be running.
            s.shutdown()
        }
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

    @Test fun scrollingFarDownLoadsTheRows() {
        // A big inbox (like a real one with thousands of messages): far down the list, rows must fill in.
        val d = DemoMailServer()
        val sender = rs.ltt.jmap.common.entity.EmailAddress.builder().name("Bulk Sender").email("bulk@example.com").build()
        for (n in 1..150) d.add(sender, "Bulk message %03d".format(n), "Body of bulk message $n", minutesAgo = 2000L + n)
        val s = MockWebServer().apply { dispatcher = d; start() }
        val id = runBlocking(Dispatchers.IO) { signInTo(s, d).also { sync(it) } }
        try {
            compose.setContent {
                PostTheme(dynamicColor = false) {
                    HomeScreen(id, brand, onOpenThread = { _, _ -> }, onCompose = {}, onSwitchAccount = {}, onAddAccount = {}, onSettings = {})
                }
            }
            compose.waitUntil(15_000) { compose.onAllNodes(hasText("Bulk message 001")).fetchSemanticsNodes().isNotEmpty() }
            // Scroll to the bottom again and again, like a person reading down: each time Post fetches the next page,
            // and the rows it shows must be real emails, not blank placeholders.
            val list = androidx.compose.ui.test.hasScrollToIndexAction()
            fun rows() = compose.onNode(list).fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.CollectionInfo].rowCount
            fun deepest(): Int = compose.onAllNodes(hasText("Bulk message", substring = true)).fetchSemanticsNodes().maxOfOrNull { n ->
                val t = n.config.getOrElseNullable(androidx.compose.ui.semantics.SemanticsProperties.Text) { null }?.joinToString() ?: ""
                Regex("Bulk message (\\d+)").find(t)?.groupValues?.get(1)?.toInt() ?: 0
            } ?: 0
            var reached = 0
            // Keep going until the end or two minutes pass: slow machines advance less per scroll.
            val deadline = System.currentTimeMillis() + 120_000
            var round = 0
            while (reached < 150 && System.currentTimeMillis() < deadline) {
                round++
                // New mail arrives between pages. Servers with one account-wide state, like Mailflare, then
                // answer the next page with a new state, and every later row sits one position further down.
                d.add(sender, "Fresh message $round", "Arrived while scrolling", minutesAgo = 1, live = true)
                // The list can shrink for a moment while Post refreshes after the new mail: try the scroll again.
                if (runCatching { compose.onNode(list).performScrollToIndex(rows() - 1) }.isFailure) { compose.waitForIdle(); continue }
                val before = reached
                runCatching { compose.waitUntil(30_000) { deepest() > before } }
                reached = deepest()
            }
            assertTrue("reached bulk message $reached of 150 after $round scrolls", reached >= 150)
        } finally {
            runBlocking(Dispatchers.IO) { MainRepository(app).removeAccountAsync(id).await() }
            s.shutdown()
        }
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
