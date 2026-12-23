package com.williamsfyi.post

import android.app.Application
import android.app.NotificationManager
import android.util.Log
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import com.williamsfyi.post.data.await
import com.williamsfyi.post.home.containerIds
import com.williamsfyi.post.home.labelsOnly
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import rs.ltt.android.MuaPool
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.database.LttrsDatabase
import rs.ltt.android.entity.MailboxOverviewItem
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.android.repository.MainRepository
import rs.ltt.android.ui.notification.EmailNotification
import rs.ltt.jmap.client.JmapClient
import rs.ltt.jmap.client.http.BasicAuthHttpAuthentication
import rs.ltt.jmap.client.http.HttpAuthentication
import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.common.entity.capability.MailAccountCapability
import rs.ltt.jmap.mock.server.JmapDispatcher
import rs.ltt.jmap.mua.util.StandardQueries

/** New-mail notifications (and so the launcher badge) and what the drawer counts as a label. */
@RunWith(RobolectricTestRunner::class)
class NotificationsTest {
    private lateinit var app: Application
    private lateinit var server: MockWebServer
    private lateinit var demo: DemoMailServer
    private var accountId = 0L
    private val work = java.util.concurrent.Executors.newSingleThreadExecutor()

    @Before fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setMinimumLoggingLevel(Log.WARN).setExecutor(work).build())
        demo = DemoMailServer()
        server = MockWebServer().apply { dispatcher = demo; start() }
        accountId = runBlocking(Dispatchers.IO) {
            val resource = server.url(JmapDispatcher.WELL_KNOWN_PATH)
            val session = JmapClient(BasicAuthHttpAuthentication(demo.username, JmapDispatcher.PASSWORD), resource).session.await()
            MainRepository(app).insertAccountDiscoverSetupMessage(
                HttpAuthentication.Scheme.BASIC, demo.username, JmapDispatcher.PASSWORD, resource,
                session.getPrimaryAccount(MailAccountCapability::class.java), session.getAccounts(MailAccountCapability::class.java),
            ).await().id
        }
    }

    @After fun tearDown() {
        runCatching { androidx.work.WorkManager.getInstance(app).cancelAllWork().result.get() }
        work.shutdownNow()
        runBlocking(Dispatchers.IO) { MainRepository(app).removeAccountAsync(accountId).await() }
        server.shutdown()
    }

    /** Syncs the inbox like the refresh worker and returns the ids it lists. */
    private fun syncInbox(): List<String> = runBlocking(Dispatchers.IO) {
        val account = AppDatabase.getInstance(app).accountDao().getAccountFuture(accountId).await()
        val mua = MuaPool.getInstance(app, account)
        mua.refresh().await()
        val db = LttrsDatabase.getInstance(app, accountId)
        val inbox = db.mailboxDao().getMailbox(Role.INBOX)
        val query = StandardQueries.mailbox(inbox)
        mua.query(query).await()
        db.queryDao().getEmailIds(query.asHash())
    }

    private fun announce(fresh: List<String>) = runBlocking(Dispatchers.IO) {
        val name = AppDatabase.getInstance(app).accountDao().getAccountName(accountId)
        EmailNotification.builder().setAccount(name).setContext(app).setFreshlyAddedEmailIds(fresh).build().refresh()
    }

    /** Notifications for single emails (the summary and Post's service notification aside). */
    private fun mailNotifications() = app.getSystemService(NotificationManager::class.java).activeNotifications
        .filter { it.tag?.startsWith("$accountId-") == true }

    private fun allNotifications() = app.getSystemService(NotificationManager::class.java).activeNotifications.toList()

    private val samSender = rs.ltt.jmap.common.entity.EmailAddress.builder().name("Sam Whitfield").email("sam.w@example.com").build()
    private val shopSender = rs.ltt.jmap.common.entity.EmailAddress.builder().name("Corner Bookshop").email("orders@cornerbooks.example").build()

    @Test fun oneNotificationPerConversationStaysOneAndReadingClearsThemAll() {
        val before = syncInbox()
        val sam = demo.add(samSender, "Dinner Friday?", "Are we still on?", minutesAgo = 3, unread = true, thread = "dinner", live = true)
        val sam2 = demo.add(samSender, "Re: Dinner Friday?", "7pm works.", minutesAgo = 1, unread = true, thread = "dinner", live = true)
        val shop = demo.add(shopSender, "Your order is out for delivery", "Arriving today.", minutesAgo = 2, unread = true, live = true)
        val fresh = syncInbox() - before.toSet()
        // The inbox lists conversations by their newest email.
        assertEquals(setOf(sam2.id, shop.id), fresh.toSet())

        announce(fresh)
        assertEquals("one notification for each conversation", 2, mailNotifications().size)
        // Later refreshes with nothing new must not post the conversation's other email again.
        announce(emptyList())
        announce(emptyList())
        assertEquals("still one per conversation after refreshing", 2, mailNotifications().size)

        // Reading both conversations clears their notifications and the summary: the badge goes.
        LttrsRepository(app, accountId).markRead(listOf(sam.threadId, shop.threadId))
        val deadline = System.currentTimeMillis() + 10_000
        while (allNotifications().any { it.tag?.startsWith("$accountId") == true || it.isGroup } && System.currentTimeMillis() < deadline) Thread.sleep(100)
        assertEquals("no notifications left once read", emptyList<String>(), mailNotifications().map { it.tag })
        assertEquals("no summary left once read", 0, allNotifications().count { it.notification.flags and android.app.Notification.FLAG_GROUP_SUMMARY != 0 })
    }

    @Test fun mailflaresPerAddressMailboxIsNotALabel() {
        fun box(id: String, name: String, role: Role? = null, parent: String? = null) =
            MailboxOverviewItem().apply { this.id = id; this.name = name; this.role = role; this.parentId = parent }
        val boxes = listOf(
            box("acct", "sam <sam@example.com>"),
            box("inbox", "Inbox", Role.INBOX, "acct"), box("trash", "Trash", Role.TRASH, "acct"),
            box("receipts", "Receipts", parent = "acct"), box("family", "Family"),
        )
        assertEquals(setOf("acct"), boxes.containerIds())
        assertEquals(listOf("Receipts", "Family"), boxes.labelsOnly().map { it.name })
    }
}
